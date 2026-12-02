// Robô do Onigiri (roda no Mac, via launchd): executa o que o painel pede e cuida dos WhatsApps
// de todas as equipes (um "aparelho conectado" por número).
//   node --env-file=.env.robot src/robot.js
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { addActivity, db, getLead, getSettings, logStatus } from './db.js';
import { addMessage, suggestReply } from './ai.js';
import { auditByTeam, auditStatus, enqueueAudit } from './audit.js';
import { cnpjStatus, latestMonth, syncCnpj } from './cnpj.js';
import { automationTick, sendNext } from './automation.js';
import { getJob, startCollect } from './collect.js';
import { syncNow } from './sheets.js';
import { claimTask, finishTask, progressTask, recoverTasks, saveRobotState } from './tasks.js';
import { transcribe, transcriberAvailable } from './transcribe.js';
import { createWaSession, mediaDir, migrateLegacyAuth } from './wa.js';
import { emailAlongside, sendEmail } from './email.js';
import { withWs, wsOrNull } from './ws.js';

const nowIso = () => new Date().toISOString();
// Nome que aparece para todo mundo no painel (onde a automação roda).
const ROBOT_NAME = process.env.ROBOT_NAME || 'Mac do robô';
const TASK_MS = 2000;
const BEAT_MS = 15000;
const TICK_MS = 20000;
const SYNC_MS = 15000;

/* ---------------- Estado publicado no painel ---------------- */

// Estado da automação por equipe (logs, erros seguidos...). Cada equipe só vê o dela.
const runs = new Map();
function runFor(wsId) {
  if (!runs.has(wsId)) {
    runs.set(wsId, { sending: false, consecutiveErrors: 0, lastSendAt: '', lastError: '', lastEventAt: '', lastPreview: null, lastInboxAt: '', logs: [] });
  }
  return runs.get(wsId);
}

/** Log da equipe atual (contexto) ou só no terminal se não houver equipe. */
function log(message, level = 'info') {
  const wsId = wsOrNull();
  console.log(`[robô${wsId ? ` eq${wsId}` : ''}] ${message}`);
  if (!wsId) return;
  const run = runFor(wsId);
  run.logs.push({ at: nowIso(), message, level });
  if (run.logs.length > 60) run.logs.shift();
  publishSoon();
}

// Sessões de WhatsApp ligadas: numberId -> { session, workspaceId, label }
const sessions = new Map();

async function publish() {
  const numbers = {};
  for (const [id, n] of sessions) numbers[id] = n.session.state();
  const teams = {};
  for (const [wsId, run] of runs) teams[wsId] = { ...run, logs: run.logs.slice(-40) };
  await saveRobotState({
    numbers,
    teams,
    audit: auditStatus(),
    auditTeams: auditByTeam(),
    cnpj: { ...cnpjStatus(), error: cnpjError },
    metaAds: true, // sabe coletar anunciantes da Biblioteca de Anúncios
    proposal: true, // sabe gerar/enviar o PDF de diagnóstico
    name: ROBOT_NAME,
    pid: process.pid,
    startedAt,
  });
  await pingChangedTeams(numbers, teams).catch((e) => console.error('[robô] aviso:', e.message));
}

// Avisa (Supabase Realtime) só as equipes cujo estado mudou de verdade: status dos números,
// automação, diagnóstico. O QR que gira e o batimento de 15s não contam. Painel sem aviso = sem consulta.
const lastSig = new Map();
async function pingChangedTeams(numbers, teams) {
  const audit = auditByTeam() || {};
  const wsIds = new Set([...runs.keys(), ...[...sessions.values()].map((n) => n.workspaceId)]);
  const changed = [];
  for (const wsId of wsIds) {
    const nums = [...sessions].filter(([, n]) => n.workspaceId === wsId).map(([id]) => [id, numbers[id]?.status, numbers[id]?.me]);
    const { logs = [], ...run } = teams[wsId] || {};
    // log repetido ("Aguardando leitura do QR" a cada ~20s) não conta: só o texto da última linha
    const sig = JSON.stringify([nums, run, logs.at(-1)?.message || '', audit[wsId] || null]);
    if (lastSig.get(wsId) !== sig) changed.push(wsId);
    lastSig.set(wsId, sig);
  }
  if (changed.length) await db.run('SELECT onigiri_ping(?::int[], ?)', `{${changed.join(',')}}`, 'robot');
}
let publishTimer = null;
function publishSoon() {
  clearTimeout(publishTimer);
  publishTimer = setTimeout(() => publish().catch((e) => console.error('[robô] publicar:', e.message)), 300);
}
const startedAt = nowIso();

