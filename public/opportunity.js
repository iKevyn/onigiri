// Módulo compartilhado entre servidor (src/) e frontend (public/).
// Detecta a oportunidade de venda do lead (de acordo com o perfil da equipe) e monta a mensagem de abertura.
import { PROFILE_TEMPLATES, profile, profileKey } from './profiles.js';

const WEAK_RULES = [
  [/instagram\.com/, 'Só Instagram', 'Instagram'],
  [/facebook\.com|fb\.com/, 'Só Facebook', 'Facebook'],
  [/wa\.me|whatsapp/, 'Só WhatsApp', 'WhatsApp'],
  [/ifood\.com|rappi|aiqfome|goomer|anota\.ai|pedido\.app|igopizzas|harmo\.me|menudino|saipos|cardapioweb|ola\.click|deliverydireto|delivery\.|\.delivery/, 'Só delivery', 'app de delivery'],
  [/linktr\.ee|linkbio|bio\.link|beacons\.ai/, 'Link na bio', 'link da bio'],
  [
    /wixsite\.com|wix\.com|negocio\.site|business\.site|sites\.google|webnode|godaddysites|mechamenozap|ueniweb|yolasite|weebly/,
    'Site gratuito',
    'site',
  ],
];

/** Retorna { key: 'none'|'weak'|'site', label, channel, hint }. */
export function siteOpportunity(website) {
  const url = String(website || '').toLowerCase().trim();
  if (!url) return { key: 'none', label: 'Sem site', channel: '', hint: 'Não tem site próprio' };
  for (const [re, label, channel] of WEAK_RULES) {
    if (re.test(url)) return { key: 'weak', label, channel, hint: 'Presença online fraca' };
  }
  return { key: 'site', label: 'Tem site', channel: 'site', hint: 'Já tem site próprio' };
}

// Redes e franquias: decisão de marketing fica na matriz, não vale abordar a unidade.
const CHAINS = [
  'pizza hut', "domino's", 'dominos', "mcdonald", 'burger king', 'subway', "habib's", 'habibs', "bob's", 'spoleto',
  'china in box', 'cacau show', 'boticário', 'boticario', 'starbucks', 'outback', 'kfc', 'giraffas', 'kopenhagen',
  'chiquinho sorvetes', 'ragazzo', 'madero', 'jeronimo', 'coco bambu', 'montana grill', 'casa do pão de queijo',
  'havanna', 'brasil cacau', 'açaí concept', 'oakberry', 'popeyes', "applebee's", 'tgi fridays', 'fran\'s café',
  'droga raia', 'drogasil', 'pague menos', 'smart fit', 'bluefit', 'selfit', 'carrefour', 'pão de açúcar', 'assaí', 'atacadão',
];

export function isChain(name) {
  const n = String(name || '').toLowerCase();
  return CHAINS.some((chain) => n.includes(chain));
}

