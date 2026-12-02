// Métricas da equipe: funil, taxa de resposta, o que converte, rapidez, o que fazer hoje.
// Tudo calculado em JS a partir de leads + mensagens + eventos de status da equipe ativa.
// Horários em São Paulo (UTC-3, sem horário de verão).
import { db, getSettings } from './db.js';
import { ws } from './ws.js';
import { isAutoReply } from './utils.js';
import { leadOpportunity } from '../public/opportunity.js';
import { profile, profileKey } from '../public/profiles.js';

const DAY = 864e5;
const SP_OFFSET = 3 * 3600e3;
const OPEN = new Set(['contatado', 'negociacao']);

const SOURCE_LABELS = {
  google_maps: ['Google Maps', 'coleta'],
  google_places: ['Google Maps', 'coleta (API)'],
  ecommerce: ['Busca de lojas', 'lojas virtuais'],
  cnpj: ['Empresa nova', 'CNPJ da Receita'],
  whatsapp_inbound: ['Chamou no WhatsApp', 'chegou sozinho'],
  manual: ['Cadastro manual', 'adicionado à mão'],
  import: ['Importação', 'planilha'],
};


const ts = (iso) => (iso ? Date.parse(iso) : NaN);
const spDate = (t) => new Date(t - SP_OFFSET); // usar getUTC* nele
const spDayKey = (t) => spDate(t).toISOString().slice(0, 10);

