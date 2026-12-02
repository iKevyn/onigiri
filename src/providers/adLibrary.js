// Anunciantes Meta: marcas com anúncio ATIVO no Brasil, pela Biblioteca de Anúncios pública.
// A API oficial da Meta só entrega anúncio político (ou da Europa), então o robô abre a página pública
// num Chrome invisível, sem login, e lê o JSON que a própria página carrega (não depende do visual).
// Quem anuncia tem verba: se o site é lento/ruim, o anúncio queima dinheiro. É o lead mais quente.
// Ritmo baixo de propósito: poucas buscas, rolagem com pausa. Se a Meta pedir login/verificação, para e avisa.
import { BLOCK, hostOf, inspectStore } from './ecommerce.js';

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// links que não levam a uma loja própria
const NOT_STORE = /(^|\.)(apple\.com|itunes\.apple\.com|play\.google\.com|apps\.apple\.com|onelink\.me|app\.link|wa\.me|whatsapp\.com|linktr\.ee|bit\.ly|fb\.me|m\.me|messenger\.com|hotmart\.com|kiwify\.com\.br|eduzz\.com|sympla\.com\.br|forms\.gle|docs\.google\.com|typeform\.com)$/i;

// faixa de curtidas da página: pequena demais = hobby, grande demais = não contrata agência pequena
const MIN_LIKES = 300;
const MAX_LIKES = 500000;

const searchUrl = (q) =>
  `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=BR&q=${encodeURIComponent(q)}&search_type=keyword_unordered&media_type=all`;

function termsFor(query) {
  const q = query.trim();
  return [q, `${q} frete grátis`, `${q} loja oficial`, `${q} compre agora`, `${q} lançamento`];
}

/** Anúncios (objetos com snapshot) dentro de qualquer JSON. */
function collectAds(node, out) {
  if (!node || typeof node !== 'object') return;
  if (node.snapshot && node.page_id !== undefined && node.ad_archive_id) {
    out.push(node);
    return;
  }
  for (const key in node) collectAds(node[key], out);
}

function parseMany(text, out) {
  for (const line of String(text).split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      collectAds(JSON.parse(t), out);
    } catch {
      /* linha que não é JSON */
    }
  }
}

/** Primeiro lote vem embutido no HTML (scripts application/json). */
function parseHtml(html, out) {
  for (const m of html.matchAll(/<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)) {
    if (!m[1].includes('ad_archive_id')) continue;
    try {
      collectAds(JSON.parse(m[1]), out);
    } catch {
      /* ignora */
    }
  }
}

function storeLink(ad) {
  const s = ad.snapshot || {};
  const links = [s.link_url, ...(s.cards || []).map((c) => c.link_url)].filter(Boolean);
  for (const link of links) {
    const host = hostOf(link);
    if (host && !NOT_STORE.test(host) && !/facebook\.com|instagram\.com/.test(host)) return `https://${host}/`;
  }
  return '';
}

/**
 * Busca anunciantes ativos no Brasil por termo. Retorna Map(domain -> anunciante).
 * Cada anunciante: { pageName, pageId, website, domain, likes, category, since, adCount, cnpj }
 */
