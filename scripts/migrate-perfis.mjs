// Aplica os perfis de equipe + Instagram (idempotente, numa transação só).
//   node --env-file=.env scripts/migrate-perfis.mjs
import { readFileSync } from 'node:fs';
import { db } from '../src/pg.js';

const sql = readFileSync(new URL('../db/migrations/2026-11-14-perfis.sql', import.meta.url), 'utf8');
try {
  await db.raw.begin(async (t) => {
    await t.unsafe(sql);
  });
  console.log('Migração aplicada.');
  console.log('Perfis:', JSON.stringify(await db.all("SELECT workspace_id, value FROM settings WHERE key = 'perfil' ORDER BY 1")));
} finally {
  await db.end();
}
