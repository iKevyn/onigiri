export function normalizePhone(raw) {
  if (!raw) return '';
  let digits = String(raw).replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) return digits;
  if (digits.length === 10 || digits.length === 11) return `55${digits}`;
  return digits;
}

export function prettyPhone(raw) {
  if (!raw) return '';
  let d = String(raw).replace(/\D/g, '');
  if (d.startsWith('55') && d.length > 11) d = d.slice(2);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return raw;
}

export function slug(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export function onlyDigits(value) {
  return String(value || '').replace(/\D/g, '');
}

export function normalizeDomain(value) {
  if (!value) return '';
  let raw = String(value).trim().toLowerCase();
  if (!raw) return '';
  if (!/^https?:\/\//.test(raw)) raw = `https://${raw}`;
  try {
    const url = new URL(raw);
    return url.hostname.replace(/^www\./, '').replace(/\.$/, '');
  } catch {
    return '';
  }
}

export function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return '';
  return email;
}

export function normalizeCnpj(value) {
  const digits = onlyDigits(value);
  return digits.length === 14 ? digits : '';
}

export function parseJson(value, fallback = {}) {
  if (value == null || value === '') return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, Number(value)));
}

export function addHours(date, hours) {
  return new Date(new Date(date).getTime() + Number(hours) * 60 * 60 * 1000);
}

export function addDays(date, days) {
  return new Date(new Date(date).getTime() + Number(days) * 24 * 60 * 60 * 1000);
}

export function localDateOnly(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function truncate(value, max = 500) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function csvCell(value) {
  const str = value == null ? '' : String(value);
  return `"${str.replace(/"/g, '""')}"`;
}

export function parseNumber(value, fallback = 0) {
  if (value == null || value === '') return fallback;
  const n = Number(String(value).replace(',', '.'));
  return Number.isFinite(n) ? n : fallback;
}

export function todayISO() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function cleanText(value) {
  return String(value || '')
    .replace(/^(Telefone|Endereço|Endereco|Website|Site):\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Resposta automática do WhatsApp Business não é o lead respondendo de verdade.
const AUTO_REPLY = /agrade[cç]e(mos)? (o )?seu contato|mensagem autom[aá]tica|resposta autom[aá]tica|hor[aá]rio de atendimento|em breve (retornaremos|responderemos|entraremos)|retornaremos (o mais breve|em breve)|no momento (n[aã]o|estamos)|fora do (nosso )?hor[aá]rio|seja bem[- ]vindo|obrigad[oa] por (entrar em )?contato|como podemos (te )?ajudar\??$/i;
export const isAutoReply = (body) => AUTO_REPLY.test(String(body || '').trim());