export async function searchAdvertisers({ query, target = 60, knownDomains = new Set(), onProgress = () => {} }) {
  const { chromium } = await import('playwright');
  const advertisers = new Map();
  const skipped = { grande: 0, pequena: 0, semLoja: 0, bloqueada: 0, jaNoCrm: 0 };
  let blocked = false;
  let browser = null;
  let page = null;
  let ads = [];
  // uma aba só, reaproveitada; se o Chrome cair (pouca RAM), abre de novo
  const open = async () => {
    await browser?.close().catch(() => {});
    try {
      browser = await chromium.launch({ channel: 'chrome', headless: true });
    } catch {
      browser = await chromium.launch({ headless: true });
    }
    const context = await browser.newContext({ locale: 'pt-BR', userAgent: UA, viewport: { width: 1280, height: 900 } });
    page = await context.newPage();
    page.on('response', async (res) => {
      if (!res.url().includes('/api/graphql')) return;
      const bucket = ads; // anúncios vão para a busca em andamento
      try {
        parseMany(await res.text(), bucket);
      } catch {
        /* resposta sem corpo */
      }
    });
  };
  try {
    await open();
    const terms = termsFor(query);
    for (let i = 0; i < terms.length && advertisers.size < target && !blocked; i += 1) {
      const term = terms[i];
      onProgress({ pct: 4 + (i / terms.length) * 40, message: `Biblioteca de Anúncios: "${term}"` });
      ads = [];
      try {
        if (!browser.isConnected()) await open();
        await page.goto(searchUrl(term), { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForTimeout(5000);
        parseHtml(await page.content(), ads);
        if (!ads.length) {
          if (/login|checkpoint/.test(page.url()) || (await page.locator('input[name="email"]').count())) {
            blocked = true;
            onProgress({ message: 'A Meta pediu login/verificação. Parei para não forçar; tente mais tarde.' });
          } else onProgress({ message: `Nenhum anúncio para "${term}".` });
        }
        // rola enquanto chegam anúncios novos (cada rolagem carrega ~30)
        let last = -1;
        for (let s = 0; s < 8 && ads.length !== last && !blocked; s += 1) {
          last = ads.length;
          await page.mouse.wheel(0, 6000);
          await page.waitForTimeout(2200 + Math.random() * 1500);
          const fresh = absorb(ads, advertisers, knownDomains, skipped);
          if (advertisers.size >= target) break;
          if (fresh === 0 && s >= 2) break; // só repetindo gigantes: próximo termo
        }
      } catch (error) {
        onProgress({ message: `Falhou "${term}": ${error.message.split('\n')[0]}` });
      }
      absorb(ads, advertisers, knownDomains, skipped);
      onProgress({ message: `${advertisers.size} anunciante(s) com loja própria até agora.` });
      if (i < terms.length - 1) await sleep(3000 + Math.random() * 3000);
    }
  } finally {
    await browser?.close().catch(() => {});
  }
  return Object.assign(advertisers, { skipped, blocked });
}

// junta anúncios por página (marca) e filtra; devolve quantos anunciantes novos entraram
const seenAds = new WeakMap();
function absorb(ads, advertisers, knownDomains, skipped) {
  let fresh = 0;
  let done = seenAds.get(ads) || 0;
  for (; done < ads.length; done += 1) {
    const ad = ads[done];
    const s = ad.snapshot || {};
    const website = storeLink(ad);
    const domain = website ? hostOf(website) : '';
    const existing = domain && advertisers.get(domain);
    if (existing) {
      existing.adCount += 1;
      existing.since = Math.min(existing.since, ad.start_date || existing.since);
      continue;
    }
    if (!domain) {
      skipped.semLoja += 1;
      continue;
    }
    if (BLOCK.test(domain)) {
      skipped.bloqueada += 1;
      continue;
    }
    if (knownDomains.has(domain)) {
      skipped.jaNoCrm += 1;
      continue;
    }
    const likes = s.page_like_count ?? null;
    if (likes !== null && likes > MAX_LIKES) {
      skipped.grande += 1;
      continue;
    }
    if (likes !== null && likes < MIN_LIKES) {
      skipped.pequena += 1;
      continue;
    }
    advertisers.set(domain, {
      pageName: (ad.page_name || s.page_name || '').trim(),
      pageId: String(ad.page_id),
      pageUrl: s.page_profile_uri || '',
      website,
      domain,
      likes,
      category: (s.page_categories || []).join(', '),
      since: ad.start_date || null,
      adCount: 1,
      cnpj: s.brazil_tax_id || '',
    });
    fresh += 1;
  }
  seenAds.set(ads, done);
  return fresh;
}

const fmtDate = (sec) => (sec ? new Date(sec * 1000).toLocaleDateString('pt-BR') : '');

/**
 * Coleta completa: anunciantes da Biblioteca -> visita cada loja -> leads com contato.
 * Mesmo formato de lead da coleta de lojas virtuais (place_key shop:<domínio>, não duplica entre as duas).
 */
export async function collectAdLibrary({ query, limit = 20, platforms = [], knownDomains = new Set(), onProgress = () => {} }) {
  const advertisers = await searchAdvertisers({ query, target: limit * 3, knownDomains, onProgress });
  const { skipped } = advertisers;
  const parts = [
    skipped.grande && `${skipped.grande} anúncio(s) de marca grande`,
    skipped.jaNoCrm && `${skipped.jaNoCrm} já no CRM`,
    skipped.semLoja && `${skipped.semLoja} sem site (app/WhatsApp/link na bio)`,
  ].filter(Boolean);
  onProgress({ pct: 46, message: `${advertisers.size} anunciante(s) para visitar${parts.length ? ` · ignorei ${parts.join(', ')}` : ''}.` });

  const list = [...advertisers.values()];
  const stores = [];
  let visited = 0;
  const worker = async () => {
    while (list.length && stores.length < limit) {
      const a = list.shift();
      try {
        const s = await inspectStore(a.website);
        visited += 1;
        const hasContact = s.whatsapp || s.phone || s.email;
        const platformOk = platforms.length ? platforms.includes(s.platform) : s.platform !== 'vtex';
        if (s.isStore && hasContact && platformOk && !BLOCK.test(s.domain) && !knownDomains.has(s.domain)) {
          knownDomains.add(s.domain);
          stores.push({ ...s, meta: a });
          onProgress({
            pct: 48 + (stores.length / limit) * 48,
            message: `✓ ${a.pageName || s.name}${s.platformLabel ? ` (${s.platformLabel})` : ''} · ${a.adCount} anúncio(s) desde ${fmtDate(a.since)}${s.whatsapp ? ' · WhatsApp' : s.email ? ' · e-mail' : ''}`,
          });
        }
      } catch {
        visited += 1;
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  onProgress({ pct: 96, message: `${stores.length} loja(s) com contato, de ${visited} site(s) visitados.` });

  stores.sort((a, b) => Number(Boolean(b.whatsapp)) - Number(Boolean(a.whatsapp)));
  const leads = stores.slice(0, limit).map((s) => ({
    externalId: `shop:${s.domain}`,
    name: s.meta.pageName || s.name,
    category: query,
    phone: s.phone,
    whatsapp: s.whatsapp,
    website: s.website,
    email: s.email,
    instagram: s.instagram,
    cnpj: s.cnpj || s.meta.cnpj,
    platform: s.platformLabel,
    ads: [...new Set(['Meta', ...s.ads])],
    city: s.city,
    state: s.state,
    address: s.city ? `${s.city} - ${s.state}` : '',
    source: 'meta_ads',
    meta: s.meta,
  }));
  return Object.assign(leads, { advertisers: advertisers.size, blocked: advertisers.blocked });
}
