import { detectAds } from '../ads.js';
// Coleta de lojas virtuais brasileiras por nicho.
// 1) Busca no Bing (DuckDuckGo de reserva) usando "pegadas" de cada plataforma
//    (ex.: site:lojavirtualnuvem.com.br, site:myshopify.com, "loja integrada").
// 2) Descarta marketplaces, grandes varejistas e redes sociais.
// 3) Abre a home de cada loja (requisição simples, sem navegador) e extrai
//    nome, plataforma, WhatsApp, e-mail, Instagram e CNPJ.
// Ritmo baixo de propósito (uma busca a cada ~3s). Se o buscador pedir verificação, para e avisa.

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export const PLATFORMS = {
  nuvemshop: { label: 'Nuvemshop' },
  shopify: { label: 'Shopify' },
  lojaintegrada: { label: 'Loja Integrada' },
  tray: { label: 'Tray' },
  woocommerce: { label: 'WooCommerce' },
  vtex: { label: 'VTEX' },
};

function queriesFor(niche, platforms, { operators = true } = {}) {
  const n = niche.trim();
  const want = (p) => !platforms.length || platforms.includes(p);
  if (!operators) {
    // buscador sem chave ignora site:/aspas: usa frases naturais
    return [
      `loja online ${n}`,
      `${n} loja virtual comprar`,
      `${n} loja frete grátis`,
      `comprar ${n} online loja pequena`,
      `${n} loja instagram whatsapp site`,
    ];
  }
  const q = [];
  // subdomínios gratuitos = lojas pequenas sem domínio próprio (cliente ideal)
  if (want('nuvemshop')) q.push(`"${n}" site:lojavirtualnuvem.com.br`, `"${n}" "nuvemshop" site:com.br -site:nuvemshop.com.br`);
  if (want('lojaintegrada')) q.push(`"${n}" site:lojaintegrada.com.br`, `"${n}" "loja integrada" site:com.br -site:lojaintegrada.com.br`);
  if (want('shopify')) q.push(`"${n}" site:myshopify.com`, `"${n}" "powered by shopify" site:com.br`, `"${n}" inurl:collections site:com.br`);
  if (want('tray')) q.push(`"${n}" site:commercesuite.com.br`, `"${n}" "tray" "loja virtual" site:com.br`);
  if (want('woocommerce')) q.push(`"${n}" inurl:produto "adicionar ao carrinho" site:com.br`);
  if (want('vtex')) q.push(`"${n}" "vtex" loja site:com.br`);
  q.push(`"${n}" "loja virtual" site:com.br`, `comprar "${n}" "frete grátis" site:com.br`);
  return q;
}

// Marketplaces, grandes varejistas, redes sociais, notícias e diretórios: nunca são lead.
export const BLOCK = new RegExp(
  [
    'mercadolivre', 'mercadolibre', 'amazon\\.', 'shopee', 'magazineluiza', 'magalu', 'americanas', 'submarino',
    'casasbahia', 'pontofrio', 'extra\\.com', 'carrefour', 'aliexpress', 'shein', 'temu', 'netshoes', 'dafiti',
    'zattini', 'centauro', 'renner', 'riachuelo', 'cea\\.com', 'hering', 'marisa', 'kabum', 'olx', 'elo7',
    'enjoei', 'zoom\\.com', 'buscape', 'reclameaqui', 'youtube', 'instagram', 'facebook', 'tiktok', 'pinterest',
    'linkedin', 'twitter', 'x\\.com', 'wikipedia', 'google\\.', 'bing\\.', 'duckduckgo', 'nuvemshop\\.com',
    'shopify\\.com', 'lojaintegrada\\.com\\.br$', 'tray\\.com\\.br', 'vtex\\.com', 'woocommerce\\.com',
    'wordpress\\.org', 'gov\\.br', 'jusbrasil', 'glassdoor', 'catho', 'infomoney', 'uol\\.', 'globo\\.',
    'terra\\.', 'r7\\.', 'medium\\.com', 'blogspot', 'reddit', 'quora', 'canva', 'similarweb', 'econodata',
    'cnpj\\.', 'casadosdados', 'empresaqui', 'solutudo', 'guiamais', 'apontador', 'yelp', 'tripadvisor',
    'ifood', 'rappi', 'gstatic', 'wixsite', 'webnode', 'havan', 'amaro\\.com', 'zara\\.', 'microsoft', 'apple\\.com',
    'nike\\.', 'adidas', 'decathlon', 'farmrio', 'arezzo', 'shoptime', 'leroymerlin', 'madeiramadeira', 'mobly',
    'drogasil', 'drogaraia', 'boticario', 'natura\\.', 'avon\\.', 'sephora', 'belezanaweb', 'kalunga', 'fastshop',
    'girafa', 'polishop', 'camicado', 'tokstok', 'vogue', 'elle\\.', 'claudia\\.', 'capricho', 'revista',
    'blog\\.', 'noticia', 'news',
  ].join('|'),
  'i'
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

/* ---------------- Busca ---------------- */

async function searchSerper(query, page, key) {
  const res = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'X-API-KEY': key, 'content-type': 'application/json' },
    body: JSON.stringify({ q: query, gl: 'br', hl: 'pt-br', num: 20, page: page + 1 }),
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 401 || res.status === 403) throw new Error('KEY: chave do Serper inválida.');
  if (res.status === 429 || res.status === 402) throw new Error('KEY: créditos do Serper acabaram.');
  if (!res.ok) throw new Error(`Serper respondeu ${res.status}`);
  const data = await res.json();
  return (data.organic || []).map((r) => r.link).filter(Boolean);
}

