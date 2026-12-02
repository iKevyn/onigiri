// Primeiro contato automático pelo WhatsApp oficial.
// Painel: lê/salva regras e mostra o status (que o robô publica no banco).
// Robô: roda o ciclo (tick) e os envios — ver src/robot.js.
import {
  addActivity,
  automationQueue,
  automationSentToday,
  clearAutomationError,
  db,
  getSettings,
  markAutomationError,
  markAutomationSent,
  setSettings,
} from './db.js';
import { addMessage } from './ai.js';
import { emailAlongside } from './email.js';
import { robotState } from './tasks.js';
import { leadOpportunity, renderOutreach } from '../public/opportunity.js';
import { PROFILE_TEMPLATES, profileKey, templateKeys } from '../public/profiles.js';

/* ---------------- Compartilhado ---------------- */

// Mensagens de abertura da equipe, de acordo com o perfil (o que ela vende).
export function outreachTemplates(settings) {
  const perfil = profileKey(settings.perfil);
  const keys = templateKeys(perfil);
  const out = {};
  for (const slot of ['none', 'weak', 'site']) out[slot] = settings[keys[slot]] || PROFILE_TEMPLATES[perfil][slot];
  return out;
}

export function renderAutoMessage(lead, settings) {
  return renderOutreach(lead, {
    templates: outreachTemplates(settings),
    ownerName: settings.owner_name,
    perfil: settings.perfil,
  }).message;
}

