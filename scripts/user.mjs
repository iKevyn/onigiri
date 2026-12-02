// Equipes e usuários do painel.
//   node --env-file=.env scripts/user.mjs equipe criar "Comercial"
//   node --env-file=.env scripts/user.mjs equipes
//   node --env-file=.env scripts/user.mjs convidar email@x.com "Nome" [https://your-panel.example.com] [--equipe 2] [--membro]
//   node --env-file=.env scripts/user.mjs remover email@x.com
// Sem --equipe o convite é para a equipe 1. O convidado entra como dono da equipe (pode mexer nos
// números de WhatsApp); com --membro, só usa.
// O link vale 7 dias e só funciona uma vez; a pessoa define a própria senha.
import { randomBytes } from 'node:crypto';
import { db } from '../src/pg.js';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  if (i === -1) return null;
  const value = args[i + 1];
  args.splice(i, value && !value.startsWith('--') ? 2 : 1);
  return value && !value.startsWith('--') ? value : true;
};
const wsFlag = flag('--equipe');
const member = Boolean(flag('--membro'));
const [action, ...rest] = args;
const nowIso = () => new Date().toISOString();

function usage() {
  console.error('Uso: scripts/user.mjs equipe criar ["Nome da empresa"] | equipes | convidar email [nome] [url-base] [--equipe id] [--membro] | remover email');
  process.exit(1);
}

try {
  if (action === 'equipe' && rest[0] === 'criar') {
    // sem nome = empresa sem CNPJ (aparece assim no painel)
    const name = String(rest[1] || '').trim();
    const id = await db.tx(async (t) => {
      const { lastInsertRowid } = await t.run('INSERT INTO workspaces (name, created_at) VALUES (?, ?)', name, nowIso());
      // base da IA com os mesmos tópicos da equipe 1, mas vazia (cada equipe escreve a sua)
      await t.run(
        `INSERT INTO knowledge_base (workspace_id, key, title, content, tags, active, updated_at)
         SELECT ?, key, title, '', tags, 0, ? FROM knowledge_base WHERE workspace_id = 1`,
        lastInsertRowid,
        nowIso()
      );
      // o primeiro número já fica criado: o dono só escaneia o QR em Automação
      await t.run(
        "INSERT INTO wa_numbers (workspace_id, label, is_default, active, created_at) VALUES (?, 'WhatsApp', 1, 1, ?)",
        lastInsertRowid,
        nowIso()
      );
      return lastInsertRowid;
    });
    console.log(`Equipe "${name}" criada: id ${id}`);
  } else if (action === 'equipes') {
    const rows = await db.all(
      `SELECT w.id, w.name,
         (SELECT string_agg(u.email, ', ') FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = w.id) AS users,
         (SELECT COUNT(*) FROM wa_numbers n WHERE n.workspace_id = w.id AND n.active = 1) AS numbers,
         (SELECT COUNT(*) FROM leads l WHERE l.workspace_id = w.id) AS leads
       FROM workspaces w ORDER BY w.id`
    );
    console.table(rows);
  } else if (action === 'remover' || action === 'convidar') {
    const email = String(rest[0] || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) usage();
    if (action === 'remover') {
      const r = await db.run('DELETE FROM users WHERE email = ?', email);
      console.log(r.changes ? `Removido: ${email}` : `Não existe: ${email}`);
    } else {
      const [, name = '', base = 'http://localhost:4321'] = rest;
      const workspaceId = Number(wsFlag) || 1;
      const ws = await db.get('SELECT id, name FROM workspaces WHERE id = ?', workspaceId);
      if (!ws) throw new Error(`Equipe ${workspaceId} não existe (veja: scripts/user.mjs equipes).`);
      const token = randomBytes(24).toString('base64url');
      const expires = new Date(Date.now() + 7 * 86400e3).toISOString();
      await db.run(
        `INSERT INTO users (email, name, setup_token, setup_expires_at, created_at, workspace_id, role) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (email) DO UPDATE SET name = COALESCE(NULLIF(excluded.name, ''), users.name),
           setup_token = excluded.setup_token, setup_expires_at = excluded.setup_expires_at`,
        email,
        name || null,
        token,
        expires,
        nowIso(),
        workspaceId,
        member ? 'member' : 'owner'
      );
      await db.run(
        `INSERT INTO workspace_members (user_id, workspace_id, role, created_at)
         SELECT id, ?, ?, ? FROM users WHERE email = ? ON CONFLICT (user_id, workspace_id) DO UPDATE SET role = excluded.role`,
        workspaceId,
        member ? 'member' : 'owner',
        nowIso(),
        email
      );
      console.log(`Equipe: ${ws.name}`);
      console.log(`${base.replace(/\/$/, '')}/login.html#convite=${token}`);
    }
  } else {
    usage();
  }
} finally {
  await db.end();
}