/* ---------------- WhatsApp: respostas dos leads ---------------- */

async function findLeadByPhone(phone, wsId) {
  const tail = String(phone).replace(/\D/g, '').slice(-8);
  if (tail.length < 8) return null;
  return db.get(
    `SELECT * FROM leads
     WHERE workspace_id = ?
       AND (right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 8) = ?
        OR right(regexp_replace(coalesce(whatsapp, ''), '[^0-9]', '', 'g'), 8) = ?)
     ORDER BY id DESC LIMIT 1`,
    wsId,
    tail,
    tail
  );
}

async function createInboundLead(msg, number) {
  const at = nowIso();
  const info = await db.run(
    `INSERT INTO leads (workspace_id, wa_number_id, place_key, name, phone, whatsapp, source, status, stage, value, tags, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'whatsapp_inbound', 'contatado', 'respondeu', 0, '["chegou pelo whatsapp"]', ?, ?, ?)
     ON CONFLICT (workspace_id, place_key) DO NOTHING`,
    number.workspaceId,
    number.id,
    `p:${msg.phone}`,
    msg.pushName || `+${msg.phone}`,
    msg.phone,
    msg.phone,
    `Mandou mensagem no WhatsApp (${number.label}).`,
    at,
    at
  );
  const lead = info.lastInsertRowid
    ? await db.get('SELECT * FROM leads WHERE id = ?', info.lastInsertRowid)
    : await findLeadByPhone(msg.phone, number.workspaceId);
  if (lead) await addActivity(lead.id, 'sistema', `Novo contato chegou pelo WhatsApp (${number.label}).`, at);
  return lead;
}

async function onWhatsAppMessage(number, msg) {
  if (await db.get("SELECT 1 FROM messages WHERE channel = 'whatsapp' AND provider_id = ?", msg.id)) return;
  let lead = await findLeadByPhone(msg.phone, number.workspaceId);
  if (!lead) {
    if (msg.fromMe) return; // mensagem que você mandou pelo celular para alguém que não é lead
    // "só leads": conversa de quem não é lead nem chega a ser gravada (WhatsApp pessoal)
    if ((await getSettings()).wa_so_leads === '1') return;
    lead = await createInboundLead(msg, number);
    if (!lead) return;
  }
  // a conversa fica presa ao primeiro número que falou com o lead
  if (!lead.wa_number_id) await db.run('UPDATE leads SET wa_number_id = ? WHERE id = ?', number.id, lead.id);
  const meta = { source: msg.fromMe ? 'celular' : 'whatsapp', ...(msg.media ? { media: msg.media } : {}) };
  const messageId = await addMessage(lead.id, {
    direction: msg.fromMe ? 'out' : 'in',
    body: msg.body,
    meta,
    providerId: msg.id,
    waNumberId: number.id,
  });
  const run = runFor(number.workspaceId);
  run.lastInboxAt = nowIso();
  if (!msg.fromMe) {
    run.lastEventAt = run.lastInboxAt;
    await db.run('UPDATE leads SET last_reply_at = ?, updated_at = ? WHERE id = ?', msg.at, nowIso(), lead.id);
    await addActivity(lead.id, 'whatsapp', `Lead respondeu:\n${msg.body}`, nowIso());
    log(`${lead.name} respondeu no WhatsApp (${number.label}).`, 'success');
    if (msg.media?.type === 'audio' && transcriberAvailable()) {
      transcribe(join(mediaDir, msg.media.file))
        .then(async (text) => {
          if (!text) return;
          await db.run(
            'UPDATE messages SET body = ?, meta = ? WHERE id = ?',
            `[áudio] ${text}`,
            JSON.stringify({ ...meta, transcript: text }),
            messageId
          );
        })
        .catch(() => {});
    }
  } else {
    await db.run('UPDATE leads SET last_contact_at = ?, last_outbound_at = ? WHERE id = ?', msg.at, msg.at, lead.id);
  }
  publishSoon();
}

