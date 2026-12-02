// Rotas do painel. Roda igual no Mac (src/server.js) e na Vercel (api/index.js).
// Na Vercel não existe Chrome, WhatsApp nem Ollama: essas rotas respondem 503 até o robô do Mac assumir (fase 2).
import express from 'express';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addActivity,
  dateSp,
  db,
  getLead,
  getSettings,
  hydrate,
  isCloud,
  logStatus,
  listTags,
  placeKeyFor,
  publicSettings,
  setSettings,
  TODAY_SP,
  upsertCollectedLeads,
} from './db.js';
import { isUniqueViolation, PER_REQUEST, requestDb } from './pg.js';
import { authRoutes, requireUser } from './auth.js';
import { RAMOS } from './ramos.js';
import {
  automationStatus,
  pauseAutomation,
  retryLead,
  saveAutomationSettings,
  startAutomation,
} from './automation.js';
import { listConversations, markConversationRead, mediaDir, pendingReplies } from './whatsapp-inbox.js';
import { canAudit, getAudit, leadsToAudit } from './audit.js';
import { getProposal } from './proposal.js';
import { scheduleSync, sheetsStatus } from './sheets.js';
import { addMessage, listKnowledge, listMessages, saveKnowledge } from './ai.js';
import { createTask, DEFAULT_ROBOT_NAME, getTask, listNumbers, queuedCount, robotState, waitTask } from './tasks.js';
import { ws } from './ws.js';
import { computeMetrics } from './metrics.js';
import { isChain, leadOpportunity, opportunityScore } from '../public/opportunity.js';
import { profileKey } from '../public/profiles.js';
import { csvCell, normalizeEmail, normalizePhone, parseNumber } from './utils.js';

// No Cloudflare Workers não há caminho de arquivo (import.meta.url vazio).
const root = import.meta.url ? dirname(dirname(fileURLToPath(import.meta.url))) : "/onigiri";
const STATUSES = ['novo', 'contatado', 'negociacao', 'ganho', 'perdido'];

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
if (PER_REQUEST) app.use(requestDb); // Cloudflare Workers: conexão por pedido
app.use(express.json({ limit: '1mb' }));
if (!isCloud) app.use(express.static(join(root, 'public'))); // na Vercel a pasta public vai pela CDN
authRoutes(app);
app.use(requireUser);

/* ---------- Robô do Mac ----------
   Coleta, diagnóstico, IA e WhatsApp rodam no robô (src/robot.js). O painel cria uma tarefa na fila
   e, nas ações rápidas, espera o resultado. */
const OFFLINE_MSG = `O ${DEFAULT_ROBOT_NAME} está offline (desligado ou dormindo). O pedido fica na fila e roda quando ele voltar.`;

async function needRobot(res, { strict = false } = {}) {
  const robot = await robotState();
  if (!robot.online && strict) {
    res.status(503).json({ error: OFFLINE_MSG.replace(' O pedido fica na fila e roda quando ele voltar.', ''), robot: false });
    return null;
  }
  return robot;
}

/** Cria a tarefa e espera o resultado (ações rápidas). */
async function runTask(res, kind, payload, user, { timeout = 50_000 } = {}) {
  const robot = await needRobot(res, { strict: true });
  if (!robot) return null;
  const task = await waitTask(await createTask(kind, payload, user), timeout);
  if (task.status === 'error') {
    res.status(400).json({ error: task.error });
    return null;
  }
  if (task.timeout) {
    res.status(504).json({ error: `O ${DEFAULT_ROBOT_NAME} está demorando para responder. Tente de novo em instantes.` });
    return null;
  }
  return task.result;
}

function buildFilters(query) {
  const where = ['workspace_id = ?'];
  const params = [ws()];
  const q = String(query.q || '').trim();
  if (q) {
    const like = `%${q}%`;
    where.push('(name ILIKE ? OR phone ILIKE ? OR address ILIKE ? OR category ILIKE ? OR notes ILIKE ? OR tags ILIKE ?)');
    params.push(like, like, like, like, like, like);
  }
  const status = String(query.status || '').trim();
  if (status && status !== 'todos') {
    const list = status.split(',').filter((s) => STATUSES.includes(s));
    if (list.length) {
      where.push(`status IN (${list.map(() => '?').join(',')})`);
      params.push(...list);
    }
  }
  const tag = String(query.tag || '').trim();
  if (tag) {
    where.push('tags LIKE ?');
    params.push(`%"${tag}"%`);
  }
  const source = String(query.source || '').trim();
  if (source) {
    where.push('source = ?');
    params.push(source);
  }
  const follow = String(query.follow || '').trim();
  if (follow === 'today') {
    where.push(`follow_up_at IS NOT NULL AND follow_up_at <> '' AND ${dateSp('follow_up_at')} = ${TODAY_SP}`);
  } else if (follow === 'overdue') {
    where.push(`follow_up_at IS NOT NULL AND follow_up_at <> '' AND ${dateSp('follow_up_at')} < ${TODAY_SP}`);
  } else if (follow === 'pending') {
    where.push("follow_up_at IS NOT NULL AND follow_up_at <> ''");
  } else if (follow === 'none') {
    where.push("(follow_up_at IS NULL OR follow_up_at = '')");
  }

  const sorts = {
    recent: 'created_at DESC, id DESC',
    oldest: 'created_at ASC, id ASC',
    name: 'lower(name) ASC',
    follow: "CASE WHEN follow_up_at IS NULL OR follow_up_at = '' THEN 1 ELSE 0 END, follow_up_at ASC",
    value: 'value DESC',
  };
  const order = sorts[String(query.sort || 'recent')] || sorts.recent;
  return { clause: `WHERE ${where.join(' AND ')}`, params, order };
}

