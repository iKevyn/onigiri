// Aplica a migração de Métricas (eventos de status + motivo de perda + histórico). Idempotente.
//   node --env-file=.env scripts/migrate-metricas.mjs
import { readFileSync } from 'node:fs';
import { db } from '../src/pg.js';

const sql = readFileSync(new URL('../db/migrations/2026-11-16-metricas.sql', import.meta.url), 'utf8');
try {
  await db.raw.begin(async (t) => {
    await t.unsafe(sql);
  });
  console.log('Migração aplicada.');
  console.log('Eventos por equipe:', JSON.stringify(await db.all('SELECT workspace_id, COUNT(*)::int AS n FROM lead_status_events GROUP BY 1 ORDER BY 1')));
} finally {
  await db.end();
}