function median(list) {
  const v = list.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

function parseMeta(text) {
  try {
    return JSON.parse(text || '{}') || {};
  } catch {
    return {};
  }
}

function cityOf(lead) {
  if (lead.city) return [lead.city, lead.state || ''];
  const m = String(lead.address || '').match(/,\s*([^,\d]+?)\s*-\s*([A-Z]{2})\b/);
  return m ? [m[1].trim(), m[2]] : null;
}

function healthBucket(h) {
  if (h === null || h === undefined || h === '') return null;
  const n = Number(h);
  if (n < 40) return ['Nota 0 a 39', 'site muito ruim', 0];
  if (n < 70) return ['Nota 40 a 69', 'site médio', 1];
  return ['Nota 70 a 100', 'site bom', 2];
}

async function safeAll(sql, ...params) {
  try {
    return { rows: await db.all(sql, ...params), ok: true };
  } catch (error) {
    if (/lead_status_events|lost_reason/.test(error.message)) return { rows: [], ok: false };
    throw error;
  }
}

export async function computeMetrics({ days = 30, numberId = null } = {}) {
  days = [7, 30, 90].includes(Number(days)) ? Number(days) : 30;
  const W = ws();
  const now = Date.now();
  const start = now - days * DAY;
  const prevStart = start - days * DAY;
  const startIso = new Date(prevStart).toISOString();
  const num = Number(numberId) || null;
  const numClause = num ? ' AND l.wa_number_id = ?' : '';
  const numParams = num ? [num] : [];

  const settings = await getSettings();
  const perfil = profileKey(settings.perfil);
  const prof = profile(perfil);

  const leadCols = `l.id, l.name, l.status, l.source, l.category, l.city, l.state, l.address, l.audit_health, l.audit_issues,
    l.audit_top, l.website, l.website_status, l.tags, l.instagram, l.ig_followers, l.ig_checked_at, l.rating, l.reviews,
    l.value, l.created_at, l.updated_at, l.follow_up_at, l.wa_number_id, l.phone`;

  const [leadsRes, firsts, msgs, eventsRes, lastMsgs, people] = await Promise.all([
    safeAll(`SELECT ${leadCols}, l.lost_reason FROM leads l WHERE l.workspace_id = ?${numClause}`, W, ...numParams),
    db.all(
      `SELECT m.lead_id AS "leadId",
              MIN(CASE WHEN m.direction = 'out' THEN m.created_at END) AS "firstOut",
              MIN(CASE WHEN m.direction = 'in' THEN m.created_at END) AS "firstIn"
       FROM messages m JOIN leads l ON l.id = m.lead_id
       WHERE l.workspace_id = ? AND m.status <> 'error'${numClause}
       GROUP BY m.lead_id`,
      W,
      ...numParams
    ),
    db.all(
      `SELECT m.lead_id AS "leadId", m.direction, m.created_at AS "at", m.meta, left(m.body, 300) AS body
       FROM messages m JOIN leads l ON l.id = m.lead_id
       WHERE l.workspace_id = ? AND m.created_at >= ? AND m.status <> 'error'${numClause}
       ORDER BY m.created_at`,
      W,
      startIso,
      ...numParams
    ),
    safeAll(
      `SELECT e.lead_id AS "leadId", e.from_status AS "from", e.to_status AS "to", e.by_user AS "by", e.created_at AS "at"
       FROM lead_status_events e JOIN leads l ON l.id = e.lead_id
       WHERE e.workspace_id = ?${numClause}
       ORDER BY e.created_at`,
      W,
      ...numParams
    ),
    db.all(
      `SELECT DISTINCT ON (m.lead_id) m.lead_id AS "leadId", m.direction, m.created_at AS "at", m.body
       FROM messages m JOIN leads l ON l.id = m.lead_id
       WHERE l.workspace_id = ? AND l.status IN ('contatado','negociacao') AND m.status <> 'error'${numClause}
       ORDER BY m.lead_id, m.created_at DESC`,
      W,
      ...numParams
    ),
    db.all(
      `SELECT u.email, u.name FROM workspace_members wm JOIN users u ON u.id = wm.user_id WHERE wm.workspace_id = ?`,
      W
    ),
  ]);

  // antes da migração: segue sem lost_reason/eventos
  let leads = leadsRes.rows;
  if (!leadsRes.ok) leads = await db.all(`SELECT ${leadCols} FROM leads l WHERE l.workspace_id = ?${numClause}`, W, ...numParams);
  const events = eventsRes.rows;
  const needsMigration = !eventsRes.ok || !leadsRes.ok;

  const byId = new Map(leads.map((l) => [l.id, l]));
  const nameOf = new Map(people.map((p) => [String(p.email).toLowerCase(), p.name || p.email]));

  // ---------- por lead ----------
  const info = new Map(); // id -> { firstContact, inbound, firstReply, msgs: [] }
  for (const f of firsts) {
    const lead = byId.get(f.leadId);
    if (!lead) continue;
    info.set(f.leadId, { firstOut: ts(f.firstOut), firstIn: ts(f.firstIn), msgs: [] });
  }
  const evByLead = new Map();
  for (const e of events) {
    e.t = ts(e.at);
    if (!evByLead.has(e.leadId)) evByLead.set(e.leadId, []);
    evByLead.get(e.leadId).push(e);
  }
  for (const m of msgs) {
    m.t = ts(m.at);
    m.meta = parseMeta(m.meta);
    m.auto = m.direction === 'in' && isAutoReply(m.body);
    const i = info.get(m.leadId);
    if (i) i.msgs.push(m);
  }

  for (const lead of leads) {
    let i = info.get(lead.id);
    if (!i) {
      i = { firstOut: NaN, firstIn: NaN, msgs: [] };
      info.set(lead.id, i);
    }
    const evContact = (evByLead.get(lead.id) || []).find((e) => e.to === 'contatado' || (e.from === 'novo' && e.to !== 'novo'));
    i.inbound = lead.source === 'whatsapp_inbound' || (Number.isFinite(i.firstIn) && (!Number.isFinite(i.firstOut) || i.firstIn < i.firstOut));
    const candidates = [i.inbound ? i.firstIn : i.firstOut, evContact ? evContact.t : NaN].filter(Number.isFinite);
    i.firstContact = candidates.length ? Math.min(...candidates) : NaN;
    if (i.inbound) i.firstReply = i.firstIn;
    else {
      const reply = i.msgs.find((m) => m.direction === 'in' && !m.auto && m.t > i.firstContact);
      i.firstReply = reply ? reply.t : NaN;
    }
    const firstOutMsg = i.msgs.find((m) => m.direction === 'out' && m.t === i.firstOut);
    i.slot = firstOutMsg?.meta?.slot || null;
    const evs = evByLead.get(lead.id) || [];
    i.reachedNeg = ['negociacao', 'ganho'].includes(lead.status) || evs.some((e) => e.to === 'negociacao' || e.to === 'ganho');
    i.wonEvent = [...evs].reverse().find((e) => e.to === 'ganho');
    i.lostEvent = [...evs].reverse().find((e) => e.to === 'perdido');
  }

  // ---------- janela (atual e anterior) ----------
  function windowStats(a, b) {
    const cohort = leads.filter((l) => {
      const t = info.get(l.id).firstContact;
      return t >= a && t < b;
    });
    const replied = cohort.filter((l) => Number.isFinite(info.get(l.id).firstReply));
    const wins = leads.filter((l) => {
      const e = info.get(l.id).wonEvent;
      if (e) return e.t >= a && e.t < b;
      return needsMigration && l.status === 'ganho' && ts(l.updated_at) >= a && ts(l.updated_at) < b;
    });
    // nosso tempo de resposta: cada vez que o lead puxa a vez, quanto a gente demora pra responder
    const ours = [];
    for (const [, i] of info) {
      let waitingSince = null;
      for (const m of i.msgs) {
        if (m.direction === 'in') {
          if (waitingSince === null && !m.auto) waitingSince = m.t;
        } else if (waitingSince !== null) {
          if (m.meta.source !== 'automacao' && waitingSince >= a && waitingSince < b) {
            const min = (m.t - waitingSince) / 60e3;
            if (min <= 7 * 24 * 60) ours.push(min);
          }
          waitingSince = null;
        }
      }
    }
    return { cohort, replied, wins, ours };
  }

  const cur = windowStats(start, now);
  const prev = windowStats(prevStart, start);
  const rate = (w) => (w.cohort.length ? (w.replied.length / w.cohort.length) * 100 : null);
  const delta = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);
  const revenue = cur.wins.reduce((s, l) => s + (Number(l.value) || 0), 0);
  const ticket = cur.wins.filter((l) => Number(l.value) > 0);

  // ---------- séries por dia (ou semana no 90d) ----------
  const step = days > 31 ? 7 : 1;
  // dias alinhados à meia-noite de São Paulo; o último bucket é hoje
  const todayStart = Date.parse(spDayKey(now) + 'T00:00:00Z') + SP_OFFSET;
  const nBuckets = Math.ceil(days / step);
  const firstBucket = todayStart - (nBuckets - 1) * step * DAY;
  const buckets = Array.from({ length: nBuckets }, (_, k) => ({ t: firstBucket + k * step * DAY, out: 0, in: 0, contacted: 0, replies: 0, wins: 0 }));
  const bucketOf = (t) => {
    if (!(t >= firstBucket && t <= now)) return null;
    return buckets[Math.min(nBuckets - 1, Math.floor((t - firstBucket) / (step * DAY)))];
  };
  for (const m of msgs) {
    const b = bucketOf(m.t);
    if (b && !m.auto) b[m.direction === 'in' ? 'in' : 'out'] += 1;
  }
  for (const l of cur.cohort) {
    const b = bucketOf(info.get(l.id).firstContact);
    if (b) b.contacted += 1;
  }
  for (const l of cur.replied) {
    const b = bucketOf(info.get(l.id).firstReply);
    if (b) b.replies += 1;
  }
  for (const l of cur.wins) {
    const b = bucketOf(info.get(l.id).wonEvent?.t ?? ts(l.updated_at));
    if (b) b.wins += 1;
  }
  const series = buckets.map((b) => ({ day: spDayKey(b.t), out: b.out, in: b.in, contacted: b.contacted, replies: b.replies, wins: b.wins }));

  // ---------- funil (coorte de quem foi contatado no período) ----------
  const novos = leads.filter((l) => ts(l.created_at) >= start).length;
  const negociando = cur.cohort.filter((l) => info.get(l.id).reachedNeg).length;
  const ganhos = cur.cohort.filter((l) => l.status === 'ganho').length;
  const recent = (l) => now - info.get(l.id).firstContact < 3 * DAY;
  const waiting = cur.cohort.filter((l) => !Number.isFinite(info.get(l.id).firstReply) && recent(l)).length;

  // ---------- o que converte ----------
  const outbound = cur.cohort.filter((l) => !info.get(l.id).inbound);
  const group = (list, keyFn) => {
    const map = new Map();
    for (const l of list) {
      const k = keyFn(l);
      if (!k) continue;
      const id = k[0];
      if (!map.has(id)) map.set(id, { label: k[0], sub: k[1] || '', order: k[2] ?? 0, n: 0, replied: 0 });
      const g = map.get(id);
      g.n += 1;
      if (Number.isFinite(info.get(l.id).firstReply)) g.replied += 1;
    }
    const minN = cur.cohort.length >= 40 ? 3 : 1;
    return [...map.values()]
      .filter((g) => g.n >= minN)
      .map((g) => ({ ...g, rate: Math.round((g.replied / g.n) * 1000) / 10 }))
      .sort((x, y) => y.rate - x.rate || y.n - x.n)
      .slice(0, 6);
  };
  const slotLabel = (key) => [prof.slots?.[key]?.label || key, prof.slots?.[key]?.hint || ''];
  const rank = {
    template: group(outbound, (l) => slotLabel(info.get(l.id).slot || leadOpportunity(l, perfil).key)),
    fonte: group(cur.cohort, (l) => SOURCE_LABELS[l.source] || [l.source || 'Outro', '']),
    nicho: group(outbound, (l) => (l.category ? [l.category, ''] : null)),
    cidade: group(outbound, (l) => cityOf(l)),
    saude: perfil === 'dev' ? group(outbound, (l) => healthBucket(l.audit_health)) : [],
  };

  // ---------- rapidez ----------
  const leadResp = cur.cohort
    .filter((l) => !info.get(l.id).inbound && Number.isFinite(info.get(l.id).firstReply))
    .map((l) => (info.get(l.id).firstReply - info.get(l.id).firstContact) / 3600e3);
  const cycle = cur.wins
    .map((l) => {
      const i = info.get(l.id);
      return Number.isFinite(i.firstContact) && i.wonEvent ? (i.wonEvent.t - i.firstContact) / DAY : NaN;
    })
    .filter((d) => d >= 0);

  // ---------- faça isso hoje ----------
  const attention = [];
  const lastBy = new Map(lastMsgs.map((m) => [m.leadId, m]));
  const todaySp = spDayKey(now);
  for (const l of leads) {
    if (!OPEN.has(l.status)) continue;
    const last = lastBy.get(l.id);
    const lastT = last ? ts(last.at) : NaN;
    const age = now - lastT;
    if (last && last.direction === 'in' && !isAutoReply(last.body) && age > 20 * 60e3) {
      attention.push({
        id: l.id, name: l.name, level: age > DAY || l.status === 'negociacao' ? 'red' : 'yellow',
        why: `Mandou mensagem há ${ago(age)} e ninguém respondeu`, quote: String(last.body || '').slice(0, 90),
        action: 'Responder', kind: 'chat', weight: 3e12 + age,
      });
      continue;
    }
    const follow = l.follow_up_at ? String(l.follow_up_at).slice(0, 10) : '';
    if (follow && follow <= todaySp) {
      const late = follow < todaySp;
      attention.push({
        id: l.id, name: l.name, level: late ? 'red' : 'yellow',
        why: late ? `Follow-up atrasado desde ${follow.slice(8, 10)}/${follow.slice(5, 7)}` : 'Follow-up marcado pra hoje',
        action: 'Fazer follow-up', kind: 'chat', weight: (late ? 2e12 : 1e12) + (now - Date.parse(follow)),
      });
      continue;
    }
    if (l.status === 'negociacao' && Number.isFinite(lastT) && age > 3 * DAY) {
      attention.push({
        id: l.id, name: l.name, level: 'yellow', why: `Negociando, sem conversa há ${ago(age)}`,
        action: 'Retomar conversa', kind: 'chat', weight: 1e12 + age,
      });
    } else if (l.status === 'negociacao' && Number(l.value) > 0) {
      attention.push({
        id: l.id, name: l.name, level: 'green', why: `Em negociação · R$ ${Math.round(l.value).toLocaleString('pt-BR')}`,
        action: 'Ver conversa', kind: 'chat', weight: Number(l.value),
      });
    }
  }
  attention.sort((a, b) => b.weight - a.weight);
  const awaitingUs = attention.filter((x) => x.action === 'Responder').length;
  const lateFollow = attention.filter((x) => x.action === 'Fazer follow-up').length;

  // ---------- melhor horário (1ª mensagem, seg a dom, 8h às 19h) ----------
  const heat = Array.from({ length: 7 }, () => Array.from({ length: 12 }, () => ({ n: 0, r: 0 })));
  for (const l of outbound) {
    const d = spDate(info.get(l.id).firstContact);
    const h = d.getUTCHours() - 8;
    if (h < 0 || h > 11) continue;
    const cell = heat[(d.getUTCDay() + 6) % 7][h];
    cell.n += 1;
    if (Number.isFinite(info.get(l.id).firstReply)) cell.r += 1;
  }

  // ---------- perdidos ----------
  const lostMap = new Map();
  for (const l of leads) {
    if (l.status !== 'perdido') continue;
    const e = info.get(l.id).lostEvent;
    const t = e ? e.t : ts(l.updated_at);
    if (!(t >= start)) continue;
    const k = l.lost_reason || 'Sem motivo marcado';
    lostMap.set(k, (lostMap.get(k) || 0) + 1);
  }
  const lost = [...lostMap.entries()].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n);

  // ---------- equipe ----------
  const team = new Map();
  const personOf = (m) => {
    if (m.meta.source === 'automacao') return ['robo', 'Robô (automático)'];
    if (m.meta.by) {
      const email = String(m.meta.by).toLowerCase();
      return [email, nameOf.get(email) || m.meta.by];
    }
    if (m.meta.source === 'celular') return ['celular', 'Pelo celular'];
    return null;
  };
  for (const m of msgs) {
    if (m.direction !== 'out' || m.t < start) continue;
    const p = personOf(m);
    if (!p) continue;
    if (!team.has(p[0])) team.set(p[0], { key: p[0], name: p[1], leads: new Set(), wins: 0, sent: 0 });
    const t = team.get(p[0]);
    t.leads.add(m.leadId);
    t.sent += 1;
  }
  for (const l of cur.wins) {
    const by = info.get(l.id).wonEvent?.by;
    if (!by) continue;
    const key = String(by).toLowerCase();
    if (!team.has(key)) team.set(key, { key, name: nameOf.get(key) || by, leads: new Set(), wins: 0, sent: 0 });
    team.get(key).wins += 1;
  }
  const teamList = [...team.values()]
    .map((t) => {
      let talking = 0;
      let stalled = 0;
      for (const id of t.leads) {
        const l = byId.get(id);
        if (!l || l.status === 'ganho' || l.status === 'perdido') continue;
        if (Number.isFinite(info.get(id)?.firstReply)) talking += 1;
        else stalled += 1;
      }
      return { name: t.name, robot: t.key === 'robo', sent: t.sent, conversations: t.leads.size, wins: t.wins, talking, stalled };
    })
    .sort((a, b) => b.wins - a.wins || b.conversations - a.conversations);

  const r1 = (x) => (x === null ? null : Math.round(x * 10) / 10);
  return {
    days,
    perfil,
    needsMigration,
    generatedAt: new Date(now).toISOString(),
    kpis: {
      contacted: { value: cur.cohort.length, delta: delta(cur.cohort.length, prev.cohort.length) },
      rate: { value: r1(rate(cur)), replied: cur.replied.length, delta: rate(prev) ? Math.round((rate(cur) || 0) - rate(prev)) : null },
      wins: { value: cur.wins.length, revenue, delta: delta(cur.wins.length, prev.wins.length) },
      response: { value: r1(median(cur.ours)), delta: delta(median(cur.ours), median(prev.ours)) },
    },
    funnel: { novos, contatados: cur.cohort.length, responderam: cur.replied.length, negociando, ganhos },
    donut: { replied: cur.replied.length, waiting, noReply: Math.max(0, cur.cohort.length - cur.replied.length - waiting) },
    ticket: ticket.length ? Math.round(ticket.reduce((s, l) => s + Number(l.value), 0) / ticket.length) : null,
    rank,
    speed: {
      ours: r1(median(cur.ours)),
      theirs: r1(median(leadResp)),
      cycle: r1(median(cycle)),
      awaitingUs,
      lateFollow,
    },
    attention: attention.slice(0, 7).map(({ weight, ...rest }) => rest),
    attentionTotal: attention.length,
    heat,
    lost,
    series,
    seriesStep: step,
    team: teamList,
  };
}

function ago(ms) {
  const min = Math.round(ms / 60e3);
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)} dias`;
}
