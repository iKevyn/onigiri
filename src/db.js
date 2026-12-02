import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeDomain, normalizeEmail, normalizePhone, parseJson, slug } from './utils.js';
import { isChain, opportunityScore } from '../public/opportunity.js';
import { profileKey } from '../public/profiles.js';
import { CLOUD, db } from './pg.js';
import { GLOBAL_WS, ws, wsOrNull } from './ws.js';

export { db };

// No Cloudflare Workers não há caminho de arquivo (import.meta.url vazio).
const root = import.meta.url ? dirname(dirname(fileURLToPath(import.meta.url))) : "/onigiri";
// Na Vercel só /tmp é gravável; no Mac continua em ./data (mídia, sessão do WhatsApp, modelos).
export const dataDir = process.env.ONIGIRI_DATA_DIR || (CLOUD ? '/tmp/onigiri-data' : join(root, 'data'));
mkdirSync(dataDir, { recursive: true, mode: 0o700 });

export const isCloud = CLOUD;

const defaults = {
  google_places_api_key: '',
  serper_api_key: '',
  brave_api_key: '',
  default_provider: 'auto',
  default_location: '',
  whatsapp_template:
    'Olá, {{nome}}! Encontrei seu perfil no Google e queria conversar sobre uma parceria. Podemos falar?',
  collect_limit: '20',
  sheets_spreadsheet_id: '',
  sheets_tab: 'Leads',
  sheets_service_account: '',
  sheets_auto_sync: '0',

  // Automação legada (primeiro contato)
  auto_enabled: '0',
  auto_dry_run: '1',
  auto_daily_limit: '5',
  auto_min_delay: '90',
  auto_max_delay: '180',
  auto_window_start: '09:00',
  auto_window_end: '18:00',
  auto_weekdays_only: '1',
  auto_max_errors: '3',
  auto_next_at: '',
  auto_paused_reason: '',
  // Vazio = usa DEFAULT_TEMPLATES de public/opportunity.js
  auto_template: '',
  auto_template_none: '',
  auto_template_weak: '',
  // por perfil (trafego/criativo); dev usa as três acima
  auto_template_trafego_none: '',
  auto_template_trafego_weak: '',
  auto_template_trafego_site: '',
  auto_template_criativo_none: '',
  auto_template_criativo_weak: '',
  auto_template_criativo_site: '',

  // Identidade e oferta
  setup_completed: '0',
  // o que a equipe vende: dev | trafego | criativo (public/profiles.js)
  perfil: 'dev',
  agency_name: '',
  owner_name: '',
  offer_summary: '',
  price_range: '',
  case_studies: '',
  niche: '',
  city: '',
  region: '',
  landing_page_url: '',
  calendar_url: '',
  calendar_provider: 'calcom',
  calendar_ics_url: '',

  // WhatsApp
  whatsapp_mode: 'web',
  whatsapp_number: '',

  // E-mail
  email_from_name: '',
  email_from: '',
  smtp_host: '',
  smtp_port: '587',
  smtp_secure: '0',
  smtp_user: '',
  smtp_pass: '',
  imap_host: '',
  imap_port: '993',
  imap_secure: '1',
  imap_user: '',
  imap_pass: '',

  // Alertas e IA
  telegram_bot_token: '',
  telegram_chat_id: '',
  llm_mode: 'rules',
  llm_model: 'qwen2.5:7b',
  ollama_url: 'http://127.0.0.1:11434',
  openrouter_api_key: '',
  llm_personalize: '0',
  pagespeed_api_key: '',
  pagespeed_enabled: '1',

  // Motor do autopilot
  autopilot_enabled: '0',
  autopilot_dry_run: '1',
  autopilot_kill: '0',
  autopilot_whatsapp_daily_limit: '12',
  autopilot_email_daily_limit: '20',
  autopilot_email_warmup_start: '',
  autopilot_window_start: '09:00',
  autopilot_window_end: '17:30',
  autopilot_weekdays_only: '1',
  autopilot_min_delay_seconds: '120',
  autopilot_max_delay_seconds: '300',
  autopilot_per_lead_hours: '20',
  autopilot_max_errors: '3',
  autopilot_paused_reason: '',
  autopilot_started_at: '',
  worker_heartbeat_at: '',
  // Robô do Mac (fase 2): batimento + estado publicado para o painel
  robot_heartbeat_at: '',
  robot_state: '{}',
  worker_id: '',
  last_whatsapp_poll_at: '',
  last_email_poll_at: '',
  last_calendar_poll_at: '',
  last_backup_at: '',
  last_report_at: '',

  // LGPD
  lgpd_controller: '',
  privacy_url: '',
  deletion_email: '',
  consent_basis: 'legitimo_interesse',
};

