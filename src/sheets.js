import { createSign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, getSettings, hydrate } from './db.js';
import { ws } from './ws.js';

// No Cloudflare Workers não há caminho de arquivo (import.meta.url vazio).
const root = import.meta.url ? dirname(dirname(fileURLToPath(import.meta.url))) : "/onigiri";
const TOKEN_URL = process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const API_BASE = process.env.SHEETS_API_BASE || 'https://sheets.googleapis.com/v4/spreadsheets';
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const DEFAULT_CREDENTIALS = join(root, 'credentials', 'google-service-account.json');
const MAX_ROWS = 50000;

const SHEET_HEADER = [
  'ID',
  'Nome',
  'Categoria',
  'Telefone',
  'Site',
  'Endereço',
  'Avaliação',
  'Avaliações',
  'Status',
  'Valor',
  'Tags',
  'Follow-up',
  'Último contato',
  'Fonte',
  'Google Maps',
  'Criado em',
  'Atualizado em',
  'Observações',
];

const saveSetting = {
  run: (key, value) =>
    db.run(
      'INSERT INTO settings (workspace_id, key, value) VALUES (?, ?, ?) ON CONFLICT (workspace_id, key) DO UPDATE SET value = excluded.value',
      ws(),
      key,
      value
    ),
};
const deleteSetting = { run: (key) => db.run('DELETE FROM settings WHERE workspace_id = ? AND key = ?', ws(), key) };

let tokenCache = { key: '', value: '', expiresAt: 0 };
// uma sincronização por equipe
const running = new Map();
const timers = new Map();

function expandHome(value) {
  if (!value) return '';
  if (value.startsWith('~/')) return join(process.env.HOME || '', value.slice(2));
  return value;
}

export function credentialsPath(settings) {
  const configured = expandHome(String(settings.sheets_service_account || '').trim());
  if (!configured) return DEFAULT_CREDENTIALS;
  return isAbsolute(configured) ? configured : resolve(root, configured);
}

function readCredentials(file) {
  if (!existsSync(file)) {
    throw new Error(`Conta de serviço não encontrada em ${file}. Baixe o JSON no Google Cloud e salve nesse caminho.`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error('O arquivo da conta de serviço não é um JSON válido.');
  }
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error('O JSON não parece ser uma conta de serviço (faltam client_email/private_key).');
  }
  return parsed;
}

export function extractSpreadsheetId(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const match = raw.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return (match ? match[1] : raw).trim();
}

function base64url(input) {
  return Buffer.from(input).toString('base64').replace(/=+$/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function signedJwt(credentials) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(
    JSON.stringify({
      iss: credentials.client_email,
      scope: SCOPE,
      aud: TOKEN_URL,
      iat: now - 30,
      exp: now + 3600,
    })
  );
  const data = `${header}.${claims}`;
  const signer = createSign('RSA-SHA256');
  signer.update(data);
  signer.end();
  return `${data}.${base64url(signer.sign(credentials.private_key))}`;
}

async function accessToken(credentials, file) {
  if (tokenCache.key === file && tokenCache.value && Date.now() < tokenCache.expiresAt - 60000) {
    return tokenCache.value;
  }
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: signedJwt(credentials),
    }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) {
    throw new Error(
      body.error_description || body.error || 'Não foi possível autenticar na conta de serviço do Google.'
    );
  }
  tokenCache = { key: file, value: body.access_token, expiresAt: Date.now() + (body.expires_in || 3600) * 1000 };
  return tokenCache.value;
}

async function googleFetch(url, token, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text };
    }
  }
  if (!response.ok) {
    const message = body?.error?.message || body?.error_description || `Google Sheets respondeu ${response.status}.`;
    if (response.status === 403) {
      throw new Error(
        `${message} Confirme se a planilha foi compartilhada como Editor com o e-mail da conta de serviço.`
      );
    }
    if (response.status === 404) {
      throw new Error(`${message} Confira o link/ID da planilha e se a Google Sheets API está ativada.`);
    }
    throw new Error(message);
  }
  return body;
}

