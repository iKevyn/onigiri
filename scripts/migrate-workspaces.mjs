// Aplica a migração de equipes + vários WhatsApps (idempotente, numa transação só).
//   node --env-file=.env scripts/migrate-workspaces.mjs
import { readFileSync } from 'node:fs';
import { db } from '../src/pg.js';

const sql = readFileSync(new URL('../db/migrations/2026-11-13-workspaces.sql', import.meta.url), 'utf8');
try {
  await db.raw.begin(async (t) => {
    await t.unsafe(sql);
  });
  console.log('Migração aplicada.');
  console.log('Equipes:', JSON.stringify(await db.all('SELECT id, name FROM workspaces ORDER BY id')));
  console.log('Números:', JSON.stringify(await db.all('SELECT id, workspace_id, label, is_default FROM wa_numbers ORDER BY id')));
  console.log('Usuários:', JSON.stringify(await db.all('SELECT email, workspace_id, role, is_admin FROM users ORDER BY id')));
} finally {
  await db.end();
}