function tagList(lead) {
  if (Array.isArray(lead.tags)) return lead.tags;
  try {
    const list = JSON.parse(lead.tags || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
const hasTag = (lead, tag) => tagList(lead).some((t) => String(t).toLowerCase() === tag);
const igKnown = (lead) => lead.ig_followers !== null && lead.ig_followers !== undefined && lead.ig_followers !== '';

/** Seguidores em texto curto: 850, 12 mil, 1,2 mi. */
export function formatFollowers(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return '';
  if (v >= 1e6) return `${String(Math.round(v / 1e5) / 10).replace('.', ',')} mi`;
  if (v >= 1e4) return `${Math.round(v / 1e3)} mil`;
  if (v >= 1e3) return `${String(Math.round(v / 100) / 10).replace('.', ',')} mil`;
  return String(Math.round(v));
}

/**
 * Oportunidade do lead para o perfil da equipe.
 * Retorna { key: 'none'|'weak'|'site' (vaga da mensagem), label, channel, hint }.
 */
export function leadOpportunity(lead, perfil = 'dev') {
  const p = profileKey(perfil);
  const site = siteOpportunity(lead.website);
  if (p === 'dev') return site;
  const slots = profile(p).slots;
  const pick = (key, extra = {}) => ({ key, ...slots[key], channel: site.channel || 'perfil', ...extra });
  const ads = hasTag(lead, 'anuncia');
  const issues = Number(lead.audit_issues) || 0;
  if (p === 'trafego') {
    if (!ads) return pick('none');
    if (issues > 0 || lead.website_status === 'fora do ar') return pick('weak');
    return pick('site');
  }
  // criativo
  if (ads) return pick('none');
  const insta = { channel: 'Instagram' };
  if (hasTag(lead, 'empresa nova')) return pick('weak', { label: 'Marca nova', hint: 'Empresa aberta há pouco: precisa de identidade' });
  if (igKnown(lead) && Number(lead.ig_followers) < 2000)
    return pick('weak', { ...insta, label: 'Instagram pequeno', hint: `${formatFollowers(lead.ig_followers)} seguidores` });
  if (lead.ig_checked_at && !lead.instagram && site.key !== 'weak') return pick('weak', { label: 'Sem Instagram', hint: 'Não achei Instagram do negócio' });
  if (site.key === 'weak') return pick('weak', { label: site.label, channel: site.channel });
  return pick('site', lead.instagram ? insta : {});
}

/**
 * Pontuação para ordenar a fila (maior = abordar antes), de acordo com o perfil.
 * dev: sem site > presença fraca > tem site. Dentro do grupo, negócios mais estabelecidos primeiro.
 */
export function opportunityScore(lead, perfil = 'dev') {
  if (isChain(lead.name)) return -1;
  const p = profileKey(perfil);
  const rating = Number(lead.rating) || 0;
  const reviews = Number(lead.reviews) || 0;
  const traction = Math.min(99, rating * 10 + Math.log10(reviews + 1) * 15);
  const issues = Number(lead.audit_issues) || 0;
  if (p === 'trafego') {
    // demanda comprovada (nota e avaliações) pesa mais: é ela que o anúncio multiplica
    const op = leadOpportunity(lead, p);
    if (op.key === 'weak') return 300 + Math.min(100, issues * 25) + traction;
    if (op.key === 'none') return 150 + traction * 2;
    return 100 + traction;
  }
  if (p === 'criativo') {
    const op = leadOpportunity(lead, p);
    if (op.key === 'none') return 300 + traction;
    if (op.key === 'weak') return 200 + (hasTag(lead, 'empresa nova') ? 50 : 0) + traction;
    return 100 + Math.min(100, issues * 15) + traction;
  }
  const op = siteOpportunity(lead.website);
  let base = op.key === 'none' ? 300 : op.key === 'weak' ? 200 : 100;
  // site próprio com gargalos medidos vira oportunidade também
  if (op.key === 'site' && lead.website_status === 'fora do ar') base = 300;
  else if (op.key === 'site' && issues > 0) base += Math.min(150, issues * 30);
  return base + traction;
}

export const DEFAULT_TEMPLATES = PROFILE_TEMPLATES.dev;

/** Tira o lixo que o Maps põe no nome: "Pizzaria X | Rodízio | Massas" -> "Pizzaria X". */
export function cleanBusinessName(name) {
  const base = String(name || '').split(/\s[|•–—]\s|\s-\s|\s\|/)[0].replace(/\s+(ltda|eireli|epp)\.?$/i, '').trim();
  return base || String(name || '').trim();
}

function greeting(date = new Date()) {
  const h = date.getHours();
  if (h < 5) return 'Boa noite';
  if (h < 12) return 'Bom dia';
  if (h < 18) return 'Boa tarde';
  return 'Boa noite';
}

function compliment(lead) {
  const rating = Number(lead.rating) || 0;
  const reviews = Number(lead.reviews) || 0;
  const nota = String(rating).replace('.', ',');
  if (rating >= 4.6 && reviews >= 20) return `, e a nota ${nota} com ${reviews} avaliações chamou minha atenção`;
  if (rating >= 4.5) return `, e a nota ${nota} de vocês chamou minha atenção`;
  if (reviews >= 100) return `, e vi que vocês têm mais de ${Math.floor(reviews / 50) * 50} avaliações`;
  return '';
}

/** Resolve {a|b|c} escolhendo uma opção (varia o texto entre envios). */
function spin(text, random = Math.random) {
  return text.replace(/\{([^{}]*\|[^{}]*)\}/g, (_, options) => {
    const list = options.split('|');
    return list[Math.floor(random() * list.length)];
  });
}

/**
 * Monta a mensagem de abertura para um lead.
 * templates: { none, weak, site } (vazios caem nos padrões do perfil).
 */
export function renderOutreach(lead, { templates = {}, ownerName = '', perfil = 'dev', now = new Date(), random } = {}) {
  const p = profileKey(perfil);
  const op = leadOpportunity(lead, p);
  const template = String(templates[op.key] || '').trim() || PROFILE_TEMPLATES[p][op.key];
  const vars = {
    saudacao: greeting(now),
    meu_nome: ownerName || 'Lucas',
    empresa: cleanBusinessName(lead.name),
    nome: cleanBusinessName(lead.name),
    categoria: String(lead.category || 'negócio').toLowerCase(),
    canal: op.channel || 'perfil',
    // de onde veio o lead: anunciante da Meta não foi achado "no Google"
    origem: lead.source === 'meta_ads' ? '{por um anúncio no Instagram|pelos anúncios no Instagram|num anúncio no Instagram}' : 'no Google',
    nota: lead.rating ? String(lead.rating).replace('.', ',') : '',
    avaliacoes: lead.reviews ? String(lead.reviews) : '',
    elogio: compliment(lead),
    seguidores: igKnown(lead) ? formatFollowers(lead.ig_followers) : '',
    gargalo: lead.audit_top ? String(lead.audit_top).replace(/\s*\(.*\)$/, '').toLowerCase() : '',
  };
  const filled = template.replace(/\{\{(\w+)\}\}/g, (match, key) => (key in vars ? vars[key] : match));
  return {
    opportunity: op,
    message: spin(filled, random).replace(/\s+([,.!?])/g, '$1').replace(/ {2,}/g, ' ').trim(),
  };
}