async function leadRows() {
  const leads = (await db.all('SELECT * FROM leads WHERE workspace_id = ? ORDER BY created_at ASC, id ASC LIMIT ?', ws(), MAX_ROWS)).map(hydrate);
  return [
    SHEET_HEADER,
    ...leads.map((lead) => [
      lead.id,
      lead.name,
      lead.category || '',
      lead.phone || '',
      lead.website || '',
      lead.address || '',
      lead.rating ?? '',
      lead.reviews ?? '',
      lead.status,
      Number(lead.value) || 0,
      lead.tags.join(', '),
      lead.follow_up_at || '',
      lead.last_contact_at || '',
      lead.source || '',
      lead.maps_url || '',
      lead.created_at || '',
      lead.updated_at || '',
      lead.notes || '',
    ]),
  ];
}

async function ensureTab(id, tab, token) {
  const meta = await googleFetch(`${API_BASE}/${id}?fields=sheets.properties.title`, token);
  const titles = (meta?.sheets || []).map((sheet) => sheet.properties?.title);
  if (titles.includes(tab)) return;
  await googleFetch(`${API_BASE}/${id}:batchUpdate`, token, {
    method: 'POST',
    body: JSON.stringify({ requests: [{ addSheet: { properties: { title: tab } } }] }),
  });
}

async function doSync() {
  const settings = await getSettings();
  const id = extractSpreadsheetId(settings.sheets_spreadsheet_id);
  if (!id) throw new Error('Informe o link ou o ID da planilha do Google Sheets.');
  const tab = String(settings.sheets_tab || 'Leads').trim() || 'Leads';
  const file = credentialsPath(settings);
  const credentials = readCredentials(file);
  const token = await accessToken(credentials, file);

  await ensureTab(id, tab, token);
  const rows = await leadRows();
  await googleFetch(`${API_BASE}/${id}/values/${encodeURIComponent(`${tab}!A1:Z${MAX_ROWS}`)}:clear`, token, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  await googleFetch(
    `${API_BASE}/${id}/values/${encodeURIComponent(`${tab}!A1`)}?valueInputOption=RAW`,
    token,
    { method: 'PUT', body: JSON.stringify({ values: rows }) }
  );

  const at = new Date().toISOString();
  await saveSetting.run('sheets_last_sync', at);
  await deleteSetting.run('sheets_last_error');
  return { rows: rows.length - 1, lastSyncAt: at };
}

export function syncNow() {
  const id = ws();
  if (running.has(id)) return running.get(id);
  const job = doSync()
    .catch(async (error) => {
      await saveSetting.run('sheets_last_error', error.message).catch(() => {});
      throw error;
    })
    .finally(() => running.delete(id));
  running.set(id, job);
  return job;
}

function isConfigured(settings) {
  return Boolean(extractSpreadsheetId(settings.sheets_spreadsheet_id)) && existsSync(credentialsPath(settings));
}

export async function scheduleSync() {
  if (process.env.VERCEL || process.env.ONIGIRI_CLOUD) return; // sem processo fixo na Vercel: o robô do Mac sincroniza
  const settings = await getSettings();
  if (settings.sheets_auto_sync !== '1' || !isConfigured(settings)) return;
  const id = ws();
  clearTimeout(timers.get(id));
  const timer = setTimeout(() => {
    syncNow().catch((error) => console.error('[sheets] falha na sincronização automática:', error.message));
  }, 3000);
  timer.unref?.();
  timers.set(id, timer);
}

export async function sheetsStatus() {
  const settings = await getSettings();
  const file = credentialsPath(settings);
  const id = extractSpreadsheetId(settings.sheets_spreadsheet_id);
  return {
    spreadsheetId: id,
    spreadsheetUrl: id ? `https://docs.google.com/spreadsheets/d/${id}/edit` : '',
    tab: String(settings.sheets_tab || 'Leads').trim() || 'Leads',
    autoSync: settings.sheets_auto_sync === '1',
    credentialsPath: file,
    hasCredentials: existsSync(file),
    configured: isConfigured(settings),
    leadCount: (await db.get('SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ?', ws())).n,
    lastSyncAt: settings.sheets_last_sync || '',
    lastError: settings.sheets_last_error || '',
    syncing: running.has(ws()),
  };
}
