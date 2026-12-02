// Aplica os avisos em tempo real (idempotente, numa transação só).
//   node --env-file=.env scripts/migrate-realtime.mjs
import { readFileSync } from 'node:fs';
import { db } from '../src/pg.js';

const sql = readFileSync(new URL('../db/migrations/2026-11-14-realtime.sql', import.meta.url), 'utf8');
try {
  await db.raw.begin(async (t) => {
    await t.unsafe(sql);
  });
  console.log('Migração aplicada.');
  console.log('Equipes com canal:', JSON.stringify(await db.all('SELECT id, name, length(rt_key) AS k FROM workspaces ORDER BY id')));
} finally {
  await db.end();
}
