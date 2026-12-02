import { db, addActivity, getSettings } from './db.js';
import {
  normalizeCnpj,
  normalizeDomain,
  normalizeEmail,
  normalizePhone,
  parseJson,
} from './utils.js';

export const nowIso = () => new Date().toISOString();

export const STAGES = [
  'novo',
  'enriquecido',
  'qualificado',
  'abordado',
  'respondeu',
  'interessado',
  'reuniao_agendada',
  'proposta',
  'ganho',
  'perdido',
  'descartado',
  'nutricao',
];

export const STAGE_LABELS = {
  novo: 'Novo',
  enriquecido: 'Enriquecido',
  qualificado: 'Qualificado',
  abordado: 'Abordado',
  respondeu: 'Respondeu',
  interessado: 'Interessado',
  reuniao_agendada: 'Reunião agendada',
  proposta: 'Proposta',
  ganho: 'Ganho',
  perdido: 'Perdido',
  descartado: 'Descartado',
  nutricao: 'Nutrição',
};

const LEGACY_STATUS = {
  novo: 'novo',
  enriquecido: 'novo',
  qualificado: 'novo',
  abordado: 'contatado',
  respondeu: 'contatado',
  interessado: 'negociacao',
  reuniao_agendada: 'negociacao',
  proposta: 'negociacao',
  ganho: 'ganho',
  perdido: 'perdido',
  descartado: 'perdido',
  nutricao: 'novo',
};

export function legacyStatusFor(stage) {
  return LEGACY_STATUS[stage] || 'novo';
}

