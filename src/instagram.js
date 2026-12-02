// Instagram do lead pela busca do Google (Serper): sem logar no Instagram, sem risco de bloqueio.
// O resultado do Google mostra "12 mil seguidores, 300 seguindo, 450 publicações" (ou em inglês).
// Usado pelas equipes de tráfego e de vídeo/design. 1 busca por lead, refeita só depois de 30 dias.
import { db, getSettings } from './db.js';
import { cleanBusinessName } from '../public/opportunity.js';
import { profileKey } from '../public/profiles.js';
import { ws } from './ws.js';

const RECHECK_DAYS = 30;
const MAX_PER_RUN = 100;
const RESERVED = new Set(['p', 'reel', 'reels', 'explore', 'stories', 'tv', 'accounts', 'about', 'developer', 'legal', 'direct', 'web', 'popular']);

/** "@handle" a partir de uma URL do Instagram (ou null). */
export function handleFromUrl(url) {
  const m = String(url || '').match(/instagram\.com\/([A-Za-z0-9._]{2,30})(?:[/?#]|$)/i);
  if (!m || RESERVED.has(m[1].toLowerCase())) return null;
  return m[1].toLowerCase();
}

/** "1,234" · "1.234" · "12.5K" · "12,5 mil" · "1,2 mi" · "3M" -> número. */
export function parseCount(raw) {
  const m = String(raw || '').trim().match(/^([\d.,]+)\s*(k|mil|mi|m|milhões|milhão)?\.?$/i);
  if (!m) return null;
  const unit = (m[2] || '').toLowerCase();
  let num = m[1];
  if (unit) {
    num = Number(num.replace(',', '.'));
    const mult = unit === 'k' || unit === 'mil' ? 1e3 : 1e6;
    return Number.isFinite(num) ? Math.round(num * mult) : null;
  }
  const n = Number(num.replace(/[.,]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** Seguidores e posts do texto do resultado do Google. */
export function parseSnippet(text) {
  const t = String(text || '').replace(/ /g, ' ');
  const num = '([\\d.,]+\\s*(?:k|mil|mi|m|milhões|milhão)?\\.?)';
  const followers = t.match(new RegExp(`${num}\\s*(?:followers|seguidores)`, 'i'));
  const posts = t.match(new RegExp(`${num}\\s*(?:posts|publicações|publicacoes)`, 'i'));
  return {
    followers: followers ? parseCount(followers[1]) : null,
    posts: posts ? parseCount(posts[1]) : null,
  };
}

const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ');
// Palavras genéricas (ramo, tipo de loja) não servem para dizer que é o mesmo negócio.
const STOP = new Set(
  (
    'loja lojas store shop oficial grupo brasil ltda comercio casa centro center express gourmet artesanal delivery ' +
    'clinica clinicas consultorio studio estudio espaco instituto odonto odontologia dentista estetica beleza beauty salao barbearia ' +
    'restaurante lanchonete hamburgueria burger burguer pizzaria pizza padaria confeitaria cafeteria cafe bar food steak house grill churrascaria acai ' +
    'academia fitness crossfit pilates imobiliaria imoveis advocacia advogados advogado contabilidade moda boutique roupas calcados ' +
    'cosmeticos otica farmacia drogaria auto pecas oficina mecanica pet petshop veterinaria escola cursos solar energia'
  ).split(' ')
);

/** O resultado parece ser do mesmo negócio? (palavra marcante do nome, que não seja o ramo nem a cidade) */
function looksLikeSame(name, title, handle, city = '') {
  const cityWords = new Set(norm(city).split(/\s+/));
  const words = norm(cleanBusinessName(name))
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP.has(w) && !cityWords.has(w));
  if (!words.length) return false;
  const hay = `${norm(title)} ${norm(handle)} ${String(handle || '').replace(/[._]/g, '')}`;
  return words.some((w) => hay.includes(w));
}

async function serper(q, key) {
  const res = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'X-API-KEY': key, 'content-type': 'application/json' },
    body: JSON.stringify({ q, gl: 'br', hl: 'pt-br', num: 10 }),
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 401 || res.status === 403) throw new Error('KEY: chave do Serper inválida.');
  if (res.status === 429 || res.status === 402) throw new Error('KEY: créditos do Serper acabaram.');
  if (!res.ok) throw new Error(`Serper respondeu ${res.status}`);
  return (await res.json()).organic || [];
}

/**
 * Acha o Instagram do lead e lê seguidores/posts.
 * Retorna { handle, followers, posts } ou null se não achou.
 */
export async function findInstagram(lead, key) {
  const known = handleFromUrl(lead.instagram) || handleFromUrl(lead.website);
  const name = cleanBusinessName(lead.name);
  const city = String(lead.city || '').trim();
  // "site:" com aspas traz posts soltos; "instagram <nome>" traz o perfil com seguidores no resumo
  const queries = known ? [`instagram ${known}`] : city ? [`instagram ${name} ${city}`, `instagram ${name}`] : [`instagram ${name}`];
  for (const q of queries) {
    for (const r of await serper(q, key)) {
      const handle = handleFromUrl(r.link);
      if (!handle) continue;
      if (known ? handle !== known : !looksLikeSame(lead.name, r.title, handle, city)) continue;
      const { followers, posts } = parseSnippet(`${r.snippet || ''} ${r.title || ''}`);
      return { handle, followers, posts };
    }
  }
  return known ? { handle: known, followers: null, posts: null } : null;
}

/**
 * Roda para os leads novos da equipe atual que ainda não foram olhados (ou olhados há mais de 30 dias).
 * Só para equipes de tráfego e vídeo/design, e só com chave do Serper. Nunca derruba a coleta.
 */
export async function enrichInstagram({ log = () => {} } = {}) {
  const settings = await getSettings();
  if (profileKey(settings.perfil) === 'dev' || !settings.serper_api_key) return { checked: 0, found: 0 };
  const W = ws();
  // site que já é o Instagram vira o Instagram do lead
  await db.run(
    "UPDATE leads SET instagram = website WHERE workspace_id = ? AND (instagram IS NULL OR instagram = '') AND website ILIKE '%instagram.com/%'",
    W
  );
  const since = new Date(Date.now() - RECHECK_DAYS * 864e5).toISOString();
  const leads = await db.all(
    `SELECT id, name, city, website, instagram FROM leads
     WHERE workspace_id = ? AND status = 'novo' AND (ig_checked_at IS NULL OR ig_checked_at < ?)
     ORDER BY id DESC LIMIT ${MAX_PER_RUN}`,
    W,
    since
  );
  let found = 0;
  for (const lead of leads) {
    let hit = null;
    try {
      hit = await findInstagram(lead, settings.serper_api_key);
    } catch (error) {
      if (String(error.message).startsWith('KEY:')) {
        log(`Instagram: ${error.message.slice(5)}`);
        break;
      }
      continue; // falha pontual: tenta de novo na próxima coleta
    }
    if (hit) found += 1;
    await db.run(
      `UPDATE leads SET ig_checked_at = ?,
         instagram = COALESCE(NULLIF(instagram, ''), ?),
         ig_followers = COALESCE(?, ig_followers),
         ig_posts = COALESCE(?, ig_posts)
       WHERE id = ? AND workspace_id = ?`,
      new Date().toISOString(),
      hit ? `https://instagram.com/${hit.handle}` : null,
      hit?.followers ?? null,
      hit?.posts ?? null,
      lead.id,
      W
    );
    await new Promise((r) => setTimeout(r, 400));
  }
  if (leads.length) log(`Instagram: ${found} de ${leads.length} lead(s) encontrados.`);
  return { checked: leads.length, found };
}