/* ---------------- Números: liga/desliga conforme o painel ---------------- */

const lastStatus = new Map();

function startNumber(row) {
  const number = { id: row.id, workspaceId: row.workspace_id, label: row.label };
  const session = createWaSession(row.id, {
    onState: (s) => {
      withWs(number.workspaceId, () => {
        // o QR expira e reconecta a cada poucos minutos: avisa uma vez só até conectar
        const prev = lastStatus.get(number.id);
        if (s.status === 'connected' && prev !== 'connected') log(`WhatsApp "${number.label}" conectado (${s.me}).`, 'success');
        else if (s.status === 'qr' && prev !== 'qr') log(`Aguardando leitura do QR do WhatsApp "${number.label}".`, 'warn');
        lastStatus.set(number.id, s.status);
      });
      if (s.status === 'connected' && s.me && s.me !== row.phone) {
        db.run('UPDATE wa_numbers SET phone = ? WHERE id = ?', s.me, number.id).catch(() => {});
        row.phone = s.me;
      }
      publishSoon();
    },
    onMessage: (msg) =>
      withWs(number.workspaceId, () => onWhatsAppMessage(number, msg)).catch((e) => console.error('[robô] mensagem:', e.message)),
  });
  number.session = session;
  sessions.set(row.id, number);
  session.start().catch((e) => console.error(`[robô] número ${row.id}:`, e.message));
}

let syncing = false;
async function syncNumbers() {
  if (syncing) return;
  syncing = true;
  try {
    const rows = await db.all('SELECT id, workspace_id, label, phone, active FROM wa_numbers ORDER BY id');
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const row of rows) {
      const on = sessions.get(row.id);
      if (row.active && !on) startNumber(row);
      if (on) on.label = row.label;
    }
    for (const [id, number] of sessions) {
      const row = byId.get(id);
      if (row && row.active) continue;
      // removido no painel: sai do WhatsApp e apaga a sessão
      sessions.delete(id);
      lastStatus.delete(id);
      await number.session.remove().catch(() => {});
      withWs(number.workspaceId, () => log(`WhatsApp "${number.label}" removido.`));
    }
    publishSoon();
  } catch (error) {
    console.error('[robô] números:', error.message);
  } finally {
    syncing = false;
  }
}

/** Número da equipe atual: o pedido (se for dela) ou o padrão. */
async function teamNumber(wsId, wantedId = null) {
  const row = await db.get(
    `SELECT id FROM wa_numbers WHERE workspace_id = ? AND active = 1 ${wantedId ? 'AND id = ?' : ''}
     ORDER BY is_default DESC, id LIMIT 1`,
    wsId,
    ...(wantedId ? [Number(wantedId)] : [])
  );
  const number = row && sessions.get(row.id);
  if (!number) throw new Error('Número de WhatsApp não encontrado (adicione um em Automação).');
  return number;
}

/* ---------------- IA local (Ollama) ---------------- */

