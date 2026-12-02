// Login do painel: senha em scrypt, sessão em cookie assinado (HMAC), sem tabela de sessão.
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { db } from './db.js';
import { enterWs } from './ws.js';

const COOKIE = 'onigiri_session';
const MAX_AGE_DAYS = 30;
const LOCK_AFTER = 5; // tentativas erradas seguidas
const LOCK_MINUTES = 15;

function secret() {
  const value = process.env.AUTH_SECRET;
  if (!value || value.length < 32) throw new Error('AUTH_SECRET ausente ou curto (mínimo 32 caracteres).');
  return value;
}

const nowIso = () => new Date().toISOString();
const b64 = (s) => Buffer.from(s).toString('base64url');
const sign = (payload) => createHmac('sha256', secret()).update(payload).digest('base64url');

export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

function verifyPassword(password, stored) {
  const [kind, salt, hash] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = scryptSync(String(password), Buffer.from(salt, 'base64url'), expected.length, { N: 16384, r: 8, p: 1 });
  return timingSafeEqual(expected, actual);
}

export function validPassword(password) {
  const p = String(password || '');
  if (!p.trim()) return 'Digite uma senha.';
  return '';
}

function sessionCookie(userId) {
  const exp = Date.now() + MAX_AGE_DAYS * 86400e3;
  const payload = b64(JSON.stringify({ u: userId, e: exp }));
  return `${payload}.${sign(payload)}`;
}

function readCookie(req) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return '';
}

function parseSession(value) {
  const [payload, sig] = String(value || '').split('.');
  if (!payload || !sig) return null;
  const expected = sign(payload);
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data.e > Date.now() ? data : null;
  } catch {
    return null;
  }
}

function setCookie(res, value, maxAgeSeconds) {
  const secure = process.env.VERCEL || process.env.ONIGIRI_CLOUD ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`);
}

const publicUser = (u) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  tourDone: Boolean(u.tour_done_at),
  workspaceId: u.workspace_id,
  workspaceName: u.workspace_name || '',
  role: u.role || 'member',
  isAdmin: Boolean(u.is_admin),
});

const loadUser = (id) =>
  db.get(
    `SELECT u.id, u.email, u.name, u.password_hash, u.tour_done_at, u.workspace_id, u.role, u.is_admin, u.last_seen_at, w.name AS workspace_name
     FROM users u JOIN workspaces w ON w.id = u.workspace_id WHERE u.id = ?`,
    id
  );

/** Exige login em /api/* (menos /api/auth/* e /api/health). */
export async function requireUser(req, res, next) {
  if (!req.path.startsWith('/api/') || req.path.startsWith('/api/auth/') || req.path === '/api/health') return next();
  const session = parseSession(readCookie(req));
  if (session) {
    const user = await loadUser(session.u);
    if (user?.password_hash) {
      req.user = publicUser(user);
      req.ws = user.workspace_id;
      // "última vez online": grava no máximo 1x por minuto (o painel chama /api/pulse a cada 5s)
      const now = Date.now();
      if (!user.last_seen_at || now - Date.parse(user.last_seen_at) > 60e3) {
        db.run('UPDATE users SET last_seen_at = ? WHERE id = ?', new Date(now).toISOString(), user.id).catch(() => {});
      }
      // tudo daqui para frente (rotas, consultas) roda dentro da equipe do usuário
      return enterWs(user.workspace_id, next);
    }
  }
  res.status(401).json({ error: 'Faça login para continuar.', login: true });
}

export function authRoutes(app) {
  app.get('/api/auth/me', async (req, res) => {
    const session = parseSession(readCookie(req));
    const user = session ? await loadUser(session.u) : null;
    if (!user?.password_hash) return res.status(401).json({ error: 'Sem sessão.' });
    res.json(publicUser(user));
  });

  app.post('/api/auth/login', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const user = email ? await db.get('SELECT * FROM users WHERE email = ?', email) : null;
    const fail = async (message = 'E-mail ou senha incorretos.') => {
      await new Promise((r) => setTimeout(r, 400));
      res.status(401).json({ error: message });
    };
    if (!user?.password_hash) return fail();
    if (user.locked_until && user.locked_until > nowIso()) {
      return fail(`Muitas tentativas. Tente de novo em alguns minutos.`);
    }
    if (!verifyPassword(password, user.password_hash)) {
      const attempts = (user.failed_attempts || 0) + 1;
      const lock = attempts >= LOCK_AFTER ? new Date(Date.now() + LOCK_MINUTES * 60e3).toISOString() : null;
      await db.run(
        'UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?',
        lock ? 0 : attempts,
        lock,
        user.id
      );
      return fail();
    }
    await db.run('UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = ? WHERE id = ?', nowIso(), user.id);
    setCookie(res, sessionCookie(user.id), MAX_AGE_DAYS * 86400);
    res.json(publicUser(await loadUser(user.id)));
  });

  app.post('/api/auth/logout', (req, res) => {
    setCookie(res, '', 0);
    res.json({ ok: true });
  });

  // Primeiro acesso: link com token de uso único para definir a senha.
  app.get('/api/auth/setup/:token', async (req, res) => {
    const user = await db.get(
      'SELECT email, name FROM users WHERE setup_token = ? AND setup_expires_at > ?',
      String(req.params.token),
      nowIso()
    );
    if (!user) return res.status(404).json({ error: 'Link inválido ou expirado. Peça um novo.' });
    res.json(user);
  });

  app.post('/api/auth/setup', async (req, res) => {
    const token = String(req.body?.token || '');
    const password = String(req.body?.password || '');
    const problem = validPassword(password);
    if (problem) return res.status(400).json({ error: problem });
    const user = await db.get(
      'SELECT * FROM users WHERE setup_token = ? AND setup_expires_at > ?',
      token,
      nowIso()
    );
    if (!token || !user) return res.status(404).json({ error: 'Link inválido ou expirado. Peça um novo.' });
    await db.run(
      'UPDATE users SET password_hash = ?, setup_token = NULL, setup_expires_at = NULL, failed_attempts = 0, locked_until = NULL, last_login_at = ? WHERE id = ?',
      hashPassword(password),
      nowIso(),
      user.id
    );
    setCookie(res, sessionCookie(user.id), MAX_AGE_DAYS * 86400);
    res.json(publicUser(await loadUser(user.id)));
  });
}
