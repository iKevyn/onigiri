-- 2026-11-14: uma pessoa pode estar em mais de uma equipe (troca no menu da conta).
-- users.workspace_id continua sendo a equipe ATIVA; workspace_members diz a quais ela tem acesso.
-- Idempotente.

CREATE TABLE IF NOT EXISTS workspace_members (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, workspace_id)
);
INSERT INTO workspace_members (user_id, workspace_id, role, created_at)
  SELECT id, workspace_id, role, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') FROM users
  ON CONFLICT DO NOTHING;