// Sobe o Ollama sozinho se ele não estiver rodando (o Mac tem pouca RAM: ele só fica de pé quando usado).
async function ensureOllama() {
  const url = ((await getSettings()).ollama_url || 'http://127.0.0.1:11434').replace(/\/$/, '');
  const up = () => fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok).catch(() => false);
  if (await up()) return;
  const bin = ['/opt/homebrew/bin/ollama', '/usr/local/bin/ollama'].find((p) => existsSync(p));
  if (!bin) throw new Error('Ollama não está instalado neste Mac.');
  log('Abrindo o Ollama para a IA...');
  spawn(bin, ['serve'], { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 20; i += 1) {
    await new Promise((r) => setTimeout(r, 500));
    if (await up()) return;
  }
  throw new Error('O Ollama não abriu a tempo. Tente de novo.');
}

/* ---------------- Tarefas do painel ---------------- */
// Cada tarefa roda dentro da equipe que a criou (task.workspace_id).

const handlers = {
  async collect(payload, task) {
    const { jobId } = await startCollect(payload);
    for (;;) {
      await new Promise((r) => setTimeout(r, 1200));
      const job = getJob(jobId);
      await progressTask(task.id, job);
      if (!job || job.status !== 'running') return job;
    }
  },

  async audit(payload, task) {
    // só leads da equipe da tarefa
    const ids = (payload.leadIds || []).map(Number).filter(Boolean);
    const own = ids.length
      ? (await db.all(`SELECT id FROM leads WHERE workspace_id = ? AND id IN (${ids.map(() => '?').join(',')})`, task.workspace_id, ...ids)).map((r) => r.id)
      : [];
    const result = enqueueAudit(own);
    publishSoon();
    return result;
  },

  // PDF de diagnóstico (modelo padrão): gera e guarda no banco
  async proposal(payload) {
    const { buildProposal } = await import('./proposal.js');
    const result = await buildProposal(Number(payload.leadId));
    log(`PDF de diagnóstico pronto: ${result.file}.`, 'success');
    return result;
  },

  // envia o PDF guardado pelo WhatsApp (só depois de alguém aprovar no painel)
  async proposal_send(payload, task) {
    const lead = await getLead(Number(payload.leadId));
    if (!lead) throw new Error('Lead não encontrado.');
    const { getProposal } = await import('./proposal.js');
    const by = payload.by ? ` por ${payload.by}` : '';
    let prop;
    try {
      prop = await getProposal(lead.id, { withPdf: true });
      if (!prop?.pdf) throw new Error('Gere o PDF antes de enviar.');
    } catch (error) {
      await db.run("UPDATE messages SET status = 'error', error = ? WHERE id = ?", String(error.message).slice(0, 300), payload.messageId);
      log(`Falha ao enviar PDF para ${lead.name}: ${error.message}`, 'error');
      throw error;
    }
    const buffer = Buffer.from(prop.pdf, 'base64');

    let sent = null;
    let number = null;
    let waError = null;
    try {
      number = await teamNumber(task.workspace_id, lead.wa_number_id || payload.waNumberId);
      sent = await number.session.sendDocument(lead.whatsapp || lead.phone, { buffer, fileName: prop.file, caption: payload.caption || '' });
    } catch (error) {
      waError = error;
    }
    const { to, mail, mailError } = await emailAlongside(lead, {
      text: payload.caption || `Segue o diagnóstico da ${lead.name} em PDF.`,
      attachment: { filename: prop.file, content: buffer, contentType: 'application/pdf' },
      waSent: Boolean(sent),
    });

    const at = nowIso();
    if (!sent && !mail) {
      const msg = mailError ? `${waError?.message || 'WhatsApp falhou.'} E-mail também falhou: ${mailError.message}` : waError?.message || 'Falha ao enviar.';
      await db.run("UPDATE messages SET status = 'error', error = ? WHERE id = ?", String(msg).slice(0, 300), payload.messageId);
      log(`Falha ao enviar PDF para ${lead.name}: ${msg}`, 'error');
      throw waError || mailError;
    }
    await db.run(
      "UPDATE messages SET status = 'sent', sent_at = ?, provider_id = ?, wa_number_id = COALESCE(?, wa_number_id), error = NULL WHERE id = ?",
      at,
      sent?.id || mail?.id || null,
      sent ? number.id : null,
      payload.messageId
    );
    if (sent) {
      await addActivity(lead.id, 'whatsapp', `PDF de diagnóstico enviado${by} (${number.label}): ${prop.file}`, at);
      if (!lead.wa_number_id) await db.run('UPDATE leads SET wa_number_id = ? WHERE id = ?', number.id, lead.id);
    }
    if (mail) await addActivity(lead.id, 'email', `${sent ? '' : 'Sem WhatsApp: '}PDF de diagnóstico enviado por e-mail para ${to}${by}: ${prop.file}`, at);
    else if (mailError) await addActivity(lead.id, 'sistema', `E-mail com o PDF para ${to} não saiu: ${mailError.message}`, at);
    if (lead.status === 'novo') {
      await db.run("UPDATE leads SET status = 'contatado', last_contact_at = ?, updated_at = ? WHERE id = ?", at, at, lead.id);
      await logStatus(lead.id, 'novo', 'contatado', task.created_by || null, at);
    } else {
      await db.run('UPDATE leads SET last_contact_at = ? WHERE id = ?', at, lead.id);
    }
    const via = [sent && 'WhatsApp', mail && `e-mail (${to})`].filter(Boolean).join(' + ');
    log(`PDF enviado para ${lead.name} por ${via}.`, 'success');
    if (waError) log(`${lead.name}: WhatsApp falhou (${waError.message}), PDF foi só por e-mail.`, 'error');
    return { sent: true, via };
  },

  async ai_suggest(payload) {
    const lead = await getLead(Number(payload.leadId));
    if (!lead) throw new Error('Lead não encontrado.');
    await ensureOllama();
    const suggestion = await suggestReply(lead);
    // guarda a leitura de interesse da IA (alimenta o ícone quente/morno/frio)
    if (suggestion?.interest) await db.run('UPDATE leads SET interest = ? WHERE id = ?', suggestion.interest, lead.id).catch(() => {});
    return suggestion;
  },

  async wa_send(payload, task) {
    const lead = await getLead(Number(payload.leadId));
    if (!lead) throw new Error('Lead não encontrado.');
    const by = payload.by ? ` por ${payload.by}` : '';

    // 1) WhatsApp
    let sent = null;
    let number = null;
    let waError = null;
    try {
      number = await teamNumber(task.workspace_id, lead.wa_number_id || payload.waNumberId);
      sent = await number.session.sendText(payload.to || lead.whatsapp || lead.phone, payload.text);
    } catch (error) {
      waError = error;
    }
    // mandou pro outro número que o lead passou: ele vira o WhatsApp do lead (respostas casam com ele)
    if (sent && payload.to) await db.run('UPDATE leads SET whatsapp = ? WHERE id = ?', payload.to, lead.id);

    // 2) E-mail junto (o chat não muda). Não duplica quando o envio foi para o outro número.
    const { to, mail, mailError } = payload.to
      ? { to: null, mail: null, mailError: null }
      : await emailAlongside(lead, { text: payload.text, waSent: Boolean(sent) });

    const at = nowIso();
    if (!sent && !mail) {
      const msg = mailError ? `${waError?.message || 'WhatsApp falhou.'} E-mail também falhou: ${mailError.message}` : waError?.message || 'Falha ao enviar.';
      await db.run("UPDATE messages SET status = 'error', error = ? WHERE id = ?", String(msg).slice(0, 300), payload.messageId);
      log(`Falha ao enviar para ${lead.name}: ${msg}`, 'error');
      throw waError || mailError;
    }

    await db.run(
      "UPDATE messages SET status = 'sent', sent_at = ?, provider_id = ?, wa_number_id = COALESCE(?, wa_number_id), error = NULL WHERE id = ?",
      at,
      sent?.id || mail?.id || null,
      sent ? number.id : null,
      payload.messageId
    );
    if (sent) {
      await addActivity(lead.id, 'whatsapp', `Mensagem enviada${by} (${number.label}):\n${payload.text}`, at);
      if (!lead.wa_number_id) await db.run('UPDATE leads SET wa_number_id = ? WHERE id = ?', number.id, lead.id);
    }
    if (mail) {
      const why = sent ? '' : 'Sem WhatsApp: ';
      await addActivity(lead.id, 'email', `${why}mensagem enviada por e-mail para ${to}${by}:\n${payload.text}`, at);
    } else if (mailError) {
      await addActivity(lead.id, 'sistema', `E-mail para ${to} não saiu: ${mailError.message}`, at);
    }
    if (lead.status === 'novo') {
      await db.run("UPDATE leads SET status = 'contatado', last_contact_at = ?, updated_at = ? WHERE id = ?", at, at, lead.id);
      await logStatus(lead.id, 'novo', 'contatado', task.created_by || null, at);
    } else {
      await db.run('UPDATE leads SET last_contact_at = ? WHERE id = ?', at, lead.id);
    }
    const via = [sent && 'WhatsApp', mail && `e-mail (${to})`].filter(Boolean).join(' + ');
    log(`Mensagem enviada para ${lead.name} por ${via}.`, 'success');
    if (waError) log(`${lead.name}: WhatsApp falhou (${waError.message}), foi só por e-mail.`, 'error');
    return { sent: true, via };
  },

  // alternador do chat: mensagem só por e-mail
  async email_send(payload, task) {
    const lead = await getLead(Number(payload.leadId));
    if (!lead) throw new Error('Lead não encontrado.');
    try {
      const mail = await sendEmail({ to: payload.to, subject: lead.name, text: payload.text });
      const at = nowIso();
      await db.run("UPDATE messages SET status = 'sent', sent_at = ?, provider_id = ?, error = NULL WHERE id = ?", at, mail.id, payload.messageId);
      await addActivity(lead.id, 'email', `E-mail enviado para ${payload.to}${payload.by ? ` por ${payload.by}` : ''}:\n${payload.text}`, at);
      if (lead.status === 'novo') {
        await db.run("UPDATE leads SET status = 'contatado', last_contact_at = ?, updated_at = ? WHERE id = ?", at, at, lead.id);
        await logStatus(lead.id, 'novo', 'contatado', task.created_by || null, at);
      } else {
        await db.run('UPDATE leads SET last_contact_at = ? WHERE id = ?', at, lead.id);
      }
      log(`E-mail enviado para ${lead.name} (${payload.to}).`, 'success');
      return { sent: true, via: 'email' };
    } catch (error) {
      await db.run("UPDATE messages SET status = 'error', error = ? WHERE id = ?", String(error.message).slice(0, 300), payload.messageId);
      log(`Falha no e-mail para ${lead.name}: ${error.message}`, 'error');
      throw error;
    }
  },

  async wa_test(payload, task) {
    const number = await teamNumber(task.workspace_id, payload.waNumberId);
    const text = String(payload.message || '').trim() || 'Teste do Onigiri. Pode ignorar esta mensagem.';
    const sent = await number.session.sendText(payload.phone, text);
    log(`Mensagem de teste enviada para ${payload.phone} (${number.label}).`, 'success');
    return { confirmed: true, phone: payload.phone, id: sent.id };
  },

  async auto_run_once(payload, task) {
    const number = await teamNumber(task.workspace_id);
    return sendNext(automationCtx(task.workspace_id, number, 'manual'));
  },

  async wa_reset(payload, task) {
    const number = await teamNumber(task.workspace_id, payload.waNumberId);
    log(`Gerando um novo QR do WhatsApp "${number.label}"...`);
    lastStatus.delete(number.id);
    await number.session.reset();
    return { ok: true };
  },

  async sheets_sync() {
    return syncNow();
  },

  // atualizar a base de empresas novas: roda em segundo plano (leva bastante), não trava a fila
  async cnpj_sync() {
    if (cnpjStatus().syncing) return { started: false, message: 'Já está atualizando.' };
    startCnpjSync();
    return { started: true };
  },
};