export function emitEvent({ leadId, type, fromStage = null, toStage = null, source = 'system', reason = '', payload = {} }) {
  return db
    .prepare(
      `INSERT INTO events (lead_id, type, from_stage, to_stage, source, reason, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(leadId || null, type, fromStage, toStage, source, reason, JSON.stringify(payload), nowIso());
}

export function setStage(leadId, stage, { reason = '', source = 'system', activity = true } = {}) {
  if (!STAGES.includes(stage)) throw new Error(`Estágio inválido: ${stage}`);
  const lead = db.prepare('SELECT id, stage, status FROM leads WHERE id = ?').get(leadId);
  if (!lead) return null;
  const fromStage = lead.stage || 'novo';
  if (fromStage === stage) return lead;
  const now = nowIso();
  const status = legacyStatusFor(stage);
  db.prepare('UPDATE leads SET stage = ?, status = ?, stage_reason = ?, updated_at = ? WHERE id = ?').run(
    stage,
    status,
    reason || null,
    now,
    leadId
  );
  emitEvent({ leadId, type: 'stage_change', fromStage, toStage: stage, source, reason });
  if (activity) {
    addActivity(
      leadId,
      'sistema',
      `Estágio alterado de "${STAGE_LABELS[fromStage] || fromStage}" para "${STAGE_LABELS[stage] || stage}".${
        reason ? ` ${reason}` : ''
      }`,
      now
    );
  }
  return { ...lead, stage, status };
}

export function setLeadStatus(leadId, status, reason = '') {
  const map = {
    novo: 'novo',
    contatado: 'abordado',
    negociacao: 'interessado',
    ganho: 'ganho',
    perdido: 'perdido',
  };
  return setStage(leadId, map[status] || 'novo', { reason, source: 'manual' });
}

export function addSuppression(value, { kind = 'contact', reason = 'opt_out' } = {}) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return;
  db.prepare(
    'INSERT INTO suppression_list (value, kind, reason, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(value) DO UPDATE SET reason = excluded.reason'
  ).run(normalized, kind, reason, nowIso());
}

export function isSuppressed(...values) {
  for (const value of values.filter(Boolean)) {
    const normalized = String(value).trim().toLowerCase();
    const row = db.prepare('SELECT id FROM suppression_list WHERE value = ?').get(normalized);
    if (row) return true;
    if (normalized.replace(/\D/g, '').length >= 10) {
      const phone = normalizePhone(normalized);
      if (db.prepare('SELECT id FROM suppression_list WHERE value = ?').get(phone)) return true;
    }
  }
  return false;
}

export function findLeadByPhone(phone) {
  const normalized = normalizePhone(phone);
  if (!normalized) return null;
  return (
    db
      .prepare(
        `SELECT * FROM leads
         WHERE phone = ? OR whatsapp = ? OR replace(replace(phone,'+',''),' ','') = ?
         ORDER BY id DESC LIMIT 1`
      )
      .get(normalized, normalized, normalized) || null
  );
}

export function findLeadByEmail(email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  return db.prepare('SELECT * FROM leads WHERE lower(email) = ? ORDER BY id DESC LIMIT 1').get(normalized) || null;
}

export function ensureLeadForInbound({ phone, email, name, channel }) {
  const existing = findLeadByPhone(phone) || findLeadByEmail(email);
  if (existing) return existing;
  const normalizedPhone = normalizePhone(phone);
  const normalizedEmail = normalizeEmail(email);
  const key = normalizedPhone
    ? `p:${normalizedPhone}`
    : normalizedEmail
      ? `e:${normalizedEmail}`
      : `i:${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = nowIso();
  const displayName = String(name || '').trim() || normalizedPhone || normalizedEmail || 'Contato inbound';
  const info = db
    .prepare(
      `INSERT INTO leads
         (place_key, name, phone, whatsapp, email, source, status, stage, value, tags, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'contatado', 'respondeu', 0, '[]', ?, ?, ?)`
    )
    .run(
      key,
      displayName,
      normalizedPhone || null,
      normalizedPhone || null,
      normalizedEmail || null,
      channel === 'email' ? 'email_inbound' : 'whatsapp_inbound',
      `Contato inbound por ${channel}.`,
      now,
      now
    );
  const id = Number(info.lastInsertRowid);
  addActivity(id, 'sistema', `Contato inbound recebido por ${channel}.`, now);
  emitEvent({ leadId: id, type: 'inbound_created', toStage: 'respondeu', source: 'system' });
  return db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
}

export function upsertCompanyContact(leadId, data = {}) {
  const lead = db.prepare('SELECT * FROM leads WHERE id = ?').get(leadId);
  if (!lead) return { company: null, contact: null };
  const now = nowIso();
  const domain = normalizeDomain(data.domain || data.website || lead.domain || lead.website);
  const cnpj = normalizeCnpj(data.cnpj || lead.cnpj);
  const email = normalizeEmail(data.email || lead.email);
  const phone = normalizePhone(data.phone || lead.phone || lead.whatsapp);

  let company = null;
  if (lead.company_id) company = db.prepare('SELECT * FROM companies WHERE id = ?').get(lead.company_id);
  if (!company && domain) company = db.prepare('SELECT * FROM companies WHERE domain = ?').get(domain);
  if (!company && cnpj) company = db.prepare('SELECT * FROM companies WHERE cnpj = ?').get(cnpj);
  if (!company) {
    const info = db
      .prepare(
        `INSERT INTO companies
           (name, domain, cnpj, website, phone, email, address, city, state, category, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        data.companyName || data.name || lead.name,
        domain || null,
        cnpj || null,
        data.website || lead.website || null,
        phone || null,
        email || null,
        data.address || lead.address || null,
        data.city || lead.city || null,
        data.state || lead.state || null,
        data.category || lead.category || null,
        data.source || lead.source || 'manual',
        now,
        now
      );
    company = db.prepare('SELECT * FROM companies WHERE id = ?').get(Number(info.lastInsertRowid));
  } else {
    db.prepare(
      `UPDATE companies SET
         name = COALESCE(?, name), domain = COALESCE(?, domain), cnpj = COALESCE(?, cnpj),
         website = COALESCE(?, website), phone = COALESCE(?, phone), email = COALESCE(?, email),
         address = COALESCE(?, address), city = COALESCE(?, city), state = COALESCE(?, state),
         category = COALESCE(?, category), updated_at = ?
       WHERE id = ?`
    ).run(
      data.companyName || data.name || null,
      domain || null,
      cnpj || null,
      data.website || null,
      phone || null,
      email || null,
      data.address || null,
      data.city || null,
      data.state || null,
      data.category || null,
      now,
      company.id
    );
  }

  let contact = null;
  if (lead.contact_id) contact = db.prepare('SELECT * FROM contacts WHERE id = ?').get(lead.contact_id);
  if (!contact && phone) contact = db.prepare('SELECT * FROM contacts WHERE phone = ?').get(phone);
  if (!contact && email) contact = db.prepare('SELECT * FROM contacts WHERE email = ?').get(email);
  if (!contact) {
    const info = db
      .prepare(
        `INSERT INTO contacts
           (company_id, lead_id, name, role, phone, email, whatsapp, instagram, linkedin,
            is_decision_maker, source, consent_basis, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        company.id,
        leadId,
        data.contactName || lead.name,
        data.role || null,
        phone || null,
        email || null,
        phone || null,
        data.instagram || lead.instagram || null,
        data.linkedin || lead.linkedin || null,
        data.isDecisionMaker ? 1 : 0,
        data.source || lead.source || 'manual',
        data.consentBasis || lead.consent_basis || 'legitimo_interesse',
        now,
        now
      );
    contact = db.prepare('SELECT * FROM contacts WHERE id = ?').get(Number(info.lastInsertRowid));
  } else {
    db.prepare(
      `UPDATE contacts SET
         company_id = COALESCE(?, company_id), lead_id = COALESCE(?, lead_id),
         name = COALESCE(?, name), role = COALESCE(?, role), phone = COALESCE(?, phone),
         email = COALESCE(?, email), whatsapp = COALESCE(?, whatsapp),
         instagram = COALESCE(?, instagram), linkedin = COALESCE(?, linkedin),
         is_decision_maker = CASE WHEN ? = 1 THEN 1 ELSE is_decision_maker END,
         updated_at = ?
       WHERE id = ?`
    ).run(
      company.id,
      leadId,
      data.contactName || null,
      data.role || null,
      phone || null,
      email || null,
      phone || null,
      data.instagram || null,
      data.linkedin || null,
      data.isDecisionMaker ? 1 : 0,
      now,
      contact.id
    );
  }

  db.prepare('UPDATE leads SET company_id = ?, contact_id = ?, updated_at = ? WHERE id = ?').run(
    company.id,
    contact.id,
    now,
    leadId
  );
  return { company, contact };
}

export function logRun({ jobId = null, kind, status = 'running', summary = '', error = null, startedAt = nowIso() }) {
  const info = db
    .prepare('INSERT INTO runs (job_id, kind, status, summary, error, started_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(jobId, kind, status, summary, error, startedAt);
  return Number(info.lastInsertRowid);
}

export function finishRun(id, { status = 'done', summary = '', error = null } = {}) {
  db.prepare('UPDATE runs SET status = ?, summary = ?, error = ?, finished_at = ? WHERE id = ?').run(
    status,
    summary,
    error,
    nowIso(),
    id
  );
}

export function audit(actor, action, entity, entityId, detail = {}) {
  db.prepare(
    'INSERT INTO audit_log (actor, action, entity, entity_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(actor || 'system', action, entity || null, entityId == null ? null : String(entityId), JSON.stringify(detail), nowIso());
}

export function getActiveIcp() {
  return db.prepare('SELECT * FROM icp_profiles WHERE active = 1 ORDER BY id LIMIT 1').get() || null;
}

export function getDefaultSequence() {
  return db.prepare("SELECT * FROM sequences WHERE status = 'active' ORDER BY id LIMIT 1").get() || null;
}

export function findCampaignForLead(lead) {
  if (lead.campaign_id) return db.prepare('SELECT * FROM campaigns WHERE id = ?').get(lead.campaign_id) || null;
  return db.prepare("SELECT * FROM campaigns WHERE status = 'active' ORDER BY id LIMIT 1").get() || null;
}

export function parseSettingJson(key, fallback = {}) {
  return parseJson(getSettings()[key], fallback);
}
