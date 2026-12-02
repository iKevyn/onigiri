-- 2026-11-14: avisos em tempo real (Supabase Realtime, broadcast) no lugar de consultas repetidas na Vercel.
-- O banco avisa "mudou algo" no canal da equipe; o painel só então busca os dados (1 chamada por mudança real).
-- O aviso não leva conteúdo nenhum. O nome do canal é uma chave aleatória por equipe (workspaces.rt_key).
-- Idempotente.

ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS rt_key TEXT;
UPDATE workspaces SET rt_key = replace(gen_random_uuid()::text, '-', '') WHERE rt_key IS NULL;
ALTER TABLE workspaces ALTER COLUMN rt_key SET DEFAULT replace(gen_random_uuid()::text, '-', '');
ALTER TABLE workspaces ALTER COLUMN rt_key SET NOT NULL;

-- Avisa as equipes. Nunca pode quebrar a gravação que disparou o aviso.
CREATE OR REPLACE FUNCTION onigiri_ping(ws_ids INTEGER[], ev TEXT) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE k TEXT;
BEGIN
  FOR k IN SELECT rt_key FROM workspaces WHERE id = ANY(ws_ids) LOOP
    PERFORM realtime.send(jsonb_build_object('at', now()), ev, 'onigiri:' || k, false);
  END LOOP;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'onigiri_ping: %', SQLERRM;
END $$;

-- Mensagens (chegou, saiu, mudou status): um aviso por comando, não por linha.
CREATE OR REPLACE FUNCTION onigiri_msg_ping() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM onigiri_ping(ARRAY(SELECT DISTINCT l.workspace_id FROM changed c JOIN leads l ON l.id = c.lead_id), 'msg');
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS onigiri_msg_ins ON messages;
CREATE TRIGGER onigiri_msg_ins AFTER INSERT ON messages
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION onigiri_msg_ping();
DROP TRIGGER IF EXISTS onigiri_msg_upd ON messages;
CREATE TRIGGER onigiri_msg_upd AFTER UPDATE ON messages
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION onigiri_msg_ping();

-- Leads novos (coleta do robô, contato novo no WhatsApp).
CREATE OR REPLACE FUNCTION onigiri_lead_ping() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM onigiri_ping(ARRAY(SELECT DISTINCT workspace_id FROM changed), 'leads');
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS onigiri_lead_ins ON leads;
CREATE TRIGGER onigiri_lead_ins AFTER INSERT ON leads
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION onigiri_lead_ping();