// Chaves da plataforma (não de uma equipe): ficam na "equipe" 0.
export const GLOBAL_KEYS = new Set(['robot_state', 'robot_heartbeat_at', 'ollama_url', 'llm_mode', 'llm_model']);

/**
 * Configurações da equipe atual. Valores da equipe 0 (globais) valem como padrão; as chaves de API
 * gravadas na 0 servem para todas as equipes que não tiverem a própria.
 */
export async function getSettings() {
  const id = wsOrNull();
  const rows = await db.all(
    'SELECT workspace_id, key, value FROM settings WHERE workspace_id IN (?, ?) ORDER BY workspace_id',
    GLOBAL_WS,
    id || GLOBAL_WS
  );
  const out = { ...defaults };
  for (const row of rows) {
    if (row.workspace_id !== GLOBAL_WS && GLOBAL_KEYS.has(row.key)) continue;
    if (row.workspace_id === GLOBAL_WS && !GLOBAL_KEYS.has(row.key) && row.value === '') continue;
    out[row.key] = row.value;
  }
  return out;
}

export async function setSettings(patch) {
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in defaults)) continue;
    const target = GLOBAL_KEYS.has(key) ? GLOBAL_WS : ws();
    await db.run(
      'INSERT INTO settings (workspace_id, key, value) VALUES (?, ?, ?) ON CONFLICT (workspace_id, key) DO UPDATE SET value = excluded.value',
      target,
      key,
      value == null ? '' : String(value)
    );
  }
  return getSettings();
}

export async function schemaVersion() {
  return (await db.get('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations'))?.v || 0;
}

