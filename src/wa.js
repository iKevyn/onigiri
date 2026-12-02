// WhatsApps do Onigiri (um por número de cada equipe) como "aparelho conectado" via Baileys. Só roda no robô do Mac.
// Não marca nada como lido e não fica "online": o celular continua recebendo as notificações normalmente.
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  getContentType,
  isJidGroup,
  jidNormalizedUser,
  normalizeMessageContent,
  useMultiFileAuthState,
} from 'baileys';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pino from 'pino';
import QRCode from 'qrcode';
import { dataDir } from './db.js';

export const AUTH_ROOT = join(dataDir, 'wa-auth');
export const mediaDir = join(dataDir, 'media');
mkdirSync(mediaDir, { recursive: true });

const log = pino({ level: process.env.WA_LOG || 'silent' });
const phoneOf = (jid) => String(jid || '').split('@')[0].split(':')[0];

/**
 * Antes de existirem vários números a sessão ficava direto em data/wa-auth.
 * Move para data/wa-auth/1 (número #1 = o padrão da equipe 1) sem precisar escanear o QR de novo.
 */
export function migrateLegacyAuth() {
  const legacy = join(AUTH_ROOT, 'creds.json');
  if (!existsSync(legacy)) return false;
  const tmp = `${AUTH_ROOT}-legacy-${Date.now()}`;
  renameSync(AUTH_ROOT, tmp);
  mkdirSync(AUTH_ROOT, { recursive: true, mode: 0o700 });
  renameSync(tmp, join(AUTH_ROOT, '1'));
  return true;
}

/**
 * Uma sessão de WhatsApp (um número) como "aparelho conectado".
 * handlers: onState(state), onMessage(parsed)
 */
export function createWaSession(numberId, handlers = {}) {
  const AUTH_DIR = join(AUTH_ROOT, String(Number(numberId)));
  const state = { status: 'off', qr: '', me: '', error: '', since: '' };
  let sock = null;
  let stopping = false;
  let retryTimer = null;
  const h = { onState: () => {}, onMessage: async () => {}, ...handlers };

  const setState = (patch) => {
    Object.assign(state, patch, { since: new Date().toISOString() });
    h.onState({ ...state });
  };
  const ready = () => state.status === 'connected';

  async function start() {
    stopping = false;
    clearTimeout(retryTimer);
    mkdirSync(AUTH_DIR, { recursive: true, mode: 0o700 });
    const { state: auth, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
    if (stopping) return;
    setState({ status: 'connecting', error: '' });
    const s = makeWASocket({
      version,
      auth,
      logger: log,
      browser: Browsers.macOS('Onigiri'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
    });
    sock = s;
    s.ev.on('creds.update', saveCreds);

    s.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
      if (sock !== s) return; // socket antigo
      if (qr) setState({ status: 'qr', qr: await QRCode.toDataURL(qr, { margin: 1, width: 320 }) });
      if (connection === 'open') setState({ status: 'connected', qr: '', me: phoneOf(s.user?.id), error: '' });
      if (connection === 'close') {
        const code = lastDisconnect?.error?.output?.statusCode;
        if (stopping) return setState({ status: 'off', qr: '' });
        if (code === DisconnectReason.loggedOut) {
          // desconectado pelo celular: apaga a sessão e já gera QR novo
          rmSync(AUTH_DIR, { recursive: true, force: true });
          setState({ status: 'off', qr: '', me: '', error: 'O WhatsApp foi desconectado no celular. Gere um novo QR.' });
          retryTimer = setTimeout(() => start().catch(() => {}), 2000);
          return;
        }
        setState({ status: 'connecting', error: code ? `Reconectando (${code})...` : 'Reconectando...' });
        retryTimer = setTimeout(
          () => start().catch((e) => setState({ status: 'off', error: e.message })),
          code === DisconnectReason.restartRequired ? 0 : 4000
        );
      }
    });

    s.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return; // ignora histórico antigo
      for (const m of messages) {
        try {
          const parsed = await parseMessage(m, s);
          if (parsed) await h.onMessage(parsed);
        } catch (error) {
          console.error(`[wa #${numberId}] mensagem ignorada:`, error.message);
        }
      }
    });
  }

  async function stop() {
    stopping = true;
    clearTimeout(retryTimer);
    try {
      sock?.end?.(undefined);
    } catch {
      /* já fechado */
    }
    sock = null;
    setState({ status: 'off', qr: '' });
  }

  /** Desconecta e apaga a sessão (QR novo). */
  async function reset() {
    stopping = true;
    clearTimeout(retryTimer);
    try {
      await sock?.logout?.();
    } catch {
      /* sessão já inválida */
    }
    sock = null;
    rmSync(AUTH_DIR, { recursive: true, force: true });
    setState({ status: 'off', qr: '', me: '', error: '' });
    await start();
  }

  /** Sai do WhatsApp e apaga a sessão de vez (número removido da equipe). */
  async function remove() {
    stopping = true;
    clearTimeout(retryTimer);
    try {
      await sock?.logout?.();
    } catch {
      /* sessão já inválida */
    }
    sock = null;
    rmSync(AUTH_DIR, { recursive: true, force: true });
  }

  /**
   * Descobre o JID do número. Antes, qualquer falha da consulta (timeout, conexão oscilando)
   * virava "não tem WhatsApp". Agora: tenta de novo, testa com e sem o 9 (celular BR)
   * e só diz "não tem WhatsApp" quando o WhatsApp responde que não existe.
   */
  async function resolveJid(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (digits.length < 10) throw new Error('Telefone inválido.');
    const candidates = [digits];
    if (digits.startsWith('55')) {
      const ddd = digits.slice(2, 4);
      const local = digits.slice(4);
      if (local.length === 9 && local[0] === '9') candidates.push(`55${ddd}${local.slice(1)}`); // sem o 9
      if (local.length === 8 && /[6-9]/.test(local[0])) candidates.push(`55${ddd}9${local}`); // celular antigo sem o 9
    }
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const result = await sock.onWhatsApp(...candidates);
        if (Array.isArray(result)) {
          const hit = result.find((r) => r?.exists);
          if (hit?.jid) return hit.jid;
          lastError = null;
          break; // resposta válida: não existe
        }
        lastError = new Error('consulta sem resposta');
      } catch (error) {
        lastError = error;
      }
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
    if (lastError) {
      throw new Error(`Não consegui confirmar se ${digits} tem WhatsApp (${lastError.message}). Tente de novo.`);
    }
    const fixo = digits.startsWith('55') && digits.length === 12 && /[2-5]/.test(digits[4]);
    const err = new Error(`O número ${digits} não tem WhatsApp${fixo ? ' (é fixo e não tem WhatsApp Business)' : ''}.`);
    err.code = 'NO_WHATSAPP';
    throw err;
  }

  /** Mostra "digitando..." por um tempo proporcional ao texto (envio instantâneo é sinal de robô). */
  async function typeLikeHuman(jid, length) {
    try {
      await sock.presenceSubscribe(jid);
      await sock.sendPresenceUpdate('available');
      await new Promise((r) => setTimeout(r, 800 + Math.random() * 1500));
      await sock.sendPresenceUpdate('composing', jid);
      const ms = Math.min(12000, 2500 + length * (35 + Math.random() * 25));
      await new Promise((r) => setTimeout(r, ms));
      await sock.sendPresenceUpdate('paused', jid);
    } catch {
      // presença é cosmética: nunca impede o envio
    }
  }

  /** Envia texto. Confere antes se o número tem WhatsApp. Retorna o id da mensagem. */
  async function sendText(phone, text) {
    if (!sock || !ready()) throw new Error('WhatsApp desconectado. Conecte em Automação.');
    const jid = await resolveJid(phone);
    await typeLikeHuman(jid, String(text).length);
    const sent = await sock.sendMessage(jid, { text: String(text) });
    return { id: sent?.key?.id || null, jid };
  }

  /** Envia um arquivo (PDF) com legenda opcional. Retorna o id da mensagem. */
  async function sendDocument(phone, { buffer, fileName, mimetype = 'application/pdf', caption = '' }) {
    if (!sock || !ready()) throw new Error('WhatsApp desconectado. Conecte em Automação.');
    const jid = await resolveJid(phone);
    const sent = await sock.sendMessage(jid, { document: buffer, fileName, mimetype, ...(caption ? { caption } : {}) });
    return { id: sent?.key?.id || null, jid };
  }

  return { id: Number(numberId), start, stop, reset, remove, sendText, sendDocument, ready, state: () => ({ ...state }) };
}

