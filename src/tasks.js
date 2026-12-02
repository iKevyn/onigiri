// Fila painel → robô. O painel (Vercel ou Mac) cria tarefas; o robô do Mac pega, executa e grava o resultado.
// O robô também publica o próprio estado (WhatsApp, QR, automação, diagnóstico) em settings.robot_state.
import { db, getSettings, setSettings } from './db.js';
import { parseJson } from './utils.js';
import { ws, wsOrNull } from './ws.js';

const nowIso = () => new Date().toISOString();
export const ROBOT_STALE_MS = 60_000; // sem batimento há 1 min = robô offline
export const DEFAULT_ROBOT_NAME = 'Mac do robô';

export async function createTask(kind, payload = {}, user = null) {
  const info = await db.run(
    'INSERT INTO robot_tasks (workspace_id, kind, payload, created_by, created_at) VALUES (?, ?, ?, ?, ?)',
    ws(),
    kind,
    JSON.stringify(payload),
    user?.email || null,
    nowIso()
  );
  return Number(info.lastInsertRowid);
}

export async function getTask(id) {
  const row = await db.get('SELECT * FROM robot_tasks WHERE id = ? AND workspace_id = ?', Number(id) || 0, ws());
  if (!row) return null;
  return { ...row, payload: parseJson(row.payload, {}), result: parseJson(row.result, null) };
}

/** Espera a tarefa terminar (ou o tempo acabar). Usado em ações rápidas: sugestão da IA, teste de envio. */
export async function waitTask(id, timeoutMs = 45_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const task = await getTask(id);
    if (!task || ['done', 'error'].includes(task.status)) return task;
    if (Date.now() > until) return { ...task, timeout: true };
    await new Promise((r) => setTimeout(r, 700));
  }
}

/** Robô: pega a próxima tarefa da fila (uma por vez, sem disputa). */
export async function claimTask() {
  const row = await db.get(
    `UPDATE robot_tasks SET status = 'running', started_at = ?
     WHERE id = (SELECT id FROM robot_tasks WHERE status = 'queued' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING *`,
    nowIso()
  );
  return row ? { ...row, payload: parseJson(row.payload, {}) } : null;
}

export async function progressTask(id, result) {
  await db.run('UPDATE robot_tasks SET result = ? WHERE id = ?', JSON.stringify(result), id);
}

export async function finishTask(id, { result = null, error = null } = {}) {
  await db.run(
    'UPDATE robot_tasks SET status = ?, result = COALESCE(?, result), error = ?, finished_at = ? WHERE id = ?',
    error ? 'error' : 'done',
    result == null ? null : JSON.stringify(result),
    error ? String(error).slice(0, 500) : null,
    nowIso(),
    id
  );
}

/** Tarefas que ficaram "running" quando o robô caiu voltam para a fila (ou falham se forem envios). */
export async function recoverTasks() {
  await db.run(
    "UPDATE robot_tasks SET status = 'error', error = 'O robô reiniciou no meio da tarefa.', finished_at = ? WHERE status = 'running'",
    nowIso()
  );
  // limpeza: guarda só 7 dias de histórico
  await db.run("DELETE FROM robot_tasks WHERE created_at < to_char(now() - interval '7 days', 'YYYY-MM-DD')");
}

export async function queuedCount(kind) {
  return (await db.get("SELECT COUNT(*) AS n FROM robot_tasks WHERE workspace_id = ? AND status IN ('queued','running') AND kind = ?", ws(), kind)).n;
}

/* ---------- Estado do robô ---------- */

/** Números de WhatsApp da equipe atual (padrão primeiro). */
export async function listNumbers(wsId = ws()) {
  return db.all(
    'SELECT id, label, phone, is_default AS "isDefault", active, created_at AS "createdAt" FROM wa_numbers WHERE workspace_id = ? AND active = 1 ORDER BY is_default DESC, id',
    wsId
  );
}

/**
 * Estado do robô visto pela equipe atual: só os números e a automação DELA.
 * O robô publica tudo junto em settings.robot_state (global): { numbers: {id: wa}, teams: {wsId: automação}, audit, name }.
 */
export async function robotState(settings = null) {
  const s = settings || (await getSettings());
  const state = parseJson(s.robot_state, {});
  const beat = s.robot_heartbeat_at ? new Date(s.robot_heartbeat_at).getTime() : 0;
  const online = Boolean(beat) && Date.now() - beat < ROBOT_STALE_MS;
  const wsId = wsOrNull();
  const live = state.numbers || {};
  const numbers = wsId
    ? (await listNumbers(wsId)).map((n) => {
        const w = live[n.id] || { status: 'off' };
        return { ...n, isDefault: Boolean(n.isDefault), status: online ? w.status || 'off' : 'robot-offline', qr: online && w.status === 'qr' ? w.qr : '', me: w.me || '', error: w.error || '', ready: online && w.status === 'connected' };
      })
    : [];
  const main = numbers[0] || { status: 'off', ready: false };
  return {
    name: state.name || DEFAULT_ROBOT_NAME,
    online,
    heartbeatAt: s.robot_heartbeat_at || '',
    audit: (wsId && state.auditTeams?.[wsId]) || { running: null, queued: 0, done: 0, failed: 0 },
    automation: (wsId && state.teams?.[wsId]) || {},
    numbers,
    // compatibilidade: "o" WhatsApp da equipe = número padrão
    wa: { ...main, status: main.status === 'robot-offline' ? 'off' : main.status },
    anyReady: numbers.some((n) => n.ready),
    cnpj: state.cnpj || null,
    metaAds: Boolean(state.metaAds),
    proposal: Boolean(state.proposal),
  };
}

export async function saveRobotState(state) {
  await setSettings({ robot_state: JSON.stringify(state), robot_heartbeat_at: nowIso() });
}