app.get('/api/health', (req, res) => res.json({ ok: true, cloud: isCloud }));
// realtime: canal da equipe no Supabase Realtime (só avisos "mudou algo", sem conteúdo).
// Sem SUPABASE_URL/SUPABASE_PUBLISHABLE_KEY o painel continua consultando de tempos em tempos.
app.get('/api/me', async (req, res) => {
  let realtime = null;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (url && key) {
    const row = await db.get('SELECT rt_key AS k FROM workspaces WHERE id = ?', ws()).catch(() => null);
    if (row?.k) realtime = { url, key, topic: `onigiri:${row.k}` };
  }
  // equipes a que a pessoa tem acesso (troca no menu da conta). Espaço pessoal só tem o próprio dono.
  const teams = await db
    .all(
      `SELECT w.id, w.name FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.user_id = ? ORDER BY w.id`,
      req.user.id
    )
    .catch(() => []);
  res.json({ ...req.user, realtime, teams });
});
// Troca a equipe ativa. Só para equipes em que a pessoa é membro (workspace_members).
app.post('/api/me/team', async (req, res) => {
  const id = Number(req.body?.id) || 0;
  const member = await db.get('SELECT role FROM workspace_members WHERE user_id = ? AND workspace_id = ?', req.user.id, id);
  if (!member) return res.status(403).json({ error: 'Você não tem acesso a essa equipe.' });
  await db.run('UPDATE users SET workspace_id = ?, role = ? WHERE id = ?', id, member.role, req.user.id);
  res.json({ ok: true, workspaceId: id });
});
// Tour "Como usar": marca como visto (ou desmarca, para rever no próximo acesso)
app.post('/api/me/tour', async (req, res) => {
  const done = req.body?.done !== false;
  await db.run('UPDATE users SET tour_done_at = ? WHERE id = ?', done ? new Date().toISOString() : null, req.user.id);
  res.json({ tourDone: done });
});

// Admin (is_admin): quem está cadastrado no Onigiri, de todas as equipes.
// Só dados de conta. Nada de conversas, mensagens ou leads de ninguém.
app.get('/api/admin/users', async (req, res) => {
  if (!req.user?.isAdmin) return res.status(403).json({ error: 'Só o administrador vê isso.' });
  const users = await db.all(
    `SELECT u.id, u.name, u.email, u.role, u.is_admin AS "isAdmin", u.created_at AS "createdAt",
            u.last_login_at AS "lastLoginAt", u.last_seen_at AS "lastSeenAt", (u.password_hash IS NOT NULL) AS active,
            w.id AS "workspaceId", w.name AS "workspaceName"
     FROM users u LEFT JOIN workspaces w ON w.id = u.workspace_id
     ORDER BY u.created_at ASC, u.id ASC`
  );
  // conversas são da equipe (todos da equipe dividem o WhatsApp). Só contagem, nunca conteúdo.
  // ativa = teve mensagem nos últimos 7 dias
  const since = new Date(Date.now() - 7 * 864e5).toISOString();
  const teams = await db.all(
    `SELECT w.id, w.name,
       (SELECT COUNT(*) FROM conversations c JOIN leads l ON l.id = c.lead_id
         WHERE l.workspace_id = w.id AND c.channel = 'whatsapp' AND c.last_message_at >= ?) AS "activeConversations",
       (SELECT COUNT(*) FROM conversations c JOIN leads l ON l.id = c.lead_id
         WHERE l.workspace_id = w.id AND c.channel = 'whatsapp' AND c.last_message_at IS NOT NULL) AS "conversations"
     FROM workspaces w ORDER BY w.id ASC`,
    since
  );
  res.json({ users: users.map((u) => ({ ...u, active: Boolean(u.active), isAdmin: Boolean(u.isAdmin) })), teams });
});

app.get('/api/leads', async (req, res) => {
  const { clause, params, order } = buildFilters(req.query);
  const rows = await db.all(`SELECT * FROM leads ${clause} ORDER BY ${order} LIMIT 2000`, ...params);
  const leads = rows.map(hydrate);
  if (req.query.sort === 'opportunity') {
    const perfil = (await getSettings()).perfil;
    leads.sort((a, b) => opportunityScore(b, perfil) - opportunityScore(a, perfil));
  }
  res.json(leads);
});

app.get('/api/leads/:id', async (req, res) => {
  const lead = await getLead(Number(req.params.id));
  if (!lead) return res.status(404).json({ error: 'Lead não encontrado.' });
  res.json(lead);
});

