// Diagnóstico automático do site do lead: abre como um celular, mede e aponta gargalos
// em linguagem de dono de negócio (cada achado vira argumento de venda).
// Roda um site por vez (Mac com pouca RAM) num Chrome invisível, sem login e sem cookies.
import { join } from 'node:path';
import { db, getSettings } from './db.js';
import { ADS_TAG, detectAds } from './ads.js';
import { withWs, ws, wsOrNull } from './ws.js';
import { emit } from './events.js';
import { mediaDir } from './whatsapp-inbox.js';

const nowIso = () => new Date().toISOString();
const TIMEOUT = 45000;

/* ---------------- Coleta no navegador ---------------- */

// Injetado antes da página carregar: guarda o LCP (maior elemento visível).
const LCP_SCRIPT = `(() => {
  window.__lcp = 0;
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__lcp = Math.max(window.__lcp, e.startTime);
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  } catch (e) {}
})();`;

function collectInPage() {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const html = document.documentElement.outerHTML.slice(0, 600000);
  const text = (document.body?.innerText || '').slice(0, 200000);
  const nav = performance.getEntriesByType('navigation')[0];
  const resources = performance.getEntriesByType('resource');
  const bytes = resources.reduce((a, r) => a + (r.transferSize || r.encodedBodySize || 0), nav?.transferSize || 0);
  const bigImages = resources
    .filter((r) => r.initiatorType === 'img' || /\.(jpe?g|png|gif|webp|avif)(\?|$)/i.test(r.name))
    .filter((r) => (r.encodedBodySize || r.transferSize || 0) > 300 * 1024)
    .map((r) => ({ url: r.name.slice(0, 160), kb: Math.round((r.encodedBodySize || r.transferSize) / 1024) }));
  const oldFormatImages = $$('img')
    .map((i) => i.currentSrc || i.src)
    .filter((u) => /\.(jpe?g|png)(\?|$)/i.test(u)).length;
  const links = $$('a[href]').map((a) => a.getAttribute('href') || '');
  const ld = $$('script[type="application/ld+json"]')
    .map((s) => {
      try {
        const j = JSON.parse(s.textContent);
        const items = Array.isArray(j) ? j : j['@graph'] || [j];
        return items.map((x) => x['@type']).flat();
      } catch {
        return [];
      }
    })
    .flat()
    .filter(Boolean)
    .map(String);
  const years = [...text.matchAll(/(?:©|copyright|\(c\))\s*(?:\d{4}\s*[-–]\s*)?(20\d{2})/gi)].map((m) => Number(m[1]));
  return {
    title: document.title || '',
    description: $('meta[name="description"]')?.content || '',
    viewport: Boolean($('meta[name="viewport"]')),
    h1: $$('h1').length,
    ogImage: Boolean($('meta[property="og:image"]')),
    favicon: Boolean($('link[rel~="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]')),
    ldTypes: ld,
    whatsapp: links.some((h) => /wa\.me|api\.whatsapp\.com|whatsapp:\/\/|web\.whatsapp/i.test(h)) || /wa\.me\/|api\.whatsapp\.com/i.test(html),
    tel: links.some((h) => /^tel:/i.test(h)),
    forms: $$('form').filter((f) => f.querySelector('input, textarea')).length,
    instagram: links.some((h) => /instagram\.com/i.test(h)),
    mapEmbed: Boolean($('iframe[src*="google.com/maps"], iframe[src*="maps.google"]')),
    search: Boolean($('input[type="search"], input[name="q"], form[action*="search"], form[action*="busca"]')),
    reviews: /judge\.me|yotpo|trustvox|lily ?reviews|loox|stamped\.io|reviews\.io|bk-reviews|yourviews|konfidency|trustindex|ali-?reviews|opinioes-verificadas|aggregaterating|ratingvalue|star-rating|product-rating|reviews-(?:root|widget|stars|summary|badge)|avalia[cç][oõ]es? de clientes|estrelas/i.test(html),
    pixel: /connect\.facebook\.net|fbq\(/.test(html),
    // html + arquivos carregados: pixels que entram pelo Tag Manager só aparecem na rede
    adsHaystack: html.slice(0, 300000) + '\n' + resources.map((r) => r.name).join('\n'),
    analytics: /googletagmanager\.com|google-analytics\.com|gtag\(/.test(html),
    // vídeo no site (perfil vídeo/design)
    video: Boolean($('video, iframe[src*="youtube"], iframe[src*="youtu.be"], iframe[src*="vimeo"], iframe[src*="instagram.com/reel"]')),
    shopifyTheme: window.Shopify?.theme?.name || '',
    overflow: document.documentElement.scrollWidth > window.innerWidth + 8,
    lcp: Math.round(window.__lcp || 0),
    load: Math.round(nav ? nav.loadEventEnd || nav.domContentLoadedEventEnd : 0),
    bytes,
    requests: resources.length + 1,
    bigImages: bigImages.slice(0, 5),
    oldFormatImages,
    copyrightYear: years.length ? Math.max(...years) : null,
    platformHints: {
      shopify: /cdn\.shopify\.com|Shopify\.theme/.test(html),
      nuvemshop: /nuvemshop|tiendanube|d26lpennugtm8s\.cloudfront\.net/i.test(html),
      woocommerce: /woocommerce/i.test(html),
      wordpress: /wp-content|wp-includes/i.test(html),
      wix: /wixstatic\.com|_wixCIDX|wix-warmup/i.test(html),
      vtex: /vtex(assets|commercestable|img)?\.com|vtex\.js/i.test(html),
      tray: /tray\.com\.br|traycdn/i.test(html),
      lojaintegrada: /lojaintegrada/i.test(html),
      squarespace: /squarespace/i.test(html),
      webflow: /webflow/i.test(html),
      googlesites: /sites\.google\.com/i.test(location.href),
    },
    cart: /carrinho|cart|sacola|adicionar ao carrinho|comprar agora/i.test(text) || /\/cart|\/carrinho/i.test(html),
  };
}

/* ---------------- Regras ---------------- */

const PLATFORM_LABEL = {
  shopify: 'Shopify',
  nuvemshop: 'Nuvemshop',
  woocommerce: 'WooCommerce',
  vtex: 'VTEX',
  tray: 'Tray',
  lojaintegrada: 'Loja Integrada',
  wix: 'Wix',
  squarespace: 'Squarespace',
  webflow: 'Webflow',
  googlesites: 'Google Sites',
  wordpress: 'WordPress',
};

function detectPlatform(hints) {
  for (const key of ['shopify', 'nuvemshop', 'vtex', 'tray', 'lojaintegrada', 'woocommerce', 'wix', 'squarespace', 'webflow', 'googlesites', 'wordpress']) {
    if (hints[key]) return key;
  }
  return '';
}

const ECOM = new Set(['shopify', 'nuvemshop', 'woocommerce', 'vtex', 'tray', 'lojaintegrada']);

function f(id, severity, title, pitch, evidence = '') {
  return { id, severity, title, pitch, evidence };
}

/** Achados extras por perfil da equipe (não mexem na nota de saúde do site). */
function profileFindings(report, perfil) {
  const ads = report.ads || [];
  const out = [];
  if (perfil === 'trafego') {
    if (!ads.length)
      out.push(f('no-ads', 'alta', 'Não anuncia', 'não achei nenhum anúncio de vocês rodando, então quem procura isso na região acaba caindo no concorrente que anuncia', 'sem Pixel da Meta, Google Ads ou TikTok'));
    else if (ads.includes('Meta') && !ads.includes('Google'))
      out.push(f('ads-partial', 'media', 'Anuncia só na Meta (sem Google Ads)', 'vi que vocês anunciam no Instagram, mas não no Google, e quem pesquisa no Google já está procurando pra comprar', ads.join(', ')));
    else if (ads.includes('Google') && !ads.includes('Meta'))
      out.push(f('ads-partial', 'media', 'Anuncia só no Google (sem Meta)', 'vi que vocês anunciam no Google, mas não no Instagram, onde dá pra alcançar quem ainda nem sabe que precisa', ads.join(', ')));
  }
  if (perfil === 'criativo') {
    if (ads.length)
      out.push(f('ads-creative', 'alta', `Anuncia (${ads.join(', ')}): precisa de criativo novo sempre`, 'vi que vocês anunciam, e anúncio cansa rápido: quem troca o vídeo e a arte toda semana paga menos por cliente', ads.join(', ')));
    if (!report.video)
      out.push(f('no-video', 'media', 'Site sem nenhum vídeo', 'o site não tem nenhum vídeo, e é vídeo que mais prende quem entra pelo celular', ''));
  }
  return out;
}

function analyze(d, { finalUrl, status, https }) {
  const out = [];
  const platform = detectPlatform(d.platformHints);
  // loja = plataforma de e-commerce, ou carrinho + produto marcado (pizzaria com pedido online não conta)
  const ecommerce = ECOM.has(platform) || (d.cart && d.ldTypes.some((t) => /^Product$/i.test(t)));
  const lcpS = d.lcp ? d.lcp / 1000 : d.load / 1000;
  const mb = d.bytes / (1024 * 1024);

  // Anuncia (Meta/Google/TikTok) com site ruim: o argumento mais forte, vai para o topo
  d.ads = detectAds(d.adsHaystack || '');
  delete d.adsHaystack;
  if (d.ads.length && (lcpS >= 4 || !d.viewport || d.overflow))
    out.push(f('ads-waste', 'alta', `Paga anúncio (${d.ads.join(', ')}), mas o site perde a visita`, `vi que vocês anunciam no ${d.ads.join(' e no ')}, mas o site ${lcpS >= 4 ? `leva uns ${Math.round(lcpS)} segundos pra abrir no celular` : 'não fica bom no celular'}, então parte do dinheiro do anúncio vai embora antes da pessoa ver a página`, d.ads.join(', ')));

  // Velocidade (celular)
  if (lcpS >= 4)
    out.push(f('slow', 'alta', `Site lento no celular (${lcpS.toFixed(1)}s para aparecer)`, `o site de vocês leva uns ${Math.round(lcpS)} segundos pra abrir no celular, e muita gente desiste antes disso`, `LCP ${lcpS.toFixed(1)}s`));
  else if (lcpS >= 2.5)
    out.push(f('slowish', 'media', `Site um pouco lento no celular (${lcpS.toFixed(1)}s)`, 'o site demora um pouquinho pra abrir no celular', `LCP ${lcpS.toFixed(1)}s`));
  if (mb >= 4)
    out.push(f('heavy', 'media', `Página pesada (${mb.toFixed(1)} MB)`, 'a página é bem pesada, gasta o 4G de quem acessa e fica lenta', `${mb.toFixed(1)} MB em ${d.requests} arquivos`));
  if (d.bigImages.length)
    out.push(f('images', 'media', `${d.bigImages.length} imagem(ns) muito grande(s)`, 'algumas fotos do site estão pesadas demais, isso deixa tudo mais lento', d.bigImages.map((i) => `${i.kb} KB`).join(', ')));

  // Celular
  if (!d.viewport)
    out.push(f('no-viewport', 'alta', 'Não está adaptado para celular', 'o site não foi feito pra celular, aparece miniatura e a pessoa tem que dar zoom', 'sem meta viewport'));
  else if (d.overflow)
    out.push(f('overflow', 'media', 'Layout quebra no celular (sobra para os lados)', 'no celular o site fica “arrastando pro lado”, parece quebrado', 'scroll horizontal em 390px'));

  // Contato / conversão
  if (!d.whatsapp)
    out.push(f('no-whatsapp', ecommerce ? 'media' : 'alta', 'Sem botão de WhatsApp', 'quem entra no site não tem um botão pra chamar no WhatsApp, e é por lá que o cliente quer falar', ''));
  if (!d.tel && !ecommerce)
    out.push(f('no-tel', 'baixa', 'Telefone não é clicável', 'o telefone do site não é clicável, a pessoa tem que copiar o número', ''));
  if (!ecommerce && !d.mapEmbed && !d.ldTypes.some((t) => /LocalBusiness|Restaurant|Store|Bakery|Organization/i.test(t)))
    out.push(f('no-local', 'baixa', 'Não ajuda o Google a entender o negócio local', 'o site não passa pro Google os dados do negócio (endereço, horário), isso ajuda a aparecer nas buscas da região', 'sem LocalBusiness / mapa'));

  // Google / compartilhamento
  if (!d.title || /^(home|início|inicio|página inicial|site|untitled|my site|meu site)$/i.test(d.title.trim()))
    out.push(f('title', 'media', 'Título da página genérico ou vazio', 'no Google o site aparece com um título genérico, sem dizer o que vocês fazem', `title: "${d.title.slice(0, 60)}"`));
  if (!d.description)
    out.push(f('no-description', 'baixa', 'Sem descrição para o Google', 'no Google aparece um texto aleatório embaixo do nome de vocês, em vez de uma descrição bem escrita', ''));
  if (!d.ogImage)
    out.push(f('no-og', 'media', 'Link sem prévia no WhatsApp', 'quando alguém manda o link do site no WhatsApp, não aparece foto nem prévia, fica com cara de link estranho', 'sem og:image'));
  if (!d.h1) out.push(f('no-h1', 'baixa', 'Sem título principal (H1)', 'falta um título principal claro na página, o Google e o cliente demoram a entender o que é', ''));
  if (!d.favicon) out.push(f('no-favicon', 'baixa', 'Sem ícone na aba do navegador', 'o site não tem o iconezinho na aba do navegador, passa menos confiança', ''));

  // Medição de anúncios
  if (!d.pixel && !d.analytics)
    out.push(f('no-tracking', ecommerce ? 'alta' : 'media', 'Não mede visitas nem anúncios', 'o site não tem nenhuma medição, então se vocês anunciarem não dá pra saber o que traz cliente', 'sem Pixel/GA/GTM'));
  else if (ecommerce && !d.pixel)
    out.push(f('no-pixel', 'media', 'Sem Pixel da Meta', 'a loja não tem o Pixel da Meta, então anúncio no Instagram fica no escuro', ''));

  // Confiança / manutenção
  if (!https)
    out.push(f('no-https', 'alta', 'Site sem cadeado (não seguro)', 'o navegador mostra “não seguro” no site de vocês, isso assusta cliente', finalUrl.slice(0, 80)));
  const year = new Date().getFullYear();
  if (d.copyrightYear && d.copyrightYear <= year - 2)
    out.push(f('stale', 'media', `Site parado desde ${d.copyrightYear}`, `o rodapé do site ainda diz ${d.copyrightYear}, dá impressão de que está abandonado`, `© ${d.copyrightYear}`));
  if (['wix', 'googlesites'].includes(platform) || /wixsite\.com|negocio\.site|business\.site|sites\.google|webnode|godaddysites|mechamenozap/i.test(finalUrl))
    out.push(f('free-builder', 'media', 'Site em construtor gratuito', 'o site está num endereço/construtor gratuito, passa menos profissionalismo e limita bastante', finalUrl.slice(0, 80)));

  // E-commerce
  if (ecommerce) {
    if (!d.search) out.push(f('no-search', 'media', 'Loja sem busca', 'a loja não tem busca, quem já sabe o que quer não acha rápido', ''));
    if (!d.reviews) out.push(f('no-reviews', 'media', 'Sem avaliações de clientes na loja', 'a loja não mostra avaliação de clientes, e isso é o que mais convence a comprar', ''));
    if (platform === 'shopify' && /^(dawn|debut|refresh|sense|craft|crave|studio|taste|ride|colorblock|origin|spotlight)$/i.test(d.shopifyTheme.trim()))
      out.push(f('default-theme', 'baixa', `Tema padrão da Shopify (${d.shopifyTheme})`, `a loja usa o tema padrão (${d.shopifyTheme}), fica parecida com milhares de outras`, ''));
  }

  if (status >= 400) out.unshift(f('http-error', 'alta', `Site com erro (${status})`, 'o site de vocês está dando erro quando abre', `HTTP ${status}`));

  const weight = { alta: 18, media: 9, baixa: 3 };
  const health = Math.max(0, 100 - out.reduce((a, x) => a + weight[x.severity], 0));
  const order = { alta: 0, media: 1, baixa: 2 };
  out.sort((a, b) => order[a.severity] - order[b.severity]);
  return {
    platform,
    platformLabel: PLATFORM_LABEL[platform] || '',
    ecommerce,
    ads: d.ads || [],
    video: Boolean(d.video),
    health,
    findings: out,
    metrics: { lcp: lcpS, mb: Number(mb.toFixed(2)), requests: d.requests },
  };
}

/* ---------------- Execução ---------------- */

function normalizeUrl(raw) {
  let url = String(raw || '').trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  return url;
}

// Redes sociais e marketplaces não são "site": não diagnostica.
import { siteOpportunity } from '../public/opportunity.js';
const NOT_A_SITE = /tiktok\.com|youtube\.com/i;

export function canAudit(lead) {
  if (!lead.website || NOT_A_SITE.test(lead.website)) return false;
  // redes sociais e apps de delivery não são site próprio (já viram "presença fraca")
  const op = siteOpportunity(lead.website);
  return op.key === 'site' || op.label === 'Site gratuito';
}

// Fecha banner de cookies e pop-ups comuns para o print sair limpo (cliques curtos, sem esperar).
export async function dismissOverlays(page) {
  // botões de fechar de pop-up (roleta, newsletter): ×, "fechar", aria-label close
  for (const sel of ['[aria-label*="fechar" i]', '[aria-label*="close" i]', 'button:text-is("×")', 'button:text-is("✕")', ':is([role=dialog], [class*="modal" i], [class*="popup" i]) :is(button, [class*="close" i])[class*="close" i]']) {
    const el = page.locator(sel).first();
    if (await el.isVisible({ timeout: 200 }).catch(() => false)) await el.click({ timeout: 1200 }).catch(() => {});
  }
  for (const re of [/^\s*aceitar/i, /^\s*concordo/i, /^\s*entendi/i, /^\s*ok\s*$/i, /^\s*accept/i, /^\s*prosseguir/i, /^\s*fechar\s*$/i]) {
    const el = page.locator('button, a, [role=button], div, span').filter({ hasText: re }).last();
    if (await el.isVisible({ timeout: 300 }).catch(() => false)) {
      await el.click({ timeout: 1500 }).catch(() => {});
      await page.waitForTimeout(300);
    }
  }
  await page.keyboard.press('Escape').catch(() => {});
}

export async function auditSite(url) {
  try {
    return await auditOnce(url, { throttle: true });
  } catch (error) {
    // sites muito pesados derrubam a aba com o 4G/CPU simulados: mede de novo sem simulação
    const retry = await auditOnce(url, { throttle: false });
    retry.findings.unshift(
      f('crash', 'media', 'Não carregou no teste de celular em 4G', 'no teste que fiz simulando um celular no 4G, o site não chegou a carregar direito', 'a aba caiu na simulação de 4G')
    );
    retry.health = Math.max(0, retry.health - 9);
    return retry;
  }
}

async function auditOnce(url, { throttle }) {
  // Playwright só é carregado no Mac (robô); o painel na Vercel nunca chega aqui.
  const { chromium, devices } = await import('playwright');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'pt-BR', ignoreHTTPSErrors: true });
    await context.addInitScript(LCP_SCRIPT);
    const page = await context.newPage();
    // Mesmo perfil do Lighthouse mobile: 4G lento + celular intermediário (CPU 4x mais lenta).
    if (throttle) {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    }
    let response = null;
    let error = '';
    try {
      response = await page.goto(url, { waitUntil: 'load', timeout: TIMEOUT });
    } catch (e) {
      error = e.message;
      // tenta http:// se https falhou de cara
      if (/^https:/.test(url) && /ERR_SSL|ERR_CERT|ERR_CONNECTION_REFUSED/i.test(e.message)) {
        try {
          response = await page.goto(url.replace(/^https:/, 'http:'), { waitUntil: 'load', timeout: TIMEOUT });
          error = '';
        } catch (e2) {
          error = e2.message;
        }
      }
    }
    if (!response && error) {
      // confere o código HTTP real para não acusar "fora do ar" à toa
      const probe = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15000) })
        .then((r) => r.status)
        .catch(() => 0);
      if (probe && probe < 400) {
        return {
          down: false,
          health: 70,
          platform: '',
          platformLabel: '',
          ecommerce: false,
          findings: [f('unstable', 'media', 'Site instável no celular', 'o site às vezes não carrega direito no celular', error.split('\n')[0].slice(0, 120))],
          metrics: {},
          finalUrl: url,
        };
      }
      error = probe ? `HTTP ${probe} (página não existe ou com erro)` : error.split('\n')[0];
      return {
        down: true,
        health: 0,
        platform: '',
        platformLabel: '',
        ecommerce: false,
        findings: [f('down', 'alta', 'Site fora do ar', 'o site de vocês não está abrindo, quem procura no Google cai numa página com erro', error.slice(0, 120))],
        metrics: {},
        finalUrl: url,
      };
    }
    await page.waitForTimeout(2500); // deixa o LCP e scripts de terceiros assentarem
    const lcp = await page.evaluate(() => window.__lcp || 0).catch(() => 0); // antes de rolar (rolar carrega mais imagens)
    await dismissOverlays(page);
    // rola até o fim aos poucos: avaliações, vitrines e rodapé costumam carregar só quando aparecem
    await page
      .evaluate(async () => {
        const step = Math.max(300, window.innerHeight * 0.8);
        const end = Math.min(document.documentElement.scrollHeight, 9000);
        for (let y = 0; y < end; y += step) {
          window.scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 220));
        }
        window.scrollTo(0, 0);
      })
      .catch(() => {});
    await page.waitForTimeout(1200);
    const data = await page.evaluate(collectInPage);
    data.lcp = Math.round(lcp) || data.lcp;
    const finalUrl = page.url();
    const shot = await page.screenshot({ type: 'jpeg', quality: 55 });
    const result = analyze(data, { finalUrl, status: response?.status() || 0, https: finalUrl.startsWith('https://') });
    return { ...result, down: false, finalUrl, title: data.title.slice(0, 120), screenshot: shot };
  } finally {
    await browser.close().catch(() => {});
  }
}