/* ---------------- Base de empresas novas (CNPJ) ---------------- */

let cnpjError = '';
function startCnpjSync(month) {
  cnpjError = '';
  console.log('[robô] atualizando a base de empresas novas (CNPJ)...');
  syncCnpj({ month, onProgress: () => publishSoon() })
    .then((r) => console.log(`[robô] base de CNPJ ${r.month}: ${r.count} empresas novas (${r.sizeMb} MB).`))
    .catch((e) => {
      cnpjError = e.message;
      console.error('[robô] base de CNPJ:', e.message);
    })
    .finally(() => publishSoon());
}

/** A Receita publica um mês novo por mês: confere a cada 6 h e baixa sozinho quando sair. */
async function cnpjAutoUpdate() {
  const { base, syncing } = cnpjStatus();
  if (syncing || !base) return; // a primeira vez é pelo botão (é um download grande)
  const month = await latestMonth();
  if (month > base.month) startCnpjSync(month);
}

let busy = false;
async function pollTasks() {
  if (busy) return;
  busy = true;
  try {
    for (let task = await claimTask(); task; task = await claimTask()) {
      const handler = handlers[task.kind];
      try {
        if (!handler) throw new Error(`Tarefa desconhecida: ${task.kind}`);
        const result = await withWs(task.workspace_id, () => handler(task.payload, task));
        await finishTask(task.id, { result: result ?? { ok: true } });
      } catch (error) {
        await finishTask(task.id, { error: error.message });
      }
    }
  } catch (error) {
    console.error('[robô] fila:', error.message);
  } finally {
    busy = false;
  }
}