export async function publicSettings() {
  const s = await getSettings();
  return {
    // legado
    hasPlacesKey: Boolean(s.google_places_api_key),
    hasSerperKey: Boolean(s.serper_api_key),
    hasBraveKey: Boolean(s.brave_api_key),
    defaultProvider: s.default_provider || 'auto',
    defaultLocation: s.default_location || '',
    whatsappTemplate: s.whatsapp_template || '',
    collectLimit: Number(s.collect_limit) || 20,
    sheetsSpreadsheetId: s.sheets_spreadsheet_id || '',
    sheetsTab: s.sheets_tab || 'Leads',
    sheetsServiceAccount: s.sheets_service_account || '',
    sheetsAutoSync: s.sheets_auto_sync === '1',

    // identidade e oferta
    perfil: profileKey(s.perfil),
    waSoLeads: s.wa_so_leads === '1',
    setupCompleted: s.setup_completed === '1',
    agencyName: s.agency_name || '',
    ownerName: s.owner_name || '',
    offerSummary: s.offer_summary || '',
    priceRange: s.price_range || '',
    caseStudies: s.case_studies || '',
    niche: s.niche || '',
    city: s.city || '',
    region: s.region || '',
    landingPageUrl: s.landing_page_url || '',
    calendarUrl: s.calendar_url || '',
    calendarProvider: s.calendar_provider || 'calcom',
    calendarIcsConfigured: Boolean(s.calendar_ics_url),

    // canais
    whatsappMode: s.whatsapp_mode || 'web',
    whatsappNumber: s.whatsapp_number || '',
    emailFromName: s.email_from_name || '',
    emailFrom: s.email_from || '',
    smtpHost: s.smtp_host || '',
    smtpPort: Number(s.smtp_port) || 587,
    smtpSecure: s.smtp_secure === '1',
    smtpUser: s.smtp_user || '',
    hasSmtpPass: Boolean(s.smtp_pass),
    imapHost: s.imap_host || '',
    imapPort: Number(s.imap_port) || 993,
    imapSecure: s.imap_secure === '1',
    imapUser: s.imap_user || '',
    hasImapPass: Boolean(s.imap_pass),
    telegramEnabled: Boolean(s.telegram_bot_token && s.telegram_chat_id),

    // IA e enriquecimento
    llmMode: s.llm_mode || 'rules',
    llmModel: s.llm_model || 'qwen2.5:7b',
    ollamaUrl: s.ollama_url || 'http://127.0.0.1:11434',
    llmPersonalize: s.llm_personalize === '1',
    hasOpenrouterKey: Boolean(s.openrouter_api_key),
    pagespeedEnabled: s.pagespeed_enabled === '1',
    hasPagespeedKey: Boolean(s.pagespeed_api_key),

    // motor
    autopilotEnabled: s.autopilot_enabled === '1',
    autopilotDryRun: s.autopilot_dry_run === '1',
    autopilotKill: s.autopilot_kill === '1',
    autopilotPausedReason: s.autopilot_paused_reason || '',
    dailyWhatsappLimit: Number(s.autopilot_whatsapp_daily_limit) || 12,
    dailyEmailLimit: Number(s.autopilot_email_daily_limit) || 20,
    windowStart: s.autopilot_window_start || '09:00',
    windowEnd: s.autopilot_window_end || '17:30',
    weekdaysOnly: s.autopilot_weekdays_only === '1',
    minDelaySeconds: Number(s.autopilot_min_delay_seconds) || 120,
    maxDelaySeconds: Number(s.autopilot_max_delay_seconds) || 300,
    perLeadHours: Number(s.autopilot_per_lead_hours) || 20,
    maxErrors: Number(s.autopilot_max_errors) || 3,
    autopilotStartedAt: s.autopilot_started_at || '',
    workerHeartbeatAt: s.worker_heartbeat_at || '',
    lastBackupAt: s.last_backup_at || '',
    lastReportAt: s.last_report_at || '',

    // LGPD
    lgpdController: s.lgpd_controller || '',
    privacyUrl: s.privacy_url || '',
    deletionEmail: s.deletion_email || '',
    consentBasis: s.consent_basis || 'legitimo_interesse',

    schemaVersion: await schemaVersion(),
  };
}

export function placeKeyFor(lead) {
  if (lead.externalId) return `g:${lead.externalId}`;
  const phone = normalizePhone(lead.phone);
  if (phone.length >= 10) return `p:${phone}`;
  return `n:${slug(lead.name)}|${slug(lead.address)}`;
}

