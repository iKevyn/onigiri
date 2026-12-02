import { db } from '../db.js';
import { parseJson, truncate } from '../utils.js';

const nowIso = () => new Date().toISOString();

export function enqueue({
  kind,
  payload = {},
  runAt = null,
  priority = 0,
  maxAttempts = 5,
  dedupeKey = null,
}) {
  const now = nowIso();
  const at = runAt ? new Date(runAt).toISOString() : now;
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO jobs
         (kind, payload, status, priority, run_at, attempts, max_attempts, dedupe_key, created_at, updated_at)
       VALUES (?, ?, 'pending', ?, ?, 0, ?, ?, ?, ?)`
    )
    .run(kind, JSON.stringify(payload || {}), priority, at, maxAttempts, dedupeKey, now, now);
  return info.changes ? Number(info.lastInsertRowid) : null;
}

export function claimJobs(workerId, limit = 3) {
  const now = nowIso();
  db.exec('BEGIN IMMEDIATE');
  try {
    const rows = db
      .prepare(
        `SELECT * FROM jobs
         WHERE status = 'pending' AND run_at <= ?
         ORDER BY priority DESC, run_at ASC, id ASC
         LIMIT ?`
      )
      .all(now, limit);
    const update = db.prepare(
      `UPDATE jobs SET status = 'running', locked_at = ?, locked_by = ?, attempts = attempts + 1, updated_at = ?
       WHERE id = ? AND status = 'pending'`
    );
    for (const row of rows) update.run(now, workerId, now, row.id);
    db.exec('COMMIT');
    return rows.map((row) => ({
      ...row,
      attempts: row.attempts + 1,
      payload: parseJson(row.payload, {}),
    }));
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function completeJob(id, summary = '') {
  db.prepare(
    "UPDATE jobs SET status = 'done', summary = ?, locked_at = NULL, locked_by = NULL, updated_at = ? WHERE id = ?"
  ).run(truncate(summary, 500), nowIso(), id);
}

export function failJob(id, error) {
  const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
  if (!job) return;
  const message = truncate(error?.message || error || 'Erro desconhecido', 800);
  if (job.attempts >= job.max_attempts) {
    db.prepare(
      "UPDATE jobs SET status = 'dead', last_error = ?, locked_at = NULL, locked_by = NULL, updated_at = ? WHERE id = ?"
    ).run(message, nowIso(), id);
    return;
  }
  const delaySeconds = Math.min(3600, 30 * Math.max(1, job.attempts) ** 2);
  const next = new Date(Date.now() + delaySeconds * 1000).toISOString();
  db.prepare(
    `UPDATE jobs SET status = 'pending', last_error = ?, run_at = ?, locked_at = NULL, locked_by = NULL, updated_at = ?
     WHERE id = ?`
  ).run(message, next, nowIso(), id);
}

export function recoverStale(olderThanMinutes = 15) {
  const cutoff = new Date(Date.now() - olderThanMinutes * 60 * 1000).toISOString();
  const info = db
    .prepare(
      `UPDATE jobs SET status = 'pending', locked_at = NULL, locked_by = NULL, updated_at = ?
       WHERE status = 'running' AND (locked_at IS NULL OR locked_at < ?)`
    )
    .run(nowIso(), cutoff);
  return info.changes;
}

export function hasActiveJob(kind) {
  return Boolean(
    db
      .prepare("SELECT id FROM jobs WHERE kind = ? AND status IN ('pending','running') LIMIT 1")
      .get(kind)
  );
}

export function hasActiveJobFor(kind, payloadKey, payloadValue) {
  const rows = db.prepare("SELECT payload FROM jobs WHERE kind = ? AND status IN ('pending','running')").all(kind);
  return rows.some((row) => {
    const payload = parseJson(row.payload, {});
    return String(payload[payloadKey]) === String(payloadValue);
  });
}

export function queueStats() {
  const byStatus = {};
  for (const row of db.prepare('SELECT status, COUNT(*) AS n FROM jobs GROUP BY status').all()) {
    byStatus[row.status] = row.n;
  }
  const next = db
    .prepare(
      "SELECT id, kind, run_at, attempts, last_error FROM jobs WHERE status = 'pending' ORDER BY run_at ASC LIMIT 1"
    )
    .get();
  const lastError = db
    .prepare(
      "SELECT id, kind, last_error, updated_at FROM jobs WHERE status IN ('dead','pending') AND last_error IS NOT NULL ORDER BY updated_at DESC LIMIT 1"
    )
    .get();
  return { byStatus, next, lastError, total: Object.values(byStatus).reduce((sum, n) => sum + n, 0) };
}

export function listJobs(limit = 50) {
  return db
    .prepare('SELECT id, kind, status, attempts, run_at, last_error, updated_at, payload FROM jobs ORDER BY id DESC LIMIT ?')
    .all(limit)
    .map((job) => ({ ...job, payload: parseJson(job.payload, {}) }));
}

export function cancelJob(id) {
  return db
    .prepare("UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('pending','running')")
    .run(nowIso(), id).changes;
}