/* ---------------- Automação (primeiro contato), por equipe ---------------- */

function automationCtx(wsId, number, source) {
  return {
    source,
    run: runFor(wsId),
    log,
    waNumberId: number.id,
    sendText: (phone, text) => number.session.sendText(phone, text),
  };
}

async function automationCycle() {
  const teams = await db.all(
    "SELECT DISTINCT workspace_id AS id FROM settings WHERE key = 'auto_enabled' AND value = '1' AND workspace_id > 0"
  );
  for (const { id } of teams) {
    await withWs(id, async () => {
      const number = await teamNumber(id).catch(() => null);
      if (!number?.session.ready()) return;
      await automationTick(automationCtx(id, number, 'automático'));
    }).catch((e) => withWs(id, () => log(`Erro no ciclo: ${e.message}`, 'error')));
  }
}

/* ---------------- Início ---------------- */

async function main() {
  if (migrateLegacyAuth()) console.log('[robô] sessão antiga do WhatsApp movida para o número #1.');
  await recoverTasks();
  await syncNumbers();
  await publish();
  setInterval(() => pollTasks(), TASK_MS);
  setInterval(() => publish().catch((e) => console.error('[robô] batimento:', e.message)), BEAT_MS);
  setInterval(() => syncNumbers(), SYNC_MS);
  setInterval(() => automationCycle().catch((e) => console.error('[robô] automação:', e.message)), TICK_MS);
  setInterval(() => cnpjAutoUpdate().catch((e) => console.error('[robô] CNPJ:', e.message)), 6 * 3600e3);
  console.log(`[robô] no ar (pid ${process.pid}).`);
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, async () => {
    const force = setTimeout(() => process.exit(0), 4000);
    await Promise.all([...sessions.values()].map((n) => n.session.stop().catch(() => {})));
    await db.end().catch(() => {});
    clearTimeout(force);
    process.exit(0);
  });
}
process.on('unhandledRejection', (e) => console.error('[robô] erro solto:', e?.message || e));

main().catch((error) => {
  console.error('[robô] não iniciou:', error);
  process.exit(1);
});
