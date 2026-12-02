-- Lead pediu para continuar em outro canal (e-mail ou outro WhatsApp): alternador do chat.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS alt_channel TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS alt_to TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS alt_at TEXT;