function parseTags(value) {
  if (Array.isArray(value)) return value.filter(Boolean).map((t) => String(t).trim()).filter(Boolean);
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function hydrate(row) {
  if (!row) return null;
  return { ...row, tags: parseTags(row.tags) };
}

export async function addActivity(leadId, type, content, createdAt = new Date().toISOString(), conn = db) {
  if (!content) return null;
  return conn.run(
    'INSERT INTO activities (lead_id, type, content, created_at) VALUES (?, ?, ?, ?)',
    leadId,
    type,
    content,
    createdAt
  );
}

export async function upsertCollectedLeads(leads) {
  const wsId = ws();
  const now = new Date().toISOString();
  let created = 0;
  let updated = 0;
  const ids = new Set();
  await db.tx(async (t) => {
    for (const lead of leads) {
      if (!lead?.name) continue;
      const key = placeKeyFor(lead);
      const phone = normalizePhone(lead.phone || lead.whatsapp);
      const domain = normalizeDomain(lead.website);
      const email = normalizeEmail(lead.email);

      let existing = await t.get('SELECT * FROM leads WHERE workspace_id = ? AND place_key = ?', wsId, key);
      if (!existing && phone) {
        existing = await t.get(
          "SELECT * FROM leads WHERE workspace_id = ? AND ((phone = ? AND phone IS NOT NULL AND phone <> '') OR (whatsapp = ? AND whatsapp IS NOT NULL AND whatsapp <> '')) LIMIT 1",
          wsId,
          phone,
          phone
        );
      }
      if (!existing && domain) {
        existing = await t.get("SELECT * FROM leads WHERE workspace_id = ? AND domain = ? AND domain IS NOT NULL AND domain <> '' LIMIT 1", wsId, domain);
      }

      if (existing) {
        await t.run(
          `UPDATE leads SET
            name = ?, category = COALESCE(?, category), phone = COALESCE(?, phone),
            website = COALESCE(?, website), address = COALESCE(?, address),
            rating = COALESCE(?, rating), reviews = COALESCE(?, reviews),
            maps_url = COALESCE(?, maps_url), lat = COALESCE(?, lat), lng = COALESCE(?, lng),
            domain = COALESCE(?, domain), city = COALESCE(?, city), state = COALESCE(?, state),
            email = COALESCE(?, email), whatsapp = COALESCE(?, whatsapp),
            updated_at = ?
          WHERE id = ?`,
          lead.name,
          lead.category || null,
          phone || null,
          lead.website || null,
          lead.address || null,
          lead.rating ?? null,
          lead.reviews ?? null,
          lead.mapsUrl || null,
          lead.lat ?? null,
          lead.lng ?? null,
          domain || null,
          lead.city || null,
          lead.state || null,
          email || null,
          phone || null,
          now,
          existing.id
        );
        ids.add(existing.id);
        updated++;
      } else {
        const info = await t.run(
          `INSERT INTO leads
            (workspace_id, place_key, name, category, phone, website, address, rating, reviews, maps_url, lat, lng,
             domain, city, state, email, whatsapp, source, status, stage, value, tags, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'novo', 'novo', 0, '[]', ?, ?)`,
          wsId,
          key,
          lead.name,
          lead.category || null,
          phone || null,
          lead.website || null,
          lead.address || null,
          lead.rating ?? null,
          lead.reviews ?? null,
          lead.mapsUrl || null,
          lead.lat ?? null,
          lead.lng ?? null,
          domain || null,
          lead.city || null,
          lead.state || null,
          email || null,
          phone || null,
          lead.source || 'google_maps',
          now,
          now
        );
        const id = Number(info.lastInsertRowid);
        ids.add(id);
        await addActivity(id, 'sistema', 'Lead coletado automaticamente.', now, t);
        created++;
      }
    }
  });
  return { created, updated, ids: [...ids] };
}

/** Lead da equipe atual (null se não existir ou for de outra equipe). */
export async function getLead(id) {
  const lead = hydrate(await db.get('SELECT * FROM leads WHERE id = ? AND workspace_id = ?', Number(id) || 0, ws()));
  if (!lead) return null;
  const [activities, findings, messages, conversation, enrollment, meetings, company, contact] = await Promise.all([
    db.all('SELECT * FROM activities WHERE lead_id = ? ORDER BY created_at DESC, id DESC', id),
    db.all('SELECT * FROM enrichment_findings WHERE lead_id = ? ORDER BY id DESC', id),
    db.all('SELECT * FROM messages WHERE lead_id = ? ORDER BY created_at DESC, id DESC LIMIT 120', id),
    db.get('SELECT * FROM conversations WHERE lead_id = ? ORDER BY updated_at DESC LIMIT 1', id),
    db.get(
      `SELECT e.*, s.name AS sequence_name
       FROM enrollments e JOIN sequences s ON s.id = e.sequence_id
       WHERE e.lead_id = ? ORDER BY e.updated_at DESC LIMIT 1`,
      id
    ),
    db.all('SELECT * FROM meetings WHERE lead_id = ? ORDER BY starts_at DESC LIMIT 10', id),
    lead.company_id ? db.get('SELECT * FROM companies WHERE id = ?', lead.company_id) : null,
    lead.contact_id ? db.get('SELECT * FROM contacts WHERE id = ?', lead.contact_id) : null,
  ]);
  lead.activities = activities;
  lead.scoreReasons = parseJson(lead.score_reasons, []);
  lead.findings = findings.map((finding) => ({ ...finding, value: parseJson(finding.value_json, {}) }));
  lead.messages = messages.map((message) => ({ ...message, meta: parseJson(message.meta, {}) }));
  lead.conversation = conversation || null;
  lead.enrollment = enrollment || null;
  lead.meetings = meetings;
  lead.company = company || null;
  lead.contact = contact || null;
  return lead;
}

export async function listTags() {
  const rows = await db.all('SELECT tags FROM leads WHERE workspace_id = ?', ws());
  const tags = new Set();
  for (const row of rows) for (const tag of parseTags(row.tags)) tags.add(tag);
  return [...tags].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

// "Hoje" no fuso de São Paulo, no mesmo formato das datas gravadas (YYYY-MM-DD).
export const TODAY_SP = "to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD')";
// Data (YYYY-MM-DD) de uma coluna TEXT: carimbos ISO com fuso (…Z) viram data de São Paulo;
// datas puras do <input type="date"> (follow_up_at) ficam como estão.
export const dateSp = (col) =>
  `(CASE WHEN ${col} ~ '(Z|[+-][0-9]{2}:?[0-9]{2})$' THEN to_char((${col})::timestamptz AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') ELSE substr(${col}, 1, 10) END)`;

const AUTOMATION_QUEUE_WHERE = `
  workspace_id = ?
  AND status = 'novo'
  AND opt_out = 0
  AND auto_sent_at IS NULL
  AND auto_error IS NULL
  AND phone IS NOT NULL AND phone <> ''
  AND tags NOT LIKE '%"opt-out"%'
  AND tags NOT LIKE '%"não contatar"%'
  AND tags NOT LIKE '%"nao contatar"%'
`;

export async function automationQueue() {
  const perfil = (await getSettings()).perfil;
  return (await db.all(`SELECT * FROM leads WHERE ${AUTOMATION_QUEUE_WHERE} ORDER BY created_at ASC, id ASC`, ws()))
    .map(hydrate)
    .filter((lead) => !isChain(lead.name))
    .sort((a, b) => opportunityScore(b, perfil) - opportunityScore(a, perfil));
}

export async function automationQueueCount() {
  return (await automationQueue()).length;
}

export async function automationSentToday() {
  return (
    await db.get(
      `SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ? AND auto_sent_at IS NOT NULL AND auto_sent_at <> '' AND ${dateSp('auto_sent_at')} = ${TODAY_SP}`,
      ws()
    )
  ).n;
}

/** Guarda a mudança de status para as Métricas. Nunca derruba o fluxo (ex.: antes da migração). */
export async function logStatus(leadId, from, to, by = null, at = new Date().toISOString(), conn = db) {
  if (!to || from === to) return;
  try {
    await conn.run(
      `INSERT INTO lead_status_events (workspace_id, lead_id, from_status, to_status, by_user, created_at)
       SELECT workspace_id, id, ?, ?, ?, ? FROM leads WHERE id = ?`,
      from || null,
      to,
      by,
      at,
      leadId
    );
  } catch (error) {
    console.warn('[metricas] evento de status não salvo:', error.message);
  }
}

export async function markAutomationSent(id, at) {
  await db.run(
    `UPDATE leads SET auto_sent_at = ?, auto_attempts = auto_attempts + 1,
       status = 'contatado', last_contact_at = ?, updated_at = ?, auto_error = NULL
     WHERE id = ?`,
    at,
    at,
    at,
    id
  );
  await logStatus(id, 'novo', 'contatado', 'robo', at);
}

export async function markAutomationError(id, message) {
  await db.run(
    'UPDATE leads SET auto_error = ?, auto_attempts = auto_attempts + 1, updated_at = ? WHERE id = ?',
    String(message || 'Erro no envio').slice(0, 400),
    new Date().toISOString(),
    id
  );
}

export async function clearAutomationError(id) {
  return (
    await db.run(
      'UPDATE leads SET auto_error = NULL, updated_at = ? WHERE id = ? AND workspace_id = ? AND auto_sent_at IS NULL',
      new Date().toISOString(),
      id,
      ws()
    )
  ).changes;
}