async function searchBrave(query, page, key) {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&country=BR&search_lang=pt-br&count=20&offset=${page}`;
  const res = await fetch(url, {
    headers: { 'X-Subscription-Token': key, accept: 'application/json' },
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 401 || res.status === 403) throw new Error('KEY: chave do Brave inválida.');
  if (res.status === 429 || res.status === 402) throw new Error('KEY: limite do Brave atingido.');
  if (!res.ok) throw new Error(`Brave respondeu ${res.status}`);
  const data = await res.json();
  return (data.web?.results || []).map((r) => r.url).filter(Boolean);
}

function decodeBing(href) {
  // links de rastreio do Bing: /ck/a?...&u=a1<base64url>
  if (!/bing\.com\/ck\/a/.test(href)) return href;
  const u = new URL(href.replace(/&amp;/g, '&')).searchParams.get('u') || '';
  if (!u.startsWith('a1')) return '';
  try {
    return Buffer.from(u.slice(2).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch {
    return '';
  }
}

async function searchBing(query, page = 0) {
  const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}&cc=br&setlang=pt-br&count=30${page ? `&first=${page * 30 + 1}` : ''}`;
  const res = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'pt-BR,pt;q=0.9' }, signal: AbortSignal.timeout(15000) });
  const html = await res.text();
  if (/captcha|unusual traffic|verify you are|anomal/i.test(html) && !/b_algo/.test(html)) throw new Error('CHALLENGE');
  const links = [];
  for (const m of html.matchAll(/<li class="b_algo"[\s\S]*?<h2[^>]*>\s*<a[^>]+href="([^"]+)"/g)) {
    const u = decodeBing(m[1].replace(/&amp;/g, '&'));
    if (u.startsWith('http')) links.push(u);
  }
  return links;
}

// reserva (não usada por padrão: pede verificação rápido)
export async function searchDuck(query) {
  const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=br-pt`, {
    headers: { 'user-agent': UA, 'accept-language': 'pt-BR,pt;q=0.9' },
    signal: AbortSignal.timeout(15000),
  });
  const html = await res.text();
  if (/anomaly|captcha|challenge/i.test(html) && !/result__a/.test(html)) throw new Error('CHALLENGE');
  const links = [];
  for (const m of html.matchAll(/class="result__a"[^>]+href="([^"]+)"/g)) {
    const href = m[1].replace(/&amp;/g, '&');
    const uddg = href.match(/uddg=([^&]+)/);
    const u = uddg ? decodeURIComponent(uddg[1]) : href;
    if (u.startsWith('http')) links.push(u);
  }
  return links;
}

/* ---------------- Leitura da loja ---------------- */

const PLATFORM_RULES = [
  ['shopify', /cdn\.shopify\.com|Shopify\.theme|myshopify\.com/i],
  ['nuvemshop', /nuvemshop|tiendanube|lojavirtualnuvem|d26lpennugtm8s\.cloudfront\.net/i],
  ['vtex', /vtexassets|vteximg|vtexcommercestable|\.vtex\.com/i],
  ['lojaintegrada', /lojaintegrada|cdn\.awsli\.com\.br/i],
  ['tray', /tray\.com\.br|traycdn|commercesuite/i],
  ['woocommerce', /woocommerce/i],
];

const BR_PHONE = /(?:\+?55\s?)?\(?([1-9]{2})\)?\s?(9?\d{4})[-.\s]?(\d{4})\b/;

function pickWhatsApp(html) {
  const m =
    html.match(/(?:wa\.me|api\.whatsapp\.com\/send\/?\?phone=|whatsapp\.com\/send\?phone=)\/?(\+?\d{10,13})/i) ||
    html.match(/whatsapp[^<]{0,80}?(\(?\d{2}\)?\s?9\d{4}[-\s]?\d{4})/i);
  return m ? cleanBrPhone(m[1]) : '';
}

/** Normaliza para 55 + DDD + número; descarta 0800 e números impossíveis. */
function cleanBrPhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
  d = d.replace(/^0+/, '');
  if (/^(800|300|400)/.test(d)) return '';
  if (d.length !== 10 && d.length !== 11) return '';
  const ddd = Number(d.slice(0, 2));
  if (ddd < 11 || ddd > 99) return '';
  if (d.length === 11 && d[2] !== '9') return '';
  return `55${d}`;
}

function pickPhone(text) {
  const m = text.match(BR_PHONE);
  return m ? cleanBrPhone(`${m[1]}${m[2]}${m[3]}`) : '';
}

function pickEmail(html) {
  const BAD = /example|exemplo|seuemail|seu-email|email@email|nome@|teste@|@dominio|@seudominio|sentry|wixpress|johndoe|john\.doe|@domain\.|@email\.com$|youremail|your-email/;
  for (const m of html.matchAll(/mailto:([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/gi)) {
    const e = m[1].toLowerCase();
    if (!BAD.test(e)) return e;
  }
  const m = html.match(/\b([A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.(?:com|com\.br|net|br|store|shop))\b/i);
  if (!m) return '';
  const e = m[1].toLowerCase();
  return BAD.test(e) || /shopify|nuvemshop|\.(png|jpe?g|webp|gif|svg)$/.test(e) ? '' : e;
}

function pickInstagram(html) {
  const m = html.match(/instagram\.com\/([A-Za-z0-9_.]{2,30})/);
  if (!m || /^(p|reel|explore|accounts|stories|tv)$/i.test(m[1])) return '';
  return `https://instagram.com/${m[1].replace(/\.$/, '')}`;
}