const MEDIA_LABEL = {
  imageMessage: '[imagem]',
  audioMessage: '[áudio]',
  videoMessage: '[vídeo]',
  documentMessage: '[documento]',
  stickerMessage: '[figurinha]',
  locationMessage: '[localização]',
  contactMessage: '[contato]',
};
const SKIP = new Set(['protocolMessage', 'senderKeyDistributionMessage', 'reactionMessage', 'pollUpdateMessage']);

async function parseMessage(m, sock) {
  const key = m.key || {};
  const remote = key.remoteJid || '';
  if (!remote || isJidGroup(remote) || remote === 'status@broadcast' || remote.endsWith('@newsletter')) return null;
  const content = normalizeMessageContent(m.message);
  if (!content) return null;
  const type = getContentType(content);
  if (!type || SKIP.has(type)) return null;
  const c = content[type] || {};
  // Prefere o número real ao "LID" (identificador anônimo que o WhatsApp às vezes usa).
  const alt = key.remoteJidAlt && key.remoteJidAlt.endsWith('@s.whatsapp.net') ? key.remoteJidAlt : '';
  const jid = jidNormalizedUser(alt || remote);
  if (!jid.endsWith('@s.whatsapp.net')) return null; // sem telefone conhecido: não dá para casar com lead
  const text = content.conversation || c.text || c.caption || '';
  const label = MEDIA_LABEL[type] || '';
  const body = text ? (label ? `${label} ${text}` : text) : label || '[mensagem]';

  let media = null;
  if (type === 'imageMessage' || type === 'audioMessage') {
    try {
      const buf = await downloadMediaMessage(m, 'buffer', {}, { logger: log, reuploadRequest: sock.updateMediaMessage });
      const ext = type === 'imageMessage' ? 'jpg' : 'ogg';
      const file = `${String(key.id).replace(/[^A-Za-z0-9_-]/g, '')}.${ext}`;
      writeFileSync(join(mediaDir, file), buf, { mode: 0o600 });
      media = { type: type === 'imageMessage' ? 'image' : 'audio', file };
    } catch {
      /* mídia é bônus */
    }
  }
  return {
    id: key.id,
    fromMe: Boolean(key.fromMe),
    phone: phoneOf(jid),
    pushName: m.pushName || '',
    body,
    media,
    at: new Date(Number(m.messageTimestamp || Date.now() / 1000) * 1000).toISOString(),
  };
}
