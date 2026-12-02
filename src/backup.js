import { mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Creates a consistent SQLite snapshot using VACUUM INTO.
 * Keeps the newest `keep` backups and removes older ones.
 */
export function backupDatabase(db, { dataDir, reason = 'manual', keep = 14 } = {}) {
  if (!dataDir) throw new Error('dataDir é obrigatório para backup.');
  const dir = join(dataDir, 'backups');
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = join(dir, `onigiri-${stamp}-${reason}.db`);
  const escaped = file.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}'`);

  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.db'))
    .map((name) => {
      const path = join(dir, name);
      return { path, mtime: statSync(path).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  for (const stale of files.slice(Math.max(0, keep))) {
    try {
      unlinkSync(stale.path);
    } catch {
      /* best effort */
    }
  }

  return {
    file,
    size: statSync(file).size,
    removed: Math.max(0, files.length - keep),
  };
}