function pickName(html, host) {
  const site = html.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)/i)?.[1];
  const title = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
  const raw = (site || title || host).replace(/&amp;/g, '&').replace(/&#\d+;|&[a-z]+;/g, ' ');
  return raw.split(/\s[|–—-]\s|\s[|]/)[0].trim().slice(0, 80) || host;
}

function stripTags(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ');
}

async function fetchHtml(url) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, 'accept-language': 'pt-BR,pt;q=0.9' },
    redirect: 'follow',
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get('content-type') || '';
  if (!/html/.test(type)) throw new Error('não é HTML');
  return { html: (await res.text()).slice(0, 800000), finalUrl: res.url };
}

export async function inspectStore(url) {
  const origin = new URL(url).origin;
  const { html, finalUrl } = await fetchHtml(origin);
  const host = hostOf(finalUrl);
  const platform = PLATFORM_RULES.find(([, re]) => re.test(html))?.[0] || '';
  // loja = plataforma de e-commerce, ou sinais estruturais de produto/carrinho (revista de moda não conta)
  const isStore =
    Boolean(platform) ||
    /"@type"\s*:\s*"Product"|og:type["'][^>]+content=["']product|href=["'][^"']*\/(products?|produtos?|carrinho|cart)\b|add-to-cart|btn-comprar|adicionar ao carrinho/i.test(html);
  let text = stripTags(html);
  let whatsapp = pickWhatsApp(html);
  let email = pickEmail(html);
  // página de contato costuma ter o WhatsApp/e-mail que falta na home
  if (!whatsapp || !email) {
    for (const path of ['/contato', '/pages/contato', '/pages/contact', '/fale-conosco']) {
      try {
        const c = await fetchHtml(origin + path);
        whatsapp = whatsapp || pickWhatsApp(c.html);
        email = email || pickEmail(c.html);
        text += ` ${stripTags(c.html)}`;
        if (whatsapp && email) break;
      } catch {
        /* página não existe */
      }
    }
  }
  const cnpj = text.match(/\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/)?.[0] || '';
  const phone = whatsapp || pickPhone(text);
  const brazilian = /\.br$/.test(host) || Boolean(cnpj) || /^55/.test(whatsapp);
  const city = text.match(/\b([A-ZÀ-Ú][a-zà-ú]+(?:\s[A-ZÀ-Ú][a-zà-ú]+){0,2})\s?[-/]\s?(SP|RJ|MG|PR|SC|RS|BA|GO|DF|PE|CE|ES|MT|MS|PA|AM|PB|RN|AL|SE|PI|MA|TO|RO|AC|AP|RR)\b/);
  return {
    name: pickName(html, host),
    website: `https://${host}`,
    domain: host,
    platform,
    platformLabel: PLATFORMS[platform]?.label || '',
    isStore,
    brazilian,
    whatsapp,
    phone,
    email,
    instagram: pickInstagram(html),
    ads: detectAds(html),
    cnpj,
    city: city?.[1] || '',
    state: city?.[2] || '',
  };
}

/* ---------------- Coleta ---------------- */

/**
 * keys: { serper, brave } — com chave usa Google (Serper) ou Brave; sem chave cai no Bing (fraco).
 * Retorna leads prontos para upsertCollectedLeads + { engine, searches }.
 */
export async function collectEcommerce({
  query,
  platforms = [],
  limit = 20,
  keys = {},
  onProgress = () => {},
  knownDomains = new Set(),
  onlyAds = false,
  noAds = false, // tráfego: só quem ainda NÃO anuncia
}) {
  const engine = keys.serper ? 'serper' : keys.brave ? 'brave' : 'bing';
  const engineLabel = { serper: 'Google (Serper)', brave: 'Brave Search', bing: 'Bing (sem chave)' }[engine];
  const queries = queriesFor(query, platforms, { operators: engine !== 'bing' });
  const candidates = new Map(); // host -> url
  let searches = 0;
  onProgress({ pct: 3, message: `Buscando com ${engineLabel}.` });

  // 1) Buscar candidatos
  outer: for (let i = 0; i < queries.length && candidates.size < limit * 4; i += 1) {
    onProgress({ pct: 5 + (i / queries.length) * 40, message: `Buscando: ${queries[i]}` });
    for (let page = 0; page < 3 && candidates.size < limit * 4; page += 1) {
      let links = [];
      try {
        searches += 1;
        if (engine === 'serper') links = await searchSerper(queries[i], page, keys.serper);
        else if (engine === 'brave') links = await searchBrave(queries[i], page, keys.brave);
        else links = await searchBing(queries[i], page);
      } catch (error) {
        if (error.message.startsWith('KEY:')) throw new Error(error.message.slice(5));
        if (error.message === 'CHALLENGE') {
          onProgress({ message: 'O buscador pediu verificação. Parei de buscar para não forçar.' });
          break outer;
        }
        onProgress({ message: `Busca falhou: ${error.message}` });
      }
      let fresh = 0;
      for (const link of links) {
        const host = hostOf(link);
        if (!host || BLOCK.test(host) || knownDomains.has(host) || candidates.has(host)) continue;
        candidates.set(host, link);
        fresh += 1;
      }
      if (!links.length || !fresh) break; // página sem novidade: próxima busca
      await sleep(engine === 'bing' ? 2500 + Math.random() * 2000 : 400);
    }
  }
  onProgress({ pct: 48, message: `${candidates.size} site(s) encontrados. Visitando cada loja…` });

  // 2) Visitar cada loja (3 por vez)
  const list = [...candidates.values()];
  const stores = [];
  let visited = 0;
  const worker = async () => {
    while (list.length && stores.length < limit) {
      const url = list.shift();
      try {
        const s = await inspectStore(url);
        visited += 1;
        const hasContact = s.whatsapp || s.phone || s.email; // só Instagram não basta para abordar
        // VTEX = empresa grande: só entra se você pedir
        const platformOk = platforms.length ? platforms.includes(s.platform) : s.platform !== 'vtex';
        if (s.isStore && s.brazilian && hasContact && platformOk && (!onlyAds || s.ads.length) && (!noAds || !s.ads.length) && !BLOCK.test(s.domain) && !knownDomains.has(s.domain)) {
          knownDomains.add(s.domain);
          stores.push(s);
          onProgress({
            pct: 48 + (stores.length / limit) * 48,
            message: `✓ ${s.name}${s.platformLabel ? ` (${s.platformLabel})` : ''}${s.ads.length ? ` · anuncia (${s.ads.join(', ')})` : ''}${s.whatsapp ? ' · WhatsApp' : s.email ? ' · e-mail' : ''}`,
          });
        }
      } catch {
        visited += 1;
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  onProgress({ pct: 96, message: `${stores.length} loja(s) com contato, de ${visited} site(s) visitados.` });

  // WhatsApp primeiro: é o canal da automação
  stores.sort((a, b) => Number(Boolean(b.whatsapp)) - Number(Boolean(a.whatsapp)));
  const leads = stores.slice(0, limit).map((s) => ({
    externalId: `shop:${s.domain}`,
    name: s.name,
    category: query,
    phone: s.phone,
    whatsapp: s.whatsapp,
    website: s.website,
    email: s.email,
    instagram: s.instagram,
    cnpj: s.cnpj,
    platform: s.platformLabel,
    ads: s.ads,
    city: s.city,
    state: s.state,
    address: s.city ? `${s.city} - ${s.state}` : '',
    source: 'ecommerce',
  }));
  return Object.assign(leads, { engine: engineLabel, searches });
}
