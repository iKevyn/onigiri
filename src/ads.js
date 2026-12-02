// Quem anuncia: rastros de Pixel da Meta, Google Ads e TikTok no código (ou nos arquivos carregados) do site.
// Quem paga tráfego tem verba, e site lento/quebrado = dinheiro do anúncio indo embora.
const RULES = [
  // Shopify carrega os pixels pelo "web pixels manager": só sobra a configuração (pixel_id / pixelCode) no HTML
  ['Meta', /connect\.facebook\.net\/[^"' ]*fbevents|fbq\(\s*['"]init|pixel_id\\*"\s*:\s*\\*"\d{10,}/i],
  ['Google', /googleadservices\.com|googleads\.g\.doubleclick\.net|['"\/=]AW-\d{6,}/],
  ['TikTok', /analytics\.tiktok\.com|ttq\.load\(|pixelCode\\*"\s*:\s*\\*"[A-Z0-9]{15,}/i],
];

/** Lista das plataformas de anúncio encontradas no texto (HTML e/ou URLs carregadas). */
export function detectAds(haystack = '') {
  return RULES.filter(([, re]) => re.test(haystack)).map(([name]) => name);
}

export const ADS_TAG = 'anuncia';
