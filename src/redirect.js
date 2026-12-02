// Reconhece quando o lead pede para continuar a conversa em outro canal
// ("manda um e-mail para x@y.com", "fala com a Ana no 11 9xxxx-xxxx") e guarda no lead.
// O chat usa isso para trocar o canal de envio (alternador).
import { addActivity, db } from './db.js';
import { normalizeEmail, normalizePhone } from './utils.js';

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE = /(?:\+?55[\s.-]?)?\(?\b[1-9]\d\)?[\s.-]?9?\s?\d{4}[\s.-]?\d{4}\b/g;
const INTENT_RE = /whats|zap|contato|contatar|falar|fale|chama|chamar|ligar|ligue|liga|n[uú]mero|telefone|celular|atendimento|comercial|marketing|respons[aá]vel|setor|equipe|time|direto|e-?mail/i;

const tail = (v) => String(v || '').replace(/\D/g, '').slice(-8);

/** { channel: 'email' | 'whatsapp', to } ou null */
export function detectRedirect(text, lead = {}) {
  const body = String(text || '');
  const emails = [...new Set((body.match(EMAIL_RE) || []).map(normalizeEmail).filter(Boolean))];
  if (emails.length) return { channel: 'email', to: emails[0] };
  if (!INTENT_RE.test(body)) return null;
  const own = new Set([tail(lead.phone), tail(lead.whatsapp)].filter(Boolean));
  for (const raw of body.match(PHONE_RE) || []) {
    const phone = normalizePhone(raw);
    const local = phone.slice(4);
    // só celular (8 ou 9 dígitos começando com 6-9) e diferente do número atual do lead
    if (!/^55\d{2}9?[6-9]\d{7}$/.test(phone) || !local) continue;
    if (own.has(tail(phone))) continue;
    return { channel: 'whatsapp', to: phone };
  }
  return null;
}

/** Roda em toda mensagem que chega. Nunca lança erro. */
export async function applyRedirect(leadId, text) {
  try {
    const lead = await db.get('SELECT id, phone, whatsapp, email, alt_channel, alt_to FROM leads WHERE id = ?', leadId);
    if (!lead) return null;
    const found = detectRedirect(text, lead);
    if (!found || (found.channel === lead.alt_channel && found.to === lead.alt_to)) return null;
    const at = new Date().toISOString();
    await db.run('UPDATE leads SET alt_channel = ?, alt_to = ?, alt_at = ? WHERE id = ?', found.channel, found.to, at, leadId);
    if (found.channel === 'email' && !lead.email) await db.run('UPDATE leads SET email = ? WHERE id = ?', found.to, leadId);
    const label = found.channel === 'email' ? `e-mail ${found.to}` : `outro WhatsApp ${found.to}`;
    await addActivity(leadId, 'sistema', `Lead pediu para continuar por ${label}.`, at);
    return found;
  } catch {
    return null;
  }
}
