// Lê respostas dos leads no WhatsApp Web.
// Só abre conversas que batem com um lead já contatado pelo CRM: chats pessoais nunca são abertos
// (abrir marca como lido no celular).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addActivity, dataDir, db } from './db.js';
import { ws } from './ws.js';
import { addMessage } from './ai.js';
import { leadHeat } from './heat.js';
import { emit } from './events.js';
import { transcribe, transcriberAvailable } from './transcribe.js';
import { cleanBusinessName } from '../public/opportunity.js';
import { isAutoReply } from './utils.js';

export const mediaDir = join(dataDir, 'media');
mkdirSync(mediaDir, { recursive: true });

const digits = (v) => String(v || '').replace(/\D/g, '');
const tail = (v) => digits(v).slice(-8);
const UNREAD_PREFIX = /^\s*\d+\s+(unread messages?|mensage(m|ns) não lidas?)\s*/i;

/** Leads com conversa aberta pelo CRM (já mandamos mensagem de verdade) e ainda em andamento. */
export async function trackedLeads() {
  return db.all(
    `SELECT DISTINCT l.id, l.name, l.phone FROM leads l
     JOIN messages m ON m.lead_id = l.id AND m.channel = 'whatsapp' AND m.direction = 'out' AND m.status <> 'simulated'
     WHERE l.status NOT IN ('ganho', 'perdido')`
  );
}

export function matchLead(title, leads) {
  const clean = String(title || '').replace(UNREAD_PREFIX, '').trim();
  const t = tail(clean);
  if (t.length === 8) {
    const byPhone = leads.find((l) => tail(l.whatsapp) === t || tail(l.phone) === t);
    if (byPhone) return byPhone;
  }
  const name = clean.toLowerCase();
  if (!name) return null;
  return leads.find((l) => cleanBusinessName(l.name).toLowerCase() === name) || null;
}

/** Linhas da lista de chats com mensagens não lidas: { title, testid }. */
async function unreadChats(page) {
  return page.evaluate(() => {
    const pane = document.querySelector('#pane-side');
    if (!pane) return [];
    return [...pane.querySelectorAll('[role="row"]')]
      .map((row) => {
        const el = row.querySelector('[data-testid="cell-frame-title"]');
        const title = el?.querySelector('[title]')?.getAttribute('title') || el?.textContent || '';
        const unread = [...row.querySelectorAll('[aria-label]')].some((e) =>
          /unread|não lida|não lidas/i.test(e.getAttribute('aria-label') || '')
        );
        return { title: title.trim(), unread, testid: row.getAttribute('data-testid') || '' };
      })
      .filter((r) => r.unread && r.title);
  });
}

async function openChatTitle(page) {
  return page.evaluate(() => {
    const header = document.querySelector('#main header');
    if (!header) return '';
    const el = header.querySelector('[title]') || header.querySelector('span[dir="auto"]');
    return (el?.getAttribute('title') || el?.textContent || '').trim();
  });
}

