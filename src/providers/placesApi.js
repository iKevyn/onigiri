import { cleanText, normalizePhone } from '../utils.js';

const ENDPOINT = 'https://places.googleapis.com/v1/places:searchText';
const FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.nationalPhoneNumber',
  'places.internationalPhoneNumber',
  'places.websiteUri',
  'places.rating',
  'places.userRatingCount',
  'places.primaryTypeDisplayName',
  'places.googleMapsUri',
  'places.location',
  'places.businessStatus',
  'nextPageToken',
].join(',');

export async function collectViaPlacesApi({ query, location, limit, apiKey, onProgress = () => {} }) {
  if (!apiKey) throw new Error('Chave da Google Places API não configurada.');

  const textQuery = [query, location].filter(Boolean).join(' em ');
  const found = [];
  const seen = new Set();
  let pageToken = null;
  let page = 0;

  onProgress({ pct: 8, message: `Consultando Google Places: "${textQuery}"` });

  while (found.length < limit && page < 5) {
    page++;
    const body = {
      textQuery,
      languageCode: 'pt-BR',
      regionCode: 'BR',
      pageSize: Math.min(20, limit - found.length),
    };
    if (pageToken) body.pageToken = pageToken;

    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': FIELD_MASK,
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      let detail = '';
      try {
        const err = await response.json();
        detail = err?.error?.message || JSON.stringify(err);
      } catch {
        detail = await response.text();
      }
      throw new Error(`Google Places respondeu ${response.status}: ${detail || response.statusText}`);
    }

    const data = await response.json();
    const places = data.places || [];
    for (const place of places) {
      if (found.length >= limit) break;
      if (!place?.id || seen.has(place.id)) continue;
      seen.add(place.id);
      found.push({
        externalId: place.id,
        name: cleanText(place.displayName?.text),
        category: cleanText(place.primaryTypeDisplayName?.text),
        phone: normalizePhone(place.internationalPhoneNumber || place.nationalPhoneNumber),
        website: place.websiteUri || '',
        address: cleanText(place.formattedAddress),
        rating: place.rating ?? null,
        reviews: place.userRatingCount ?? null,
        mapsUrl: place.googleMapsUri || '',
        lat: place.location?.latitude ?? null,
        lng: place.location?.longitude ?? null,
        source: 'google_places',
      });
    }

    onProgress({
      pct: Math.min(90, 20 + found.length * 3),
      message: `${found.length} lead(s) encontrado(s) na página ${page}...`,
    });

    pageToken = data.nextPageToken || null;
    if (!pageToken || places.length === 0) break;
  }

  return found;
}