/* ---------------- Fila (um por vez) ---------------- */

const queue = [];
const status = { running: null, done: 0, failed: 0 };
const teamOf = new Map(); // lead id -> equipe (a fila é uma só, mas cada equipe só vê o que é dela)
let working = false;

/** Situação da fila. Com `wsId`, só o que é daquela equipe. */
export function auditStatus(wsId = null) {
  if (!wsId) return { running: status.running, queued: queue.length, done: status.done, failed: status.failed };
  const mine = (id) => teamOf.get(id) === wsId;
  return { running: mine(status.running) ? status.running : null, queued: queue.filter(mine).length, done: 0, failed: 0 };
}

/** Todas as equipes com algo na fila: { wsId: status } (o robô publica isso). */
export function auditByTeam() {
  const out = {};
  for (const id of new Set(teamOf.values())) out[id] = auditStatus(id);
  return out;
}

export function enqueueAudit(leadIds) {
  let added = 0;
  const team = wsOrNull();
  for (const id of leadIds) {
    if (status.running === id || queue.includes(id)) continue;
    if (team) teamOf.set(id, team);
    queue.push(id);
    added += 1;
  }
  if (added) emit('audit', auditStatus());
  work();
  return { added, ...auditStatus() };
}

async function work() {
  if (working) return;
  working = true;
  try {
    while (queue.length) {
      const id = queue.shift();
      status.running = id;
      emit('audit', { ...auditStatus(), leadId: id });
      try {
        await runAudit(id);
        status.done += 1;
      } catch (error) {
        status.failed += 1;
        console.error(`[audit] lead ${id}: ${error.message}`);
      }
      status.running = null;
      teamOf.delete(id);
      emit('audit', { ...auditStatus(), leadId: id, finished: true });
    }
  } finally {
    working = false;
  }
}

