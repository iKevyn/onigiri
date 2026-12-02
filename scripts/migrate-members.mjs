// Várias equipes por pessoa (idempotente, numa transação só).
//   node --env-file=.env scripts/migrate-members.mjs
import { readFileSync } from 'node:fs';
import { db } from '../src/pg.js';

const sql = readFileSync(new URL('../db/migrations/2026-11-14-members.sql', import.meta.url), 'utf8');
try {
  await db.raw.begin(async (t) => {
    await t.unsafe(sql);
  });
  console.log('Migração aplicada.');
  console.log(
    'Membros:',
    JSON.stringify(
      await db.all(
        `SELECT u.email, w.id AS ws, w.name, m.role FROM workspace_members m
         JOIN users u ON u.id = m.user_id JOIN workspaces w ON w.id = m.workspace_id ORDER BY w.id, u.email`
      )
    )
  );
  console.log('Números:', JSON.stringify(await db.all('SELECT id, workspace_id, label FROM wa_numbers WHERE active = 1 ORDER BY id')));
} finally {
  await db.end();
}
