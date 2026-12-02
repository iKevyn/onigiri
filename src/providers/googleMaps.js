import { cleanText, normalizePhone } from '../utils.js';

const CONSENT_SELECTORS = [
  'button[aria-label="Aceitar tudo"]',
  'button[aria-label="Accept all"]',
  'button:has-text("Aceitar tudo")',
  'button:has-text("Accept all")',
  'form[action*="consent"] button',
];

async function acceptConsent(page) {
  for (const selector of CONSENT_SELECTORS) {
    const button = page.locator(selector).first();
    try {
      if (await button.isVisible({ timeout: 700 })) {
        await button.click({ timeout: 2500 });
        await page.waitForTimeout(1200);
        return true;
      }
    } catch {
      /* selector not present */
    }
  }
  return false;
}

function extractFtid(url) {
  const match = url.match(/!1s([^!?]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

function coordinatesFromUrl(url) {
  const match = url.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  if (!match) return { lat: null, lng: null };
  return { lat: Number(match[1]), lng: Number(match[2]) };
}

async function extractPlace(page) {
  return page.evaluate(() => {
    const text = (selector) => document.querySelector(selector)?.textContent?.trim() || '';
    const aria = (selector) => document.querySelector(selector)?.getAttribute('aria-label') || '';
    const strip = (value, prefix) =>
      String(value || '')
        .replace(new RegExp(`^${prefix}\\s*:?\\s*`, 'i'), '')
        .replace(/\s+/g, ' ')
        .trim();

    const phoneRaw =
      aria('button[data-item-id^="phone:tel:"]') ||
      text('button[data-item-id^="phone:tel:"]');
    const addressRaw = aria('button[data-item-id="address"]') || text('button[data-item-id="address"]');
    const website = document.querySelector('a[data-item-id="authority"]')?.href || '';
    const ratingText = text('div.F7nice span[aria-hidden="true"]');
    const rating = ratingText ? Number(ratingText.replace(',', '.')) : null;
    const reviewsLabel =
      aria('div.F7nice span[aria-label*="avalia"]') ||
      aria('button[aria-label*="avalia"]');
    const reviewsMatch = (reviewsLabel || text('div.F7nice')).match(/([\d.]+)\s*(mil)?\s*avalia/i);
    let reviews = null;
    if (reviewsMatch) {
      reviews = Number(reviewsMatch[1].replace(/\./g, ''));
      if (reviewsMatch[2]) reviews *= 1000;
    }
    const category =
      text('button.DkEaL') ||
      text('button[jsaction*="pane.rating.category"]') ||
      text('button[jsaction*="category"]');

    return {
      name: document.querySelector('h1')?.textContent?.trim() || '',
      category: category ? category.replace(/\s+/g, ' ').trim() : '',
      phone: phoneRaw,
      address: addressRaw,
      website,
      rating: Number.isFinite(rating) ? rating : null,
      reviews: Number.isFinite(reviews) ? reviews : null,
    };
  });
}

export async function collectViaGoogleMaps({ query, location, limit, onProgress = () => {} }) {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    throw new Error('Playwright não instalado. Rode: npm install');
  }

  const searchTerm = [query, location].filter(Boolean).join(' em ');
  onProgress({ pct: 4, message: `Abrindo o Google Maps para "${searchTerm}"...` });

  let browser;
  try {
    try {
      browser = await chromium.launch({ channel: 'chrome', headless: true });
    } catch {
      try {
        browser = await chromium.launch({ headless: true });
      } catch {
        throw new Error(
          'Nenhum navegador disponível. Instale o Google Chrome ou rode: npx playwright install chromium'
        );
      }
    }

    const context = await browser.newContext({
      locale: 'pt-BR',
      timezoneId: 'America/Sao_Paulo',
      viewport: { width: 1400, height: 950 },
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    });
    await context.route('**/*', (route) => {
      const type = route.request().resourceType();
      if (type === 'image' || type === 'media' || type === 'font') return route.abort();
      return route.continue();
    });

    const page = await context.newPage();
    const url = `https://www.google.com/maps/search/${encodeURIComponent(searchTerm)}?hl=pt-BR&gl=br`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await acceptConsent(page);
    await page.waitForTimeout(1500);

    let singlePlace = page.url().includes('/maps/place/');
    let hasFeed = false;
    for (let attempt = 0; attempt < 18 && !singlePlace; attempt++) {
      hasFeed = (await page.locator('div[role="feed"]').count()) > 0;
      if (hasFeed) break;
      await page.waitForTimeout(700);
      singlePlace = page.url().includes('/maps/place/');
    }

    const links = [];

    if (singlePlace) {
      links.push(page.url());
    } else {
      const feed = page.locator('div[role="feed"]').first();
      if (!hasFeed) {
        const bodyText = await page.locator('body').innerText().catch(() => '');
        if (/nenhum resultado|no results/i.test(bodyText)) return [];
        throw new Error('O Google Maps não retornou resultados. Tente outro termo ou cidade.');
      }

      let stagnant = 0;
      for (let round = 0; round < 16 && links.length < limit; round++) {
        const before = links.length;
        const anchors = await page
          .locator('a[href*="/maps/place/"]')
          .evaluateAll((nodes) =>
            nodes.map((a) => ({ href: a.href, label: a.getAttribute('aria-label') || '' }))
          );
        for (const anchor of anchors) {
          const ftid = extractFtid(anchor.href);
          const duplicate = links.some((item) => (ftid ? item.ftid === ftid : item.href === anchor.href));
          if (duplicate) continue;
          links.push({ href: anchor.href, ftid, label: anchor.label });
        }
        onProgress({
          pct: Math.min(25, 6 + round * 2),
          message: `Carregando resultados... ${links.length} encontrado(s)`,
        });
        stagnant = links.length === before ? stagnant + 1 : 0;
        if (stagnant >= 3) break;
        await feed.evaluate((el) => el.scrollBy(0, el.clientHeight * 1.4)).catch(() => {});
        await page.waitForTimeout(1100);
      }
    }

    const limited = links.slice(0, limit);
    if (limited.length === 0) throw new Error('Nenhum lead encontrado para essa busca.');

    const found = [];
    for (let i = 0; i < limited.length; i++) {
      const item = limited[i];
      const target = typeof item === 'string' ? item : item.href;
      try {
        await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForSelector('h1', { timeout: 12000 });
        await page
          .waitForSelector(
            'button[data-item-id^="phone:tel:"], a[data-item-id="authority"], button[data-item-id="address"]',
            { timeout: 3500 }
          )
          .catch(() => {});
        await page.waitForTimeout(500);
        const details = await extractPlace(page);
        if (!details.name) throw new Error('Página sem nome');

        const ftid = extractFtid(page.url());
        const { lat, lng } = coordinatesFromUrl(page.url());
        found.push({
          externalId: ftid || item.ftid || null,
          name: cleanText(details.name),
          category: cleanText(details.category),
          phone: normalizePhone(cleanText(details.phone)),
          website: details.website || '',
          address: cleanText(details.address),
          rating: details.rating,
          reviews: details.reviews,
          mapsUrl: page.url(),
          lat,
          lng,
          source: 'google_maps',
        });
      } catch (error) {
        onProgress({
          pct: 10 + Math.round(((i + 1) / limited.length) * 80),
          message: `Aviso: não foi possível ler "${item.label || 'um resultado'}" (${error.message})`,
        });
        continue;
      }
      onProgress({
        pct: 10 + Math.round(((i + 1) / limited.length) * 80),
        message: `Lendo ficha ${i + 1}/${limited.length}: ${found[found.length - 1].name}`,
      });
    }

    return found;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}