/** Diagnostica um lead agora (fora da fila). Usado pelo PDF quando o diagnóstico está velho. */
export const auditLeadNow = (leadId) => runAudit(leadId);

async function runAudit(leadId) {
  const lead = await db.get('SELECT id, name, website FROM leads WHERE id = ?', leadId);
  if (!lead || !canAudit(lead)) return;
  const report = await auditSite(normalizeUrl(lead.website));
  // achados que só importam para o que a equipe vende (tráfego, vídeo/design)
  const team = teamOf.get(leadId);
  if (team && !report.down) {
    const perfil = await withWs(team, async () => (await getSettings()).perfil).catch(() => 'dev');
    const extra = profileFindings(report, perfil);
    if (extra.length) {
      const order = { alta: 0, media: 1, baixa: 2 };
      report.findings = [...extra, ...report.findings].sort((a, b) => order[a.severity] - order[b.severity]);
    }
  }
  let screenshot = '';
  if (report.screenshot) {
    screenshot = `audit-${lead.id}.jpg`;
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(mediaDir, screenshot), report.screenshot);
  }
  const { screenshot: _omit, ...data } = report;
  const at = nowIso();
  const value = { ...data, screenshot, at };
  await db.run("DELETE FROM enrichment_findings WHERE lead_id = ? AND kind = 'site_audit'", lead.id);
  await db.run(
    `INSERT INTO enrichment_findings (lead_id, kind, label, value_json, evidence, confidence, created_at)
     VALUES (?, 'site_audit', ?, ?, ?, 1, ?)`,
    lead.id,
    `Saúde ${report.health}`,
    JSON.stringify(value),
    report.finalUrl || '',
    at
  );
  const issues = report.findings.filter((x) => x.severity !== 'baixa').length;
  await db.run(
    `UPDATE leads SET platform = ?, website_status = ?, enriched_at = ?, audit_health = ?, audit_issues = ?, audit_top = ?, updated_at = ?
     WHERE id = ?`,
    report.platformLabel || null,
    report.down ? 'fora do ar' : 'ok',
    at,
    report.health,
    issues,
    report.findings[0]?.title || null,
    at,
    lead.id
  );
  if (report.ads?.length) {
    await db.run(
      `UPDATE leads SET tags = (COALESCE(NULLIF(tags, ''), '[]')::jsonb || ?::jsonb)::text WHERE id = ? AND COALESCE(tags, '') NOT LIKE ?`,
      JSON.stringify([ADS_TAG]),
      lead.id,
      `%"${ADS_TAG}"%`
    );
  }
}

export async function getAudit(leadId) {
  const row = await db.get(
    "SELECT value_json FROM enrichment_findings WHERE lead_id = ? AND kind = 'site_audit' ORDER BY id DESC LIMIT 1",
    leadId
  );
  if (!row) return null;
  try {
    return JSON.parse(row.value_json);
  } catch {
    return null;
  }
}

/** Leads com site que ainda não foram diagnosticados (ou diagnóstico com mais de 30 dias). */
export async function leadsToAudit({ force = false } = {}) {
  return (
    await db.all(
      `SELECT id, website FROM leads
       WHERE workspace_id = ? AND website IS NOT NULL AND website <> ''
         AND status NOT IN ('ganho', 'perdido')
         ${force ? '' : `AND (enriched_at IS NULL OR enriched_at < to_char(now() AT TIME ZONE 'UTC' - interval '30 days', 'YYYY-MM-DD"T"HH24:MI:SS'))`}`,
      ws()
    )
  )
    .filter(canAudit)
    .map((l) => l.id);
}