/** Lê as mensagens visíveis do chat aberto. */
export async function readOpenChat(page) {
  return page.evaluate(() => {
    const main = document.querySelector('#main');
    if (!main) return [];
    const box = main.getBoundingClientRect();
    return [...main.querySelectorAll('[role="row"]')]
      .map((row) => {
        const msg = row.querySelector('[data-id]');
        if (!msg) return null;
        const labels = [...row.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label') || '');
        const hasYou = labels.some((l) => /^\s*(you|você)\s*:/i.test(l));
        const hasStatus = labels.some((l) => /^\s*(delivered|read|sent|pending|entregue|lida|enviada|pendente)\s*$/i.test(l));
        const container = row.querySelector('[data-testid="msg-container"]');
        let right = false;
        if (container && box.width) {
          const b = container.getBoundingClientRect();
          right = (b.left + b.right) / 2 - box.left > box.width * 0.55;
        }
        const outgoing = hasYou || hasStatus || right;
        const textEl =
          row.querySelector('[data-pre-plain-text] [data-testid="selectable-text"]') ||
          row.querySelector('[data-testid="selectable-text"]');
        const text = textEl?.innerText?.trim() || '';
        let media = null;
        if (row.querySelector('[data-testid="image-thumb"], [data-testid="media-album"]')) media = 'image';
        else if (
          row.querySelector(
            '[data-icon*="audio"], [data-icon*="ptt"], [data-testid*="audio"], [data-testid*="ptt"], [aria-label*="voice" i], [aria-label*="voz" i], [aria-label*="áudio" i]'
          )
        )
          media = 'audio';
        else if (row.querySelector('[data-testid*="sticker"]')) media = 'sticker';
        else if (row.querySelector('[data-testid*="document"]')) media = 'document';
        else if (row.querySelector('[data-testid*="video"]')) media = 'video';
        if (!text && !media) return null;
        return { id: msg.getAttribute('data-id'), outgoing, text, media };
      })
      .filter(Boolean);
  });
}

/* ---------------- Mídia ---------------- */

const BLOB_TO_BASE64 = `async (blob) => {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { type: blob.type, base64: btoa(bin) };
}`;

/** Imagem já carregada na conversa: baixa o blob e devolve base64. */
async function captureImage(page, id) {
  return page.evaluate(
    async ({ id, toB64 }) => {
      const row = document.querySelector(`[data-id="${CSS.escape(id)}"]`);
      const imgs = [...(row?.querySelectorAll('img') || [])].filter((i) => /^(blob:|data:image)/.test(i.src));
      const img = imgs.sort((a, b) => b.naturalWidth - a.naturalWidth)[0];
      if (!img) return null;
      const blob = await (await fetch(img.src)).blob();
      return (0, eval)(toB64)(blob);
    },
    { id, toB64: BLOB_TO_BASE64 }
  );
}

/**
 * Áudio de voz: o WhatsApp só decifra quando toca. Damos play, pegamos o blob de áudio
 * que ele criou (registrado pelo script de observação) e pausamos.
 */
async function captureAudio(page, id) {
  const started = await page.evaluate((id) => {
    window.__onigiriAudioBlobs = [];
    const row = document.querySelector(`[data-id="${CSS.escape(id)}"]`);
    const play = row?.querySelector(
      'button[aria-label*="Play" i], button[aria-label*="Reproduzir" i], [data-icon="audio-play"], [data-icon*="play"]'
    );
    if (!play) return false;
    (play.closest('button') || play).click();
    return true;
  }, id);
  if (!started) return null;
  let data = null;
  for (let i = 0; i < 20 && !data; i += 1) {
    await page.waitForTimeout(300);
    data = await page.evaluate(async (toB64) => {
      const blob = (window.__onigiriAudioBlobs || []).find((b) => /audio|ogg|opus/.test(b.type));
      return blob ? (0, eval)(toB64)(blob) : null;
    }, BLOB_TO_BASE64);
  }
  await page.evaluate((id) => {
    const row = document.querySelector(`[data-id="${CSS.escape(id)}"]`);
    const pause = row?.querySelector(
      'button[aria-label*="Pause" i], button[aria-label*="Pausar" i], [data-icon="audio-pause"], [data-icon*="pause"]'
    );
    if (pause) (pause.closest('button') || pause).click();
    document.querySelectorAll('audio').forEach((a) => a.pause());
  }, id);
  return data;
}

function extFor(type, fallback) {
  if (/jpeg|jpg/.test(type)) return 'jpg';
  if (/png/.test(type)) return 'png';
  if (/webp/.test(type)) return 'webp';
  if (/ogg|opus/.test(type)) return 'ogg';
  if (/mpeg|mp3/.test(type)) return 'mp3';
  if (/mp4|m4a|aac/.test(type)) return 'm4a';
  return fallback;
}

function saveMedia(id, data, fallbackExt) {
  const name = `${String(id).replace(/[^A-Za-z0-9_-]/g, '')}.${extFor(data.type, fallbackExt)}`;
  writeFileSync(join(mediaDir, name), Buffer.from(data.base64, 'base64'));
  return name;
}

const MEDIA_LABEL = {
  image: '[imagem]',
  audio: '[áudio]',
  sticker: '[figurinha]',
  document: '[documento]',
  video: '[vídeo]',
};

/* ---------------- Ingestão ---------------- */

async function ingest(page, lead, messages) {
  let lastOut = -1;
  messages.forEach((m, i) => {
    if (m.outgoing) lastOut = i;
  });
  const incoming = messages.slice(lastOut + 1).filter((m) => !m.outgoing);
  const fresh = [];
  for (const m of incoming) {
    const exists = await db.get("SELECT 1 FROM messages WHERE channel = 'whatsapp' AND provider_id = ?", m.id);
    if (exists) continue;
    const meta = { source: 'whatsapp-web' };
    try {
      if (m.media === 'image') {
        const data = await captureImage(page, m.id);
        if (data) meta.media = { type: 'image', file: saveMedia(m.id, data, 'jpg') };
      } else if (m.media === 'audio') {
        const data = await captureAudio(page, m.id);
        if (data) meta.media = { type: 'audio', file: saveMedia(m.id, data, 'ogg') };
      }
    } catch {
      /* mídia é bônus: a mensagem entra mesmo sem ela */
    }
    const label = MEDIA_LABEL[m.media];
    const body = m.text ? (label ? `${label} ${m.text}` : m.text) : label || '[mensagem]';
    const id = await addMessage(lead.id, { direction: 'in', body, meta, providerId: m.id });
    fresh.push({ id, body });
    emit('message', { leadId: lead.id, name: cleanBusinessName(lead.name), body, direction: 'in' });
    if (meta.media?.type === 'audio' && transcriberAvailable()) transcribeLater(id, lead, meta);
  }
  if (fresh.length) {
    await addActivity(lead.id, 'whatsapp', `Lead respondeu:\n${fresh.map((m) => m.body).join('\n')}`, new Date().toISOString());
  }
  return fresh.map((m) => ({ leadId: lead.id, name: lead.name, body: m.body }));
}

export function transcribeLater(messageId, lead, meta) {
  transcribe(join(mediaDir, meta.media.file))
    .then(async (text) => {
      if (!text) return;
      await db.run(
        'UPDATE messages SET body = ?, meta = ? WHERE id = ?',
        `[áudio] ${text}`,
        JSON.stringify({ ...meta, transcript: text }),
        messageId
      );
      emit('message-updated', { leadId: lead.id, messageId });
    })
    .catch(() => {});
}

/**
 * Varre a conversa aberta e os chats não lidos e grava as respostas novas dos leads.
 * Retorna { checked, matched, newMessages }.
 */
export async function scanInbox(page, { log = () => {} } = {}) {
  const leads = await trackedLeads();
  if (!leads.length) return { checked: 0, matched: 0, newMessages: [] };
  const newMessages = [];
  let matched = 0;

  // 1) Conversa que já está aberta (resposta chega sem marcar "não lida").
  const openLead = matchLead(await openChatTitle(page), leads);
  if (openLead) {
    matched += 1;
    newMessages.push(...(await ingest(page, openLead, await readOpenChat(page))));
  }

  // 2) Chats não lidos de leads.
  const rows = await unreadChats(page);
  for (const row of rows) {
    const lead = matchLead(row.title, leads);
    if (!lead) continue; // chat pessoal: não abre
    matched += 1;
    await page.locator(`#pane-side [data-testid="${row.testid}"]`).first().click();
    await page.waitForSelector('#main [role="row"] [data-id]', { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(800);
    newMessages.push(...(await ingest(page, lead, await readOpenChat(page))));
  }

  // Fecha a conversa: assim a próxima resposta aparece como "não lida".
  if (matched) await page.keyboard.press('Escape').catch(() => {});
  for (const m of newMessages) log(`${m.name} respondeu no WhatsApp.`, 'success');
  return { checked: rows.length, matched, newMessages };
}

/* ---------------- Consultas para a tela ---------------- */

export async function listConversations() {
  const rows = await db.all(
    `SELECT c.lead_id AS "leadId", l.name, l.phone, l.category, l.website, l.rating, l.status, l.interest,
            l.wa_number_id AS "waNumberId", c.unread, c.last_message_at AS at,
            (SELECT body FROM messages m WHERE m.lead_id = c.lead_id ORDER BY m.id DESC LIMIT 1) AS "lastBody",
            (SELECT direction FROM messages m WHERE m.lead_id = c.lead_id ORDER BY m.id DESC LIMIT 1) AS "lastDirection",
            (SELECT status FROM messages m WHERE m.lead_id = c.lead_id ORDER BY m.id DESC LIMIT 1) AS "lastStatus"
     FROM conversations c JOIN leads l ON l.id = c.lead_id
     WHERE l.workspace_id = ? AND c.channel = 'whatsapp' AND c.last_message_at IS NOT NULL
     ORDER BY c.last_message_at DESC`,
    ws()
  );
  // de quem é a vez: lead falou por último (e não foi resposta automática da empresa) = sua vez
  // textos que cada lead mandou, para o aquecimento (quente/morno/frio)
  const inbound = new Map();
  if (rows.length) {
    const ins = await db.all(
      `SELECT lead_id AS "leadId", body FROM messages WHERE direction = 'in' AND lead_id IN (${rows.map(() => '?').join(',')}) ORDER BY id`,
      ...rows.map((c) => c.leadId)
    );
    for (const m of ins) {
      if (!inbound.has(m.leadId)) inbound.set(m.leadId, []);
      inbound.get(m.leadId).push(m.body);
    }
  }
  for (const c of rows) {
    c.turn = ['ganho', 'perdido'].includes(c.status) ? '' : c.lastDirection === 'in' && !isAutoReply(c.lastBody) ? 'us' : 'lead';
    c.heat = leadHeat({ status: c.status, inbound: inbound.get(c.leadId) || [], interest: c.interest });
  }
  return rows;
}

export async function pendingReplies() {
  return (await listConversations()).filter((c) => c.unread);
}

export async function markConversationRead(leadId) {
  await db.run(
    "UPDATE conversations SET unread = 0 WHERE lead_id = ? AND channel = 'whatsapp' AND lead_id IN (SELECT id FROM leads WHERE workspace_id = ?)",
    leadId,
    ws()
  );
}