app.post('/api/leads', async (req, res) => {
  const body = req.body || {};
  if (!body.name || !String(body.name).trim()) {
    return res.status(400).json({ error: 'Informe o nome do lead.' });
  }
  const now = new Date().toISOString();
  const lead = {
    name: String(body.name).trim(),
    category: body.category || '',
    phone: normalizePhone(body.phone),
    website: body.website || '',
    address: body.address || '',
    mapsUrl: body.mapsUrl || '',
    source: body.source || 'manual',
    status: STATUSES.includes(body.status) ? body.status : 'novo',
    value: parseNumber(body.value),
    tags: Array.isArray(body.tags) ? body.tags : [],
    notes: body.notes || '',
    followUpAt: body.followUpAt || null,
  };
  const key = placeKeyFor({ ...lead, externalId: null });
  const info = await db.run(
    `INSERT INTO leads (workspace_id, place_key, name, category, phone, website, address, maps_url, source, status, value, tags, notes, follow_up_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ws(),
    key,
    lead.name,
    lead.category || null,
    lead.phone || null,
    lead.website || null,
    lead.address || null,
    lead.mapsUrl || null,
    lead.source,
    lead.status,
    lead.value,
    JSON.stringify(lead.tags),
    lead.notes || null,
    lead.followUpAt || null,
    now,
    now
  );
  const id = Number(info.lastInsertRowid);
  await addActivity(id, 'sistema', `Lead criado manualmente${req.user ? ` por ${req.user.name || req.user.email}` : ''}.`, now);
  scheduleSync();
  res.status(201).json(await getLead(id));
});

app.patch('/api/leads/:id', async (req, res) => {
  const id = Number(req.params.id);
  const current = await db.get('SELECT * FROM leads WHERE id = ? AND workspace_id = ?', id, ws());
  if (!current) return res.status(404).json({ error: 'Lead não encontrado.' });

  const body = req.body || {};
  const fields = [];
  const values = [];

  const set = (column, value) => {
    fields.push(`${column} = ?`);
    values.push(value);
  };

  if (body.name !== undefined) set('name', String(body.name).trim());
  if (body.category !== undefined) set('category', body.category || null);
  if (body.phone !== undefined) set('phone', normalizePhone(body.phone) || null);
  if (body.website !== undefined) set('website', body.website || null);
  if (body.address !== undefined) set('address', body.address || null);
  if (body.mapsUrl !== undefined) set('maps_url', body.mapsUrl || null);
  if (body.value !== undefined) set('value', parseNumber(body.value));
  if (body.notes !== undefined) set('notes', body.notes || null);
  if (body.followUpAt !== undefined) set('follow_up_at', body.followUpAt || null);
  if (body.lostReason !== undefined) set('lost_reason', String(body.lostReason || '').trim().slice(0, 80) || null);
  if (body.tags !== undefined) {
    const tags = Array.isArray(body.tags)
      ? body.tags.map((t) => String(t).trim()).filter(Boolean)
      : String(body.tags)
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
    set('tags', JSON.stringify([...new Set(tags)]));
  }

  let statusChanged = null;
  if (body.status !== undefined && STATUSES.includes(body.status) && body.status !== current.status) {
    statusChanged = { from: current.status, to: body.status };
    set('status', body.status);
    if (body.status === 'contatado') set('last_contact_at', new Date().toISOString());
  }

  if (!fields.length) return res.json(await getLead(id));

  const now = new Date().toISOString();
  set('updated_at', now);
  values.push(id);
  await db.run(`UPDATE leads SET ${fields.join(', ')} WHERE id = ?`, ...values);
  if (statusChanged) {
    await addActivity(id, 'sistema', `Status alterado de "${statusChanged.from}" para "${statusChanged.to}".`, now);
    await logStatus(id, statusChanged.from, statusChanged.to, req.user?.email || null, now);
  }
  scheduleSync();
  res.json(await getLead(id));
});

app.delete('/api/leads/:id', async (req, res) => {
  const info = await db.run('DELETE FROM leads WHERE id = ? AND workspace_id = ?', Number(req.params.id) || 0, ws());
  if (info.changes === 0) return res.status(404).json({ error: 'Lead não encontrado.' });
  scheduleSync();
  res.json({ ok: true });
});

app.post('/api/leads/:id/activities', async (req, res) => {
  const id = Number(req.params.id);
  const lead = await db.get('SELECT * FROM leads WHERE id = ? AND workspace_id = ?', id, ws());
  if (!lead) return res.status(404).json({ error: 'Lead não encontrado.' });

  const content = String(req.body?.content || '').trim();
  if (!content) return res.status(400).json({ error: 'Escreva a anotação.' });
  const type = ['nota', 'ligacao', 'whatsapp', 'email', 'reuniao', 'sistema'].includes(req.body?.type)
    ? req.body.type
    : 'nota';
  const now = new Date().toISOString();
  await addActivity(id, type, content, now);

  const contact = ['ligacao', 'whatsapp', 'email', 'reuniao'].includes(type);
  if (contact) {
    await db.run('UPDATE leads SET last_contact_at = ?, updated_at = ? WHERE id = ?', now, now, id);
    if (lead.status === 'novo') {
      await db.run("UPDATE leads SET status = 'contatado' WHERE id = ?", id);
      await addActivity(id, 'sistema', 'Status alterado de "novo" para "contatado".', now);
      await logStatus(id, 'novo', 'contatado', req.user?.email || null, now);
    }
  }
  scheduleSync();
  res.status(201).json(await getLead(id));
});

app.get('/api/tags', async (req, res) => res.json(await listTags()));

app.post('/api/leads/:id/opt-out', async (req, res) => {
  const id = Number(req.params.id);
  const lead = await db.get('SELECT id FROM leads WHERE id = ? AND workspace_id = ?', id, ws());
  if (!lead) return res.status(404).json({ error: 'Lead não encontrado.' });
  const value = req.body?.optOut === false ? 0 : 1;
  await db.run('UPDATE leads SET opt_out = ?, updated_at = ? WHERE id = ?', value, new Date().toISOString(), id);
  return res.json(await getLead(id));
});

app.get('/api/automation', async (req, res) => res.json({ ...(await automationStatus()), cloud: isCloud }));

// O robô conecta sozinho; aqui só informa o estado (e o QR aparece na tela de Automação).
app.post('/api/automation/connect', async (req, res) => {
  const status = await automationStatus();
  const message = !status.robotOnline
    ? `O ${status.robotName} está offline. Ligue ele para conectar o WhatsApp.`
    : status.whatsappReady
      ? `WhatsApp conectado (${status.whatsappNumber}).`
      : status.whatsappQr
        ? 'Escaneie o QR que apareceu na tela com o celular do número oficial.'
        : 'Conectando o WhatsApp... aguarde alguns segundos.';
  res.json({ ready: status.whatsappReady, message, status });
});

// Desconecta o número (padrão, se não disser qual) e gera um QR novo.
app.post('/api/automation/reset-whatsapp', async (req, res) => {
  const number = await ownNumber(req.body?.waNumberId);
  if (!number) return res.status(404).json({ error: 'Número não encontrado.' });
  if (!(await needRobot(res, { strict: true }))) return;
  await createTask('wa_reset', { waNumberId: number.id }, req.user);
  res.json({ ok: true, message: 'Gerando um QR novo...' });
});

/* ---------- Números de WhatsApp da equipe ---------- */
// Número da equipe atual (o padrão quando id vazio).
async function ownNumber(id) {
  const list = await listNumbers();
  return id ? list.find((n) => n.id === Number(id)) : list[0];
}
const ownerOnly = (req, res, next) =>
  req.user?.role === 'owner' ? next() : res.status(403).json({ error: 'Só o dono da equipe pode mexer nos números.' });

app.get('/api/wa-numbers', async (req, res) => {
  const robot = await robotState();
  res.json({ robotOnline: robot.online, robotName: robot.name, numbers: robot.numbers });
});

app.post('/api/wa-numbers', ownerOnly, async (req, res) => {
  const label = String(req.body?.label || '').trim().slice(0, 40) || 'WhatsApp';
  const count = (await listNumbers()).length;
  if (count >= 5) return res.status(400).json({ error: 'Limite de 5 números por equipe.' });
  await db.run(
    'INSERT INTO wa_numbers (workspace_id, label, is_default, active, created_at) VALUES (?, ?, ?, 1, ?)',
    ws(),
    label,
    count ? 0 : 1,
    new Date().toISOString()
  );
  const robot = await robotState();
  res.status(201).json({ robotOnline: robot.online, numbers: robot.numbers });
});

app.patch('/api/wa-numbers/:id', ownerOnly, async (req, res) => {
  const number = await ownNumber(req.params.id);
  if (!number) return res.status(404).json({ error: 'Número não encontrado.' });
  if (req.body?.label !== undefined) {
    const label = String(req.body.label).trim().slice(0, 40);
    if (label) await db.run('UPDATE wa_numbers SET label = ? WHERE id = ?', label, number.id);
  }
  if (req.body?.isDefault) {
    await db.tx(async (t) => {
      await t.run('UPDATE wa_numbers SET is_default = 0 WHERE workspace_id = ?', ws());
      await t.run('UPDATE wa_numbers SET is_default = 1 WHERE id = ?', number.id);
    });
  }
  res.json({ numbers: (await robotState()).numbers });
});

// Remove o número: o robô desconecta e apaga a sessão. Conversas e leads continuam na equipe.
app.delete('/api/wa-numbers/:id', ownerOnly, async (req, res) => {
  const number = await ownNumber(req.params.id);
  if (!number) return res.status(404).json({ error: 'Número não encontrado.' });
  await db.tx(async (t) => {
    await t.run('UPDATE wa_numbers SET active = 0, is_default = 0 WHERE id = ?', number.id);
    if (number.isDefault) {
      await t.run(
        'UPDATE wa_numbers SET is_default = 1 WHERE id = (SELECT id FROM wa_numbers WHERE workspace_id = ? AND active = 1 ORDER BY id LIMIT 1)',
        ws()
      );
    }
  });
  res.json({ numbers: (await robotState()).numbers });
});

app.post('/api/automation/start', async (req, res) => {
  try {
    res.json(await startAutomation());
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post('/api/automation/pause', async (req, res) => {
  res.json(await pauseAutomation(req.body?.reason));
});

app.post('/api/automation/run-once', async (req, res) => {
  const result = await runTask(res, 'auto_run_once', {}, req.user, { timeout: 55_000 });
  if (result) res.json({ result, status: await automationStatus() });
});

app.put('/api/automation/settings', async (req, res) => {
  res.json(await saveAutomationSettings(req.body || {}));
});

app.post('/api/automation/test', async (req, res) => {
  const phone = normalizePhone(req.body?.phone);
  if (!phone || phone.length < 10) return res.status(400).json({ error: 'Informe um telefone válido com DDD.' });
  const number = await ownNumber(req.body?.waNumberId);
  if (!number) return res.status(400).json({ error: 'Nenhum número de WhatsApp ligado.' });
  const result = await runTask(res, 'wa_test', { phone, message: req.body?.message, waNumberId: number.id }, req.user, { timeout: 30_000 });
  if (result) res.json(result);
});

app.post('/api/automation/retry/:id', async (req, res) => {
  res.json({ ...(await retryLead(req.params.id)), status: await automationStatus() });
});

app.get('/api/stats', async (req, res) => {
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  const W = ws();
  const [groups, total, followToday, followOverdue, pipelineValue, open, novos, contactedWeek] = await Promise.all([
    db.all('SELECT status, COUNT(*) AS total FROM leads WHERE workspace_id = ? GROUP BY status', W),
    db.get('SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ?', W),
    db.get(
      `SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ? AND follow_up_at IS NOT NULL AND follow_up_at <> '' AND ${dateSp('follow_up_at')} = ${TODAY_SP}`,
      W
    ),
    db.get(
      `SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ? AND follow_up_at IS NOT NULL AND follow_up_at <> '' AND ${dateSp('follow_up_at')} < ${TODAY_SP}`,
      W
    ),
    db.get("SELECT COALESCE(SUM(value), 0) AS v FROM leads WHERE workspace_id = ? AND status IN ('novo','contatado','negociacao')", W),
    db.get("SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ? AND status IN ('novo','contatado','negociacao')", W),
    db.all(
      "SELECT name, website, tags, audit_issues, website_status, instagram, ig_followers, ig_checked_at FROM leads WHERE workspace_id = ? AND status = 'novo'",
      W
    ),
    db.get(
      `SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ? AND last_contact_at IS NOT NULL AND last_contact_at <> ''
         AND ${dateSp('last_contact_at')} >= to_char((now() AT TIME ZONE 'America/Sao_Paulo') - interval '6 days', 'YYYY-MM-DD')`,
      W
    ),
  ]);
  for (const row of groups) byStatus[row.status] = row.total;
  const opportunities = { none: 0, weak: 0, chain: 0 };
  const perfil = (await getSettings()).perfil;
  for (const lead of novos) {
    if (isChain(lead.name)) opportunities.chain += 1;
    else {
      const key = leadOpportunity(lead, perfil).key;
      if (key in opportunities) opportunities[key] += 1;
    }
  }
  res.json({
    total: total.n,
    byStatus,
    followToday: followToday.n,
    followOverdue: followOverdue.n,
    pipelineValue: Number(pipelineValue.v) || 0,
    open: open.n,
    opportunities,
    contactedWeek: contactedWeek.n,
  });
});

app.get('/api/metrics', async (req, res) => {
  res.json(await computeMetrics({ days: req.query.days, numberId: req.query.number }));
});

app.get('/api/settings', async (req, res) => res.json(await publicSettings()));

app.put('/api/settings', async (req, res) => {
  const body = req.body || {};
  const patch = {};
  if (body.defaultProvider !== undefined) patch.default_provider = body.defaultProvider;
  if (body.defaultLocation !== undefined) patch.default_location = body.defaultLocation;
  if (body.whatsappTemplate !== undefined) patch.whatsapp_template = body.whatsappTemplate;
  if (body.collectLimit !== undefined) patch.collect_limit = String(parseNumber(body.collectLimit, 20));
  if (body.googlePlacesApiKey) patch.google_places_api_key = String(body.googlePlacesApiKey).trim();
  if (body.removePlacesKey) patch.google_places_api_key = '';
  if (body.serperApiKey) patch.serper_api_key = String(body.serperApiKey).trim();
  if (body.removeSerperKey) patch.serper_api_key = '';
  if (body.braveApiKey) patch.brave_api_key = String(body.braveApiKey).trim();
  if (body.removeBraveKey) patch.brave_api_key = '';
  if (body.sheetsSpreadsheetId !== undefined) patch.sheets_spreadsheet_id = String(body.sheetsSpreadsheetId).trim();
  if (body.sheetsTab !== undefined) patch.sheets_tab = String(body.sheetsTab).trim().slice(0, 60);
  if (body.sheetsServiceAccount !== undefined) patch.sheets_service_account = String(body.sheetsServiceAccount).trim();
  if (body.sheetsAutoSync !== undefined) patch.sheets_auto_sync = body.sheetsAutoSync ? '1' : '0';
  if (body.perfil !== undefined) patch.perfil = profileKey(body.perfil);
  if (body.waSoLeads !== undefined) patch.wa_so_leads = body.waSoLeads ? '1' : '0';
  await setSettings(patch);
  res.json(await publicSettings());
});

app.post('/api/collect', async (req, res) => {
  const query = String(req.body?.query || '').trim();
  const isCnpj = req.body?.provider === 'cnpj';
  const ramo = isCnpj && RAMOS[req.body?.ramo] ? req.body.ramo : '';
  if (!query && !ramo) return res.status(400).json({ error: isCnpj ? 'Escolha um ramo ou digite uma atividade.' : 'Informe o que buscar (ex: "pizzarias", "clínicas de estética").' });
  const location = String(req.body?.location || '').trim();
  const limit = Math.max(1, Math.min(100, Math.round(parseNumber(req.body?.limit, 20))));
  const provider = ['auto', 'places', 'maps', 'ecommerce', 'cnpj', 'meta'].includes(req.body?.provider) ? req.body.provider : 'auto';
  const platforms = Array.isArray(req.body?.platforms)
    ? req.body.platforms.filter((p) => ['nuvemshop', 'shopify', 'lojaintegrada', 'tray', 'woocommerce', 'vtex'].includes(p))
    : [];

  if (provider === 'places' && !(await getSettings()).google_places_api_key) {
    return res.status(400).json({ error: 'Configure a chave da Google Places API antes de usar essa fonte.' });
  }

  const settings = await getSettings();
  const chosen =
    provider === 'cnpj' ? 'cnpj' : provider === 'ecommerce' ? 'ecommerce' : provider === 'meta' ? 'meta' : provider === 'places' || (provider === 'auto' && settings.google_places_api_key) ? 'places' : 'maps';
  const robot = await needRobot(res);
  if (chosen === 'cnpj' && !robot.cnpj) return res.status(409).json({ error: 'O robô do Mac ainda não foi atualizado para empresas novas.' });
  if (chosen === 'meta' && robot.online && !robot.metaAds) return res.status(409).json({ error: 'O robô do Mac ainda não foi atualizado para anunciantes Meta. Reinicie o robô.' });
  const onlyAds = req.body?.onlyAds === true;
  const noAds = !onlyAds && req.body?.noAds === true;
  const days = [30, 60, 90, 180].includes(Number(req.body?.days)) ? Number(req.body.days) : 90;
  const mei = req.body?.mei === true;
  const jobId = await createTask('collect', { query, location, limit, provider, platforms, onlyAds, noAds, ramo, days, mei }, req.user);
  res.status(202).json({ jobId, provider: chosen, robotOnline: robot.online });
});

// Empresas novas (CNPJ): situação da base no Mac + ramos prontos
app.get('/api/cnpj', async (req, res) => {
  const robot = await robotState();
  // supported = o robô do Mac já tem o código de CNPJ (publica robot_state.cnpj)
  res.json({ supported: Boolean(robot.cnpj), robotOnline: robot.online, robotName: robot.name, ...(robot.cnpj || { base: null, syncing: null }), ramos: Object.entries(RAMOS).map(([id, r]) => ({ id, label: r.label })) });
});
app.post('/api/cnpj/sync', async (req, res) => {
  const robot = await needRobot(res, { strict: true });
  if (!robot) return;
  await createTask('cnpj_sync', {}, req.user);
  res.status(202).json({ ok: true });
});

// Andamento da coleta: o robô grava o progresso na tarefa.
app.get('/api/collect/:id', async (req, res) => {
  const task = await getTask(req.params.id);
  if (!task || task.kind !== 'collect') return res.status(404).json({ error: 'Coleta não encontrada.' });
  const job = task.result || {};
  if (task.status === 'error') return res.json({ ...job, status: 'error', error: task.error, message: task.error, pct: job.pct || 0, log: job.log || [] });
  if (task.status === 'queued') {
    const robot = await robotState();
    const message = robot.online ? `Na fila do ${robot.name}...` : `Aguardando o ${robot.name} (offline). A coleta começa quando ele voltar.`;
    return res.json({ status: 'running', pct: 1, message, log: [], found: 0, created: 0, updated: 0, query: task.payload.query });
  }
  res.json({ pct: 2, message: 'Iniciando coleta...', log: [], found: 0, created: 0, updated: 0, ...job, status: job.status || 'running' });
});

app.post('/api/import', async (req, res) => {
  const leads = Array.isArray(req.body?.leads) ? req.body.leads : [];
  if (!leads.length) return res.status(400).json({ error: 'Nenhum lead para importar.' });
  const result = await upsertCollectedLeads(leads);
  scheduleSync();
  res.json(result);
});

app.get('/api/sheets', async (req, res) => res.json(await sheetsStatus()));

app.post('/api/sheets/sync', async (req, res) => {
  const result = await runTask(res, 'sheets_sync', {}, req.user, { timeout: 55_000 });
  if (result) res.json({ ...(await sheetsStatus()), ...result });
});

app.get('/api/export.csv', async (req, res) => {
  const { clause, params, order } = buildFilters(req.query);
  const rows = (await db.all(`SELECT * FROM leads ${clause} ORDER BY ${order}`, ...params)).map(hydrate);
  const header = [
    'Nome',
    'Categoria',
    'Telefone',
    'Site',
    'Endereço',
    'Avaliação',
    'Avaliações',
    'Status',
    'Valor',
    'Tags',
    'Follow-up',
    'Último contato',
    'Fonte',
    'Google Maps',
    'Criado em',
    'Observações',
  ];
  const lines = [header.map(csvCell).join(';')];
  for (const lead of rows) {
    lines.push(
      [
        lead.name,
        lead.category,
        lead.phone,
        lead.website,
        lead.address,
        lead.rating,
        lead.reviews,
        lead.status,
        String(lead.value).replace('.', ','),
        lead.tags.join(', '),
        lead.follow_up_at,
        lead.last_contact_at,
        lead.source,
        lead.maps_url,
        lead.created_at,
        lead.notes,
      ]
        .map(csvCell)
        .join(';')
    );
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="leads-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(`﻿${lines.join('\r\n')}`);
});

/* ---------- Conversa + IA ---------- */
app.get('/api/leads/:id/messages', async (req, res) => {
  const lead = await db.get('SELECT id FROM leads WHERE id = ? AND workspace_id = ?', Number(req.params.id) || 0, ws());
  if (!lead) return res.status(404).json({ error: 'Lead não encontrado.' });
  res.json(await listMessages(lead.id));
});

app.post('/api/leads/:id/messages', async (req, res) => {
  const lead = await getLead(Number(req.params.id));
  if (!lead) return res.status(404).json({ error: 'Lead não encontrado.' });
  const direction = req.body?.direction === 'out' ? 'out' : 'in';
  await addMessage(lead.id, { direction, body: req.body?.body, meta: { source: 'manual', by: req.user?.email } });
  res.json(await listMessages(lead.id));
});

// Envio real pelo WhatsApp oficial: grava a mensagem como "enviando" e o robô manda.
app.post('/api/leads/:id/messages/send', async (req, res) => {
  const lead = await getLead(Number(req.params.id));
  if (!lead) return res.status(404).json({ error: 'Lead não encontrado.' });
  const text = String(req.body?.body || '').trim();
  if (!text) return res.status(400).json({ error: 'Mensagem vazia.' });
  const robot = await robotState();
  const by = req.user?.name || req.user?.email;

  // alternador: e-mail (pedido pelo lead ou o e-mail da ficha)
  if (req.body?.channel === 'email') {
    const to = normalizeEmail(req.body?.to || (lead.alt_channel === 'email' ? lead.alt_to : '') || lead.email);
    if (!to) return res.status(400).json({ error: 'Lead sem e-mail.' });
    if (!robot.online) return res.status(503).json({ error: OFFLINE_MSG.split('.')[0] + '.' });
    const messageId = await addMessage(lead.id, { direction: 'out', body: text, status: 'sending', meta: { source: 'conversa', by: req.user?.email, via: 'email', to } });
    await createTask('email_send', { leadId: lead.id, messageId, text, to, by }, req.user);
    return res.json({ queued: true, messageId, messages: await listMessages(lead.id) });
  }

  // WhatsApp: o da ficha ou o outro número que o lead passou
  const altPhone = req.body?.channel === 'whatsapp_alt' && lead.alt_channel === 'whatsapp' ? normalizePhone(lead.alt_to) : '';
  if (!altPhone && !normalizePhone(lead.whatsapp || lead.phone)) return res.status(400).json({ error: 'Lead sem telefone.' });
  // a conversa sai pelo número que já fala com o lead; lead novo usa o escolhido (ou o padrão da equipe)
  const wanted = lead.wa_number_id || Number(req.body?.waNumberId) || robot.numbers[0]?.id;
  const number = robot.numbers.find((n) => n.id === wanted);
  if (!number) return res.status(400).json({ error: 'Nenhum número de WhatsApp ligado. Adicione um em Automação.' });
  if (!number.ready) {
    return res.status(503).json({
      error: robot.online ? `O número "${number.label}" está desconectado. Conecte em Automação.` : OFFLINE_MSG.split('.')[0] + '.',
    });
  }
  const messageId = await addMessage(lead.id, {
    direction: 'out',
    body: text,
    status: 'sending',
    meta: { source: 'conversa', by: req.user?.email, ...(altPhone ? { to: altPhone } : {}) },
    waNumberId: number.id,
  });
  await createTask('wa_send', { leadId: lead.id, messageId, text, waNumberId: number.id, by, ...(altPhone ? { to: altPhone } : {}) }, req.user);
  res.json({ queued: true, messageId, messages: await listMessages(lead.id) });
});

app.post('/api/leads/:id/ai-suggest', async (req, res) => {
  const lead = await db.get('SELECT id FROM leads WHERE id = ? AND workspace_id = ?', Number(req.params.id) || 0, ws());
  if (!lead) return res.status(404).json({ error: 'Lead não encontrado.' });
  const result = await runTask(res, 'ai_suggest', { leadId: lead.id }, req.user, { timeout: 55_000 });
  if (result) res.json(result);
});

app.get('/api/inbox', async (req, res) => res.json(await pendingReplies()));
app.get('/api/conversations', async (req, res) => {
  const [robot, conversations] = await Promise.all([robotState(), listConversations()]);
  const numbers = robot.numbers.map(({ id, label, me, phone, ready }) => ({ id, label, phone: me || phone || '', ready }));
  res.json({ ready: robot.anyReady, robotOnline: robot.online, conversations, numbers });
});

// "Pulso" da tela (a cada poucos segundos): o que mudou desde a última olhada.
// Substitui o aviso em tempo real, que não funciona na Vercel (cada requisição é isolada).
app.get('/api/pulse', async (req, res) => {
  const [robot, last, unread, team] = await Promise.all([
    robotState(),
    db.get(
      `SELECT MAX(id) AS id, MAX(CASE WHEN direction = 'in' THEN id END) AS "lastIn",
              MAX(COALESCE(sent_at, created_at)) AS at,
              SUM(CASE WHEN status IN ('sending','error') THEN 1 ELSE 0 END) AS pending
       FROM messages WHERE channel = 'whatsapp' AND lead_id IN (SELECT id FROM leads WHERE workspace_id = ?)`,
      ws()
    ),
    db.get(
      "SELECT COUNT(*) AS n FROM conversations WHERE channel = 'whatsapp' AND unread = 1 AND lead_id IN (SELECT id FROM leads WHERE workspace_id = ?)",
      ws()
    ),
    // quem é da equipe e quando foi visto (last_seen_at é gravado no máximo 1x/min em requireUser)
    db
      .all(
        `SELECT u.id, u.name, u.email, u.last_seen_at AS "lastSeenAt"
         FROM workspace_members m JOIN users u ON u.id = m.user_id
         WHERE m.workspace_id = ? AND u.password_hash IS NOT NULL ORDER BY u.id`,
        ws()
      )
      .catch(() => []),
  ]);
  const lastIn = last?.lastIn ? await db.get('SELECT m.lead_id AS "leadId", m.body, l.name FROM messages m JOIN leads l ON l.id = m.lead_id WHERE m.id = ?', last.lastIn) : null;
  // a "marca" muda quando chega/sai mensagem ou quando um envio muda de status
  const stamp = `${last?.id || 0}:${last?.at || ''}:${last?.pending || 0}`;
  res.json({
    stamp,
    lastInId: last?.lastIn || 0,
    lastIn,
    unread: unread.n,
    robotOnline: robot.online,
    robotName: robot.name,
    waReady: robot.anyReady,
    waStatus: robot.online ? (robot.anyReady ? 'connected' : robot.wa.status || 'off') : 'robot-offline',
    audit: robot.audit || { running: null, queued: 0 },
    team: team.map((u) => ({ id: u.id, name: u.name || u.email.split('@')[0], lastSeenAt: u.lastSeenAt })),
  });
});

// Fotos e áudios dos leads ficam no Mac por enquanto (fase 3 leva para a nuvem).
app.get('/api/media/:name', (req, res, next) => (isCloud ? res.status(404).end() : next()), (req, res) => {
  const name = String(req.params.name);
  if (!/^[A-Za-z0-9_-]+\.(jpg|png|webp|ogg|mp3|m4a)$/.test(name)) return res.status(400).end();
  res.sendFile(join(mediaDir, name), (error) => {
    if (error && !res.headersSent) res.status(404).end();
  });
});

// O WhatsApp agora roda sem janela (Baileys) e as respostas chegam sozinhas: rotas mantidas por compatibilidade.
app.post('/api/whatsapp/window', (req, res) => res.json({ ok: true }));
app.post('/api/inbox/scan', async (req, res) => res.json({ checked: 0, matched: 0, newMessages: [], pending: await pendingReplies() }));
app.post('/api/leads/:id/read', async (req, res) => {
  await markConversationRead(Number(req.params.id));
  res.json({ ok: true });
});
app.get('/api/leads/:id/audit', async (req, res) => {
  const lead = await db.get('SELECT id FROM leads WHERE id = ? AND workspace_id = ?', Number(req.params.id) || 0, ws());
  if (!lead) return res.status(404).json({ error: 'Lead não encontrado.' });
  res.json(await getAudit(lead.id));
});
async function auditSnapshot() {
  const [robot, pending, waiting] = await Promise.all([robotState(), leadsToAudit(), queuedCount('audit')]);
  const a = robot.audit || {};
  return { running: a.running || null, queued: (a.queued || 0) + waiting, done: a.done || 0, failed: a.failed || 0, pending: pending.length, robotOnline: robot.online };
}
app.post('/api/leads/:id/audit', async (req, res) => {
  const lead = await getLead(Number(req.params.id));
  if (!lead) return res.status(404).json({ error: 'Lead não encontrado.' });
  if (!canAudit(lead)) return res.status(400).json({ error: 'Esse lead não tem site próprio para diagnosticar.' });
  await createTask('audit', { leadIds: [lead.id] }, req.user);
  res.json({ added: 1, ...(await auditSnapshot()) });
});
app.get('/api/audit/status', async (req, res) => res.json(await auditSnapshot()));

// PDF de diagnóstico (modelo padrão): o robô gera e guarda no banco; o painel mostra, baixa e manda pro WhatsApp.
app.get('/api/leads/:id/proposal', async (req, res) => {
  const lead = await db.get('SELECT id FROM leads WHERE id = ? AND workspace_id = ?', Number(req.params.id) || 0, ws());
  if (!lead) return res.status(404).json({ error: 'Lead não encontrado.' });
  const task = req.query.task ? await getTask(req.query.task) : null;
  res.json({
    proposal: await getProposal(lead.id),
    task: task ? { status: task.status, error: task.error || null } : null,
  });
});
app.post('/api/leads/:id/proposal', async (req, res) => {
  const lead = await getLead(Number(req.params.id));
  if (!lead) return res.status(404).json({ error: 'Lead não encontrado.' });
  if (!canAudit(lead)) return res.status(400).json({ error: 'Esse lead não tem site próprio para analisar.' });
  const robot = await needRobot(res, { strict: true });
  if (!robot) return;
  if (!robot.proposal) return res.status(409).json({ error: 'O robô do Mac ainda não foi atualizado para gerar PDF. Reinicie o robô.' });
  const taskId = await createTask('proposal', { leadId: lead.id }, req.user);
  res.status(202).json({ taskId });
});
app.get('/api/leads/:id/proposal.pdf', async (req, res) => {
  const lead = await db.get('SELECT id FROM leads WHERE id = ? AND workspace_id = ?', Number(req.params.id) || 0, ws());
  if (!lead) return res.status(404).end();
  const prop = await getProposal(lead.id, { withPdf: true });
  if (!prop?.pdf) return res.status(404).end();
  const buf = Buffer.from(prop.pdf, 'base64');
  res.set('content-type', 'application/pdf');
  res.set('content-disposition', `${req.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(prop.file)}`);
  res.set('cache-control', 'private, no-store');
  res.send(buf);
});
// Enviar o PDF: só com clique de alguém no painel (aprovação)
app.post('/api/leads/:id/proposal/send', async (req, res) => {
  const lead = await getLead(Number(req.params.id));
  if (!lead) return res.status(404).json({ error: 'Lead não encontrado.' });
  const prop = await getProposal(lead.id);
  if (!prop) return res.status(400).json({ error: 'Gere o PDF antes de enviar.' });
  if (!normalizePhone(lead.phone || lead.whatsapp)) return res.status(400).json({ error: 'Lead sem telefone.' });
  const robot = await robotState();
  const wanted = lead.wa_number_id || Number(req.body?.waNumberId) || robot.numbers[0]?.id;
  const number = robot.numbers.find((n) => n.id === wanted);
  if (!number) return res.status(400).json({ error: 'Nenhum número de WhatsApp ligado. Adicione um em Automação.' });
  if (!number.ready) return res.status(503).json({ error: robot.online ? `O número "${number.label}" está desconectado. Conecte em Automação.` : OFFLINE_MSG.split('.')[0] + '.' });
  const caption = String(req.body?.caption || '').trim().slice(0, 900);
  const messageId = await addMessage(lead.id, {
    direction: 'out',
    body: `[documento] ${prop.file}${caption ? `\n${caption}` : ''}`,
    status: 'sending',
    meta: { source: 'pdf', by: req.user?.email, document: prop.file },
    waNumberId: number.id,
  });
  await createTask('proposal_send', { leadId: lead.id, messageId, caption, waNumberId: number.id, by: req.user?.name || req.user?.email }, req.user);
  res.json({ queued: true, messageId, messages: await listMessages(lead.id) });
});
app.post('/api/audit/bulk', async (req, res) => {
  const ids = await leadsToAudit({ force: Boolean(req.body?.force) });
  if (ids.length) await createTask('audit', { leadIds: ids }, req.user);
  res.json({ added: ids.length, ...(await auditSnapshot()) });
});
app.get('/api/ai/health', async (req, res) => {
  const robot = await robotState();
  res.json(robot.online ? { ok: true, provider: robot.name } : { ok: false, error: `O ${robot.name} está offline.`, installed: [] });
});
app.get('/api/knowledge', async (req, res) => res.json(await listKnowledge()));
app.put('/api/knowledge', async (req, res) => res.json(await saveKnowledge(req.body?.entries || [])));

app.use('/api', (req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

app.use((error, req, res, next) => {
  if (isUniqueViolation(error)) {
    return res.status(409).json({ error: 'Já existe um lead com esse telefone (ou mesmo nome e endereço).' });
  }
  console.error(error);
  res.status(500).json({ error: isCloud ? 'Erro interno.' : error.message || 'Erro interno.' });
});

export default app;
