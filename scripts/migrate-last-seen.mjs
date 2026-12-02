// Uso: node --env-file=.env scripts/migrate-last-seen.mjs
import { readFileSync } from 'node:fs';
import { db } from '../src/pg.js';
await db.run(readFileSync(new URL('../db/migrations/2026-11-13-last-seen.sql', import.meta.url), 'utf8').replace(/--.*$/gm, '').trim());
console.log('ok: users.last_seen_at');
process.exit(0);
