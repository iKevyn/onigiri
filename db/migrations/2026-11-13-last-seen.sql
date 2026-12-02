-- 2026-11-13: "última vez online" na tela de Usuários (admin). Idempotente.
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TEXT;
