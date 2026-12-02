-- 2026-11-14: perfil da equipe (o que ela vende) + dados do Instagram do lead (via Google/Serper).
-- Idempotente.

ALTER TABLE leads ADD COLUMN IF NOT EXISTS ig_followers INTEGER;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS ig_posts INTEGER;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS ig_checked_at TEXT;