function parseClock(value) {
  const match = String(value || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

// Hora de São Paulo (o painel roda na Vercel em UTC).
function nowSaoPaulo() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value])
  );
  return {
    day: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

export function withinWindow(settings) {
  const now = nowSaoPaulo();
  if (settings.auto_weekdays_only === '1' && (now.day === 0 || now.day === 6)) return false;
  const start = parseClock(settings.auto_window_start);
  const end = parseClock(settings.auto_window_end);
  if (start == null || end == null) return true;
  if (start <= end) return now.minutes >= start && now.minutes < end;
  return now.minutes >= start || now.minutes < end;
}

export async function automationStatus() {
  const settings = await getSettings();
  const [queue, sentToday, robot] = await Promise.all([automationQueue(), automationSentToday(), robotState(settings)]);
  const lead = queue[0] || null;
  const run = robot.automation || {};
  const nextAt = settings.auto_next_at ? new Date(settings.auto_next_at).getTime() : 0;
  const remaining = nextAt > Date.now() ? Math.round((nextAt - Date.now()) / 1000) : 0;
  return {
    enabled: settings.auto_enabled === '1',
    dryRun: settings.auto_dry_run === '1',
    dailyLimit: Number(settings.auto_daily_limit) || 5,
    sentToday,
    queueCount: queue.length,
    minDelay: Number(settings.auto_min_delay) || 90,
    maxDelay: Number(settings.auto_max_delay) || 180,
    windowStart: settings.auto_window_start || '09:00',
    windowEnd: settings.auto_window_end || '18:00',
    weekdaysOnly: settings.auto_weekdays_only === '1',
    maxErrors: Number(settings.auto_max_errors) || 3,
    templates: outreachTemplates(settings),
    perfil: profileKey(settings.perfil),
    ownerName: settings.owner_name || '',
    withinWindow: withinWindow(settings),
    pausedReason: settings.auto_paused_reason || '',
    // robô do Mac
    robotOnline: robot.online,
    robotName: robot.name,
    robotHeartbeatAt: robot.heartbeatAt,
    whatsappReady: robot.wa.ready,
    whatsappStatus: robot.online ? robot.wa.status || 'off' : 'robot-offline',
    whatsappQr: robot.online && robot.wa.status === 'qr' ? robot.wa.qr : '',
    whatsappNumber: robot.wa.me || '',
    whatsappError: robot.wa.error || '',
    whatsappLabel: robot.wa.label || '',
    numbers: robot.numbers,
    sending: Boolean(run.sending),
    consecutiveErrors: run.consecutiveErrors || 0,
    lastSendAt: run.lastSendAt || '',
    lastError: run.lastError || '',
    lastEventAt: run.lastEventAt || '',
    nextSendIn: remaining,
    preview: lead
      ? { id: lead.id, name: lead.name, phone: lead.phone, message: renderAutoMessage(lead, settings) }
      : null,
    lastPreview: run.lastPreview || null,
    lastInboxScanAt: run.lastInboxAt || '',
    logs: (run.logs || []).slice(-40).reverse(),
  };
}

export async function startAutomation() {
  const settings = await getSettings();
  if (settings.auto_dry_run !== '1') {
    const robot = await robotState(settings);
    if (!robot.online) throw new Error(`O ${robot.name} está offline. Ligue ele antes de iniciar.`);
    if (!robot.wa.ready) throw new Error('Conecte o WhatsApp antes de iniciar (Automação → Conectar WhatsApp).');
  }
  await setSettings({ auto_enabled: '1', auto_paused_reason: '' });
  if (!settings.auto_next_at) await setSettings({ auto_next_at: new Date().toISOString() });
  return automationStatus();
}

export async function pauseAutomation(reason = 'Pausado manualmente.') {
  await setSettings({ auto_enabled: '0', auto_paused_reason: reason });
  return automationStatus();
}

export async function retryLead(id) {
  const changed = await clearAutomationError(Number(id));
  return { ok: changed > 0 };
}

export async function saveAutomationSettings(patch) {
  const before = await getSettings();
  const allowed = {};
  if (patch.dailyLimit !== undefined) allowed.auto_daily_limit = String(Math.max(1, Math.min(50, Number(patch.dailyLimit) || 5)));
  if (patch.minDelay !== undefined) allowed.auto_min_delay = String(Math.max(30, Math.min(600, Number(patch.minDelay) || 90)));
  if (patch.maxDelay !== undefined) allowed.auto_max_delay = String(Math.max(30, Math.min(900, Number(patch.maxDelay) || 180)));
  if (patch.windowStart !== undefined) allowed.auto_window_start = String(patch.windowStart).slice(0, 5);
  if (patch.windowEnd !== undefined) allowed.auto_window_end = String(patch.windowEnd).slice(0, 5);
  if (patch.weekdaysOnly !== undefined) allowed.auto_weekdays_only = patch.weekdaysOnly ? '1' : '0';
  if (patch.maxErrors !== undefined) allowed.auto_max_errors = String(Math.max(1, Math.min(10, Number(patch.maxErrors) || 3)));
  const cleanTemplate = (value, fallback) => {
    const text = String(value || '').trim().slice(0, 1000);
    return text === fallback.trim() ? '' : text; // vazio = usa o padrão (que pode evoluir)
  };
  if (patch.templates) {
    const perfil = profileKey(before.perfil);
    const keys = templateKeys(perfil);
    for (const slot of ['none', 'weak', 'site']) {
      if (patch.templates[slot] !== undefined) allowed[keys[slot]] = cleanTemplate(patch.templates[slot], PROFILE_TEMPLATES[perfil][slot]);
    }
  }
  if (patch.ownerName !== undefined) allowed.owner_name = String(patch.ownerName).trim().slice(0, 60);
  if (patch.dryRun !== undefined) allowed.auto_dry_run = patch.dryRun ? '1' : '0';
  if (before.auto_dry_run === '1' && allowed.auto_dry_run === '0') {
    allowed.auto_enabled = '0';
    allowed.auto_paused_reason = 'Modo teste desligado. Confirme e inicie a automação para enviar de verdade.';
  }
  if (allowed.auto_dry_run === '1' && String(before.auto_paused_reason).startsWith('Modo teste desligado')) {
    allowed.auto_paused_reason = '';
  }
  await setSettings(allowed);
  return automationStatus();
}

/* ---------------- Robô ---------------- */

/**
 * Envia o primeiro contato para o próximo lead da fila.
 * `run` é o estado em memória do robô (logs, erros seguidos...), publicado no banco pelo robot.js.
 */
export async function sendNext({ source = 'manual', run, log, sendText, waNumberId = null }) {
  const settings = await getSettings();
  if (run.sending) throw new Error('Já existe um envio em andamento.');
  const lead = (await automationQueue())[0];
  if (!lead) throw new Error('Nenhum lead na fila de primeiro contato.');
  const message = renderAutoMessage(lead, settings);

  if (settings.auto_dry_run === '1') {
    run.lastPreview = { at: new Date().toISOString(), leadId: lead.id, name: lead.name, phone: lead.phone, message };
    log(`[teste] Enviaria para ${lead.name}: ${message}`, 'warn');
    return { simulated: true, lead: { id: lead.id, name: lead.name, phone: lead.phone }, message };
  }

  run.sending = true;
  try {
    // WhatsApp + e-mail (se o lead tiver). Se o WhatsApp falhar e o e-mail sair, conta como enviado.
    let sent = null;
    let waError = null;
    try {
      sent = await sendText(lead.whatsapp || lead.phone, message);
    } catch (error) {
      if (/desconectado/i.test(error.message)) throw error; // pausa a automação, como antes
      waError = error;
    }
    const { to, mail, mailError } = await emailAlongside(lead, { text: message, waSent: Boolean(sent) });
    if (!sent && !mail) {
      throw mailError && waError ? new Error(`${waError.message} E-mail também falhou: ${mailError.message}`) : waError || mailError;
    }
    const at = new Date().toISOString();
    await markAutomationSent(lead.id, at);
    if (sent) await addActivity(lead.id, 'whatsapp', `Primeiro contato automático:\n${message}`, at);
    if (mail) await addActivity(lead.id, 'email', `${sent ? '' : 'Sem WhatsApp: '}primeiro contato automático por e-mail para ${to}:\n${message}`, at);
    else if (mailError) await addActivity(lead.id, 'sistema', `E-mail para ${to} não saiu: ${mailError.message}`, at);
    await addMessage(lead.id, { direction: 'out', body: message, meta: { source: 'automacao', slot: leadOpportunity(lead, settings.perfil).key }, providerId: sent?.id || mail?.id || null, waNumberId });
    if (sent && waNumberId) await db.run('UPDATE leads SET wa_number_id = COALESCE(wa_number_id, ?) WHERE id = ?', waNumberId, lead.id);
    await addActivity(lead.id, 'sistema', 'Status alterado de "novo" para "contatado" (automação).', at);
    run.lastSendAt = at;
    run.lastEventAt = at;
    run.consecutiveErrors = 0;
    run.lastError = '';
    const min = Number(settings.auto_min_delay) || 90;
    const max = Math.max(min, Number(settings.auto_max_delay) || 180);
    const wait = Math.round((min + Math.random() * (max - min)) * 1000);
    await setSettings({ auto_next_at: new Date(Date.now() + wait).toISOString(), auto_paused_reason: '' });
    const via = [sent && 'WhatsApp', mail && 'e-mail'].filter(Boolean).join(' + ');
    log(`Enviado para ${lead.name} por ${via} (${source}). Próximo em ~${Math.round(wait / 1000)}s.`, 'success');
    return { sent: true, confirmed: true, lead: { id: lead.id, name: lead.name, phone: lead.phone }, message, sentAt: at };
  } catch (error) {
    const at = new Date().toISOString();
    run.lastError = error.message;
    if (/desconectado/i.test(error.message)) {
      await pauseAutomation(error.message);
      log(`Automação pausada: ${error.message}`, 'warn');
      throw error;
    }
    await markAutomationError(lead.id, error.message);
    await addActivity(lead.id, 'sistema', `Falha no contato automático: ${error.message}`, at);
    run.consecutiveErrors = (run.consecutiveErrors || 0) + 1;
    const min = Number(settings.auto_min_delay) || 90;
    await setSettings({ auto_next_at: new Date(Date.now() + min * 1000).toISOString() });
    const maxErrors = Number(settings.auto_max_errors) || 3;
    if (run.consecutiveErrors >= maxErrors) {
      const reason = `Pausado após ${run.consecutiveErrors} erros seguidos: ${error.message}`;
      await pauseAutomation(reason);
      log(reason, 'warn');
    }
    throw error;
  } finally {
    run.sending = false;
  }
}

/** Um ciclo do automático (a cada 20s no robô). */
export async function automationTick(ctx) {
  const settings = await getSettings();
  if (settings.auto_enabled !== '1' || ctx.run.sending || settings.auto_dry_run === '1') return;
  if (!withinWindow(settings)) return;
  const limit = Number(settings.auto_daily_limit) || 5;
  if ((await automationSentToday()) >= limit) return;
  const nextAt = settings.auto_next_at ? new Date(settings.auto_next_at).getTime() : 0;
  if (nextAt > Date.now()) return;
  try {
    await sendNext({ ...ctx, source: 'automático' });
  } catch (error) {
    ctx.log(`Falha no envio automático: ${error.message}`, 'error');
  }
}
