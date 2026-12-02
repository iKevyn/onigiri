import { formatFollowers, isChain, leadOpportunity, renderOutreach, siteOpportunity } from './opportunity.js';
import { PROFILES, SAMPLE_LEADS as PROFILE_SAMPLES, profile, profileKey } from './profiles.js';
import { askOutcome, loadMetrics } from './metrics.js';

// Perfil da equipe (o que ela vende): dev | trafego | criativo
const perfil = () => profileKey(state.settings?.perfil);
const STATUSES = [
  { key: 'novo', label: 'Novo' },
  { key: 'contatado', label: 'Contatado' },
  { key: 'negociacao', label: 'Negociação' },
  { key: 'ganho', label: 'Ganho' },
  { key: 'perdido', label: 'Perdido' },
];

const SOURCE_LABELS = {
  google_maps: 'Google Maps',
  google_places: 'Places API',
  manual: 'Manual',
  ecommerce: 'Loja virtual',
  meta_ads: 'Anunciante Meta',
};

const ACTIVITY_LABELS = {
  nota: 'Nota',
  ligacao: 'Ligação',
  whatsapp: 'WhatsApp',
  email: 'E-mail',
  reuniao: 'Reunião',
  sistema: 'Sistema',
};

const state = {
  leads: [],
  stats: { total: 0, byStatus: {}, followToday: 0, followOverdue: 0, pipelineValue: 0, open: 0 },
  tags: [],
  settings: null,
  sheets: null,
  automation: null,
  autoLastEventAt: '',
  view: 'pipeline',
  filters: { q: '', status: 'todos', tag: '', follow: '', sort: 'recent' },
  activeLead: null,
  jobId: null,
  jobRunning: false,
  loading: true,
  notesDirty: false,
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);

const money = (value) =>
  Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const todayStr = () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const dateOnly = (value) => (value ? String(value).slice(0, 10) : '');
const shortDate = (value) => {
  const iso = dateOnly(value);
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y.slice(2)}`;
};

const dateTime = (value) => {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};

const prettyPhone = (raw) => {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.startsWith('55') && digits.length > 11) digits = digits.slice(2);
  if (digits.length === 11) return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  if (digits.length === 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  return raw || '';
};

const safeUrl = (value) => {
  try {
    const url = new URL(value, window.location.origin);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
};

const followState = (lead) => {
  const date = dateOnly(lead.follow_up_at);
  if (!date) return null;
  const today = todayStr();
  if (date < today) return 'overdue';
  if (date === today) return 'today';
  return 'upcoming';
};

function whatsappLink(lead) {
  const phone = String(lead.phone || '').replace(/\D/g, '');
  if (!phone) return '';
  const { message } = renderOutreach(lead, {
    templates: state.automation?.templates || {},
    ownerName: state.automation?.ownerName || '',
    perfil: perfil(),
  });
  return `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (response.status === 401) {
    location.replace('/login.html');
    throw new Error('Sessão expirada.');
  }
  if (!response.ok) {
    let message = `Erro ${response.status}`;
    try {
      const body = await response.json();
      message = body.error || message;
    } catch {
      /* ignore */
    }
    throw new Error(message);
  }
  if (response.status === 204) return null;
  return response.json();
}

function toast(message, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

function filtersToParams() {
  const params = new URLSearchParams();
  if (state.filters.q) params.set('q', state.filters.q);
  if (state.filters.status && state.filters.status !== 'todos') params.set('status', state.filters.status);
  if (state.filters.tag) params.set('tag', state.filters.tag);
  if (state.filters.follow) params.set('follow', state.filters.follow);
  if (state.filters.sort) params.set('sort', state.filters.sort);
  return params;
}

function updateExportLink() {
  const params = filtersToParams();
  $('#export-link').href = `/api/export.csv${params.toString() ? `?${params}` : ''}`;
}

async function loadLeads() {
  const params = filtersToParams();
  state.leads = await api(`/api/leads?${params.toString()}`);
  renderLeads();
  updateExportLink();
}

async function loadAll({ quiet = false } = {}) {
  try {
    const params = filtersToParams();
    const [leads, stats, tags] = await Promise.all([
      api(`/api/leads?${params.toString()}`),
      api('/api/stats'),
      api('/api/tags'),
    ]);
    state.leads = leads;
    state.stats = stats;
    state.tags = tags;
    state.loading = false;
    renderAll();
  } catch (error) {
    if (!quiet) toast(error.message, 'error');
  }
}

/* ---------- Render ---------- */

function renderAll() {
  renderStats();
  renderNav();
  renderTagsFilter();
  renderLeads();
  updateExportLink();
}

function renderStats() {
  const { total, followToday, followOverdue, pipelineValue, opportunities = {}, contactedWeek } = state.stats;
  const followTotal = (followToday || 0) + (followOverdue || 0);
  const hot = (opportunities.none || 0) + (opportunities.weak || 0);
  $('#stats').innerHTML = `
    <div class="stat"><span>Leads no CRM</span><strong><span data-key="total" data-to="${total || 0}">${total || 0}</span></strong></div>
    <div class="stat hot"><span>Oportunidades a abordar</span>
      <strong><span data-key="hot" data-to="${hot}">${hot}</span> <em>${opportunities.none || 0} ${esc(profile(perfil()).slots.none.label.toLowerCase())} · ${opportunities.weak || 0} ${esc(profile(perfil()).slots.weak.label.toLowerCase())}</em></strong>
    </div>
    <div class="stat"><span>Contatados em 7 dias</span><strong><span data-key="week" data-to="${contactedWeek || 0}">${contactedWeek || 0}</span></strong></div>
    <div class="stat ${followOverdue ? 'alert' : ''}">
      <span>Follow-ups</span>
      <strong><span data-key="follow" data-to="${followTotal}">${followTotal}</span> <em>${followToday || 0} hoje · ${followOverdue || 0} atrasados</em></strong>
    </div>
    ${pipelineValue > 0 ? `<div class="stat"><span>Valor no pipeline</span><strong>${money(pipelineValue)}</strong></div>` : ''}
  `;
  animateNumbers($('#stats'));
}

function renderNav() {
  const { total, open, followToday, followOverdue } = state.stats;
  $('#nav-open').textContent = open || '';
  $('#nav-total').textContent = total || '';
  const follow = (followToday || 0) + (followOverdue || 0);
  const badge = $('#nav-follow');
  badge.textContent = follow || '';
  badge.className = `nav-count ${follow ? 'warn' : ''}`;
  const auto = state.automation?.queueCount || 0;
  const autoBadge = $('#nav-auto');
  if (autoBadge) {
    autoBadge.textContent = auto || '';
    autoBadge.className = 'nav-count soft';
  }
}

function renderTagsFilter() {
  const select = $('#filter-tag');
  const current = select.value;
  select.innerHTML =
    '<option value="">Todas as tags</option>' +
    state.tags.map((tag) => `<option value="${esc(tag)}">${esc(tag)}</option>`).join('');
  if (state.tags.includes(current)) select.value = current;
}

function renderLeads() {
  renderBoard();
  renderTable();
  renderFollowups();
}

function opportunityChip(lead) {
  if (isChain(lead.name)) return '<span class="opp-chip chain" title="Rede ou franquia: fica fora da automação">Rede/franquia</span>';
  if (lead.website_status === 'fora do ar') return '<span class="opp-chip down" title="O site não abriu no diagnóstico">Site fora do ar</span>';
  if (perfil() === 'dev' && Number(lead.audit_issues) > 0 && siteOpportunity(lead.website).key === 'site') {
    const n = Number(lead.audit_issues);
    return `<span class="opp-chip gaps" title="${esc(lead.audit_top || '')}">${n} gargalo${n > 1 ? 's' : ''}</span>`;
  }
  const ig = lead.ig_followers != null && lead.ig_followers !== ''
    ? ` <span class="opp-chip ig" title="Instagram${lead.ig_posts ? ` · ${lead.ig_posts} posts` : ''}">IG ${esc(formatFollowers(lead.ig_followers))}</span>`
    : '';
  if (perfil() !== 'dev') {
    const op = leadOpportunity(lead, perfil());
    return `<span class="opp-chip ${op.key}" title="${esc(op.hint)}">${esc(op.label)}</span>${ig}`;
  }
  const op = siteOpportunity(lead.website);
  return (op.key !== 'site' ? `<span class="opp-chip ${op.key}" title="${op.hint}">${op.label}</span>` : '') + ig;
}

function cardHTML(lead) {
  const rating = lead.rating
    ? `<span class="card-rating">★ ${String(lead.rating).replace('.', ',')}</span>`
    : '';
  const tags = Array.isArray(lead.tags) ? lead.tags : [];
  const tagsHTML = tags.length
    ? `<div class="card-tags">${tags
        .slice(0, 3)
        .map((tag) => `<span class="tag">${esc(tag)}</span>`)
        .join('')}${tags.length > 3 ? `<span class="tag more">+${tags.length - 3}</span>` : ''}</div>`
    : '';
  const follow = followState(lead);
  const followLabel =
    follow === 'today' ? 'Hoje' : follow === 'overdue' ? 'Atrasado' : follow ? shortDate(lead.follow_up_at) : '';
  const value = Number(lead.value) > 0 ? `<span class="card-value">${money(lead.value)}</span>` : '';
  const phone = lead.phone ? `<div class="card-phone">${esc(prettyPhone(lead.phone))}</div>` : '';

  return `
    <article class="card" draggable="true" data-id="${lead.id}">
      <div class="card-top">
        <div class="card-name">${esc(lead.name)}</div>
        ${rating}
      </div>
      ${lead.category ? `<div class="card-category">${esc(lead.category)}</div>` : ''}
      ${phone}
      ${tagsHTML}
      ${opportunityChip(lead) ? `<div class="card-opp">${opportunityChip(lead)}</div>` : ''}
      ${value || followLabel ? `<div class="card-foot">
        ${value || '<span></span>'}
        ${followLabel ? `<span class="follow-badge ${follow}">${followLabel}</span>` : ''}
      </div>` : ''}
    </article>
  `;
}

function renderBoard() {
  const board = $('#board');
  if (state.loading) {
    board.innerHTML = '<div class="empty">Carregando leads...</div>';
    return;
  }
  board.innerHTML = STATUSES.map(({ key, label }) => {
    const leads = state.leads.filter((lead) => lead.status === key);
    const sum = leads.reduce((acc, lead) => acc + Number(lead.value || 0), 0);
    const cards = leads.length
      ? leads.map(cardHTML).join('')
      : `<div class="column-empty"><span>Nenhum lead aqui.</span><span>${key === 'novo' ? 'Colete novos leads para começar.' : 'Arraste um card para cá.'}</span></div>`;
    return `
      <section class="column" data-status="${key}">
        <header class="column-head">
          <span class="status-pill"></span>
          <strong>${label}</strong>
          <span class="count">${leads.length}</span>
          ${sum > 0 ? `<span class="sum">${money(sum)}</span>` : ''}
        </header>
        <div class="column-list">${cards}</div>
      </section>
    `;
  }).join('');
}

function renderTable() {
  const tbody = $('#leads-tbody');
  const empty = $('#leads-empty');
  if (state.loading) {
    tbody.innerHTML = '';
    empty.textContent = 'Carregando leads...';
    empty.classList.remove('hidden');
    return;
  }
  if (!state.leads.length) {
    tbody.innerHTML = '';
    empty.textContent = 'Nenhum lead encontrado. Ajuste os filtros ou colete novos leads.';
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');
  tbody.innerHTML = state.leads
    .map((lead) => {
      const follow = followState(lead);
      const followText =
        follow === 'today' ? 'Hoje' : follow === 'overdue' ? `Atrasado · ${shortDate(lead.follow_up_at)}` : shortDate(lead.follow_up_at);
      const statusLabel = STATUSES.find((s) => s.key === lead.status)?.label || lead.status;
      return `
        <tr data-id="${lead.id}">
          <td>
            <div class="cell-name">${esc(lead.name)} ${opportunityChip(lead)}</div>
            <div class="cell-sub">${esc(lead.category || lead.address || 'Sem categoria')}</div>
          </td>
          <td>
            <div class="cell-phone">${esc(prettyPhone(lead.phone) || '—')}</div>
            <div class="cell-sub">${esc(lead.website ? lead.website.replace(/^https?:\/\//, '').replace(/\/$/, '') : '')}</div>
          </td>
          <td><span class="badge ${lead.status}">${statusLabel}</span></td>
          <td><span class="cell-value ${Number(lead.value) ? '' : 'zero'}">${Number(lead.value) ? money(lead.value) : '—'}</span></td>
          <td><span class="cell-date ${follow || ''}">${followText || '—'}</span></td>
          <td><span class="source-chip">${esc(SOURCE_LABELS[lead.source] || lead.source || '')}</span></td>
          <td><button class="btn ghost small" data-open="${lead.id}">Abrir</button></td>
        </tr>
      `;
    })
    .join('');
}

function renderFollowups() {
  const container = $('#follow-groups');
  const withFollow = state.leads.filter((lead) => dateOnly(lead.follow_up_at));
  const groups = [
    { key: 'overdue', title: 'Atrasados', items: [] },
    { key: 'today', title: 'Hoje', items: [] },
    { key: 'upcoming', title: 'Próximos', items: [] },
  ];
  for (const lead of withFollow) {
    const follow = followState(lead);
    const group = groups.find((g) => g.key === follow);
    if (group) group.items.push(lead);
  }
  groups.forEach((group) => {
    if (group.key === 'upcoming') {
      group.items.sort((a, b) => dateOnly(a.follow_up_at).localeCompare(dateOnly(b.follow_up_at)));
    }
  });

  if (!withFollow.length) {
    container.innerHTML = `
      <div class="empty">
        Nenhum follow-up agendado.<br />
        Abra um lead e defina uma data para não esquecer o contato.
      </div>`;
    return;
  }

  container.innerHTML = groups
    .filter((group) => group.items.length)
    .map(
      (group) => `
      <section class="follow-group">
        <h2>${group.title} <span class="count">${group.items.length}</span></h2>
        ${group.items
          .map((lead) => {
            const follow = followState(lead);
            const wa = whatsappLink(lead);
            return `
              <div class="follow-row" data-id="${lead.id}">
                <div class="follow-main" data-open="${lead.id}">
                  <strong>${esc(lead.name)}</strong>
                  <span>${esc([lead.category, prettyPhone(lead.phone), lead.address].filter(Boolean).join(' · '))}</span>
                </div>
                <span class="follow-date ${follow}">${shortDate(lead.follow_up_at)}</span>
                <div class="follow-actions">
                  ${wa ? `<a class="btn wa small" href="${wa}" target="_blank" rel="noopener" data-wa="${lead.id}">WhatsApp</a>` : ''}
                  <button class="btn ghost small" data-done="${lead.id}">Feito</button>
                </div>
              </div>
            `;
          })
          .join('')}
      </section>`
    )
    .join('');
}

/* ---------- Navigation ---------- */

function setView(view, { updateHash = true } = {}) {
  if (!['pipeline', 'conversations', 'leads', 'followups', 'metrics', 'collect', 'automation', 'ai', 'settings', 'users'].includes(view)) view = 'pipeline';
  if (view === 'users' && state.me && !state.me.isAdmin) view = 'pipeline';
  state.view = view;
  if (updateHash && window.location.hash !== `#${view}`) {
    history.replaceState(null, '', `#${view}`);
  }

  $$('.nav-item[data-view]').forEach((button) => {
    button.classList.toggle('active', button.dataset.view === view);
  });
  const leadsGroup = ['pipeline', 'leads', 'followups'].includes(view);
  $$('[data-group="leads"]').forEach((button) => button.classList.toggle('active', leadsGroup));
  document.body.dataset.view = view;
  closeMenu();
  $$('.view').forEach((section) => section.classList.add('hidden'));
  const viewEl = $(`#${view}-view`);
  viewEl.classList.remove('hidden', 'enter');
  void viewEl.offsetWidth; // reinicia a animação de entrada
  viewEl.classList.add('enter');
  clearTimeout(viewEl._enterTimer);
  viewEl._enterTimer = setTimeout(() => viewEl.classList.remove('enter'), 900);
  requestAnimationFrame(placeIndicators);

  const showStats = ['pipeline', 'leads', 'followups'].includes(view);
  $('#stats').classList.toggle('hidden', !showStats);
  $('#filters').classList.toggle('hidden', !['pipeline', 'leads'].includes(view));

  const titles = {
    pipeline: ['Pipeline', 'Arraste os cards para mudar o estágio do lead.'],
    leads: ['Todos os leads', 'Busque, filtre e abra a ficha de qualquer lead.'],
    followups: ['Follow-ups', 'Contatos que você agendou. Atrasados aparecem primeiro.'],
    collect: ['Coletar leads', 'Busque no Google e traga contatos prontos para o CRM.'],
    automation: ['Automação', 'Primeiro contato automático pelo WhatsApp oficial, com limites e intervalos.'],
    conversations: ['Conversas', 'Seu WhatsApp de vendas, direto no CRM.'],
    metrics: ['Métricas', 'Quem respondeu, o que vendeu e o que fazer agora.'],
    ai: ['IA vendedora', 'O que a IA sabe sobre você para conversar com os leads.'],
    settings: ['Configurações', 'Chave da API, padrões, WhatsApp e espelho no Google Sheets.'],
    users: ['Usuários', 'Todo mundo cadastrado no Onigiri, de todas as equipes.'],
  };
  $('#view-title').textContent = leadsGroup ? 'Leads' : titles[view][0];
  $('#view-sub').textContent = titles[view][1];

  if (view === 'followups') {
    state.filters.follow = 'pending';
    state.filters.sort = 'follow';
    syncFilterInputs();
    loadLeads().catch((error) => toast(error.message, 'error'));
  } else if (view === 'collect') {
    fillCollectDefaults();
    renderRecipes();
    api('/api/cnpj')
      .then((info) => {
        $('#seg-cnpj')?.classList.toggle('hidden', !info.supported);
        renderRecipes();
      })
      .catch(() => {});
  } else if (view === 'automation') {
    loadAutomation()
      .then(() => fillAutomationForm())
      .catch((error) => toast(error.message, 'error'));
  } else if (view === 'conversations') {
    loadConversations();
  } else if (view === 'metrics') {
    loadMetrics($('#metrics-view'), {
      api,
      toast,
      openLead,
      openChat: (id) => {
        setView('conversations');
        openChat(id);
      },
    });
  } else if (view === 'ai') {
    loadKnowledge().catch((error) => toast(error.message, 'error'));
  } else if (view === 'users') {
    loadAdminUsers().catch((error) => toast(error.message, 'error'));
  } else if (view === 'settings') {
    fillSettingsForm();
    refreshSheetsStatus();
  } else if (state.filters.follow === 'pending' && view !== 'followups') {
    state.filters.follow = '';
    state.filters.sort = 'recent';
    syncFilterInputs();
    loadLeads().catch((error) => toast(error.message, 'error'));
  }
}

function syncFilterInputs() {
  $('#global-search').value = state.filters.q;
  $('#filter-status').value = state.filters.status;
  $('#filter-tag').value = state.filters.tag;
  $('#filter-follow').value = state.filters.follow;
  $('#filter-sort').value = state.filters.sort;
  $('#clear-filters').classList.toggle(
    'hidden',
    !state.filters.q && state.filters.status === 'todos' && !state.filters.tag && !state.filters.follow
  );
}

/* ---------- Drawer ---------- */

function showDrawer() {
  $('#drawer').classList.remove('closing', 'hidden');
  $('#drawer-backdrop').classList.remove('closing');
  $('#drawer-backdrop').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function hideDrawer() {
  if (state.activeLead) flushNotes();
  state.activeLead = null;
  state.notesDirty = false;
  const drawer = $('#drawer');
  const backdrop = $('#drawer-backdrop');
  document.body.style.overflow = '';
  if (reduceMotion()) {
    drawer.classList.add('hidden');
    backdrop.classList.add('hidden');
  } else {
    drawer.classList.add('closing');
    backdrop.classList.add('closing');
    setTimeout(() => {
      drawer.classList.add('hidden');
      backdrop.classList.add('hidden');
      drawer.classList.remove('closing');
      backdrop.classList.remove('closing');
    }, 220);
  }
}

async function openLead(id) {
  try {
    const lead = await api(`/api/leads/${id}`);
    state.activeLead = lead;
    renderDrawer();
    showDrawer();
  } catch (error) {
    toast(error.message, 'error');
  }
}

function renderDrawer() {
  const lead = state.activeLead;
  if (!lead) return;

  $('#drawer-category').textContent = lead.category || SOURCE_LABELS[lead.source] || 'Lead';
  $('#drawer-name').textContent = lead.name;
  $('#drawer-rating').textContent = lead.rating
    ? `★ ${String(lead.rating).replace('.', ',')}${lead.reviews ? ` · ${lead.reviews} avaliações` : ''}`
    : 'Sem avaliação no Google';

  const waLink = $('#drawer-whatsapp');
  waLink.classList.toggle('disabled', !lead.phone);
  const call = $('#drawer-call');
  call.href = lead.phone ? `tel:+${String(lead.phone).replace(/\D/g, '')}` : '#';
  call.classList.toggle('disabled', !lead.phone);
  const maps = $('#drawer-maps');
  maps.href = safeUrl(lead.maps_url) || '#';
  maps.classList.toggle('disabled', !safeUrl(lead.maps_url));
  const site = $('#drawer-site');
  site.href = safeUrl(lead.website) || '#';
  site.classList.toggle('disabled', !safeUrl(lead.website));

  $('#drawer-status').value = lead.status;
  $('#drawer-value').value = Number(lead.value) || '';
  $('#drawer-followup').value = dateOnly(lead.follow_up_at);
  $('#drawer-phone').textContent = prettyPhone(lead.phone) || '—';
  $('#drawer-address').textContent = lead.address || '—';
  if (!state.notesDirty) $('#drawer-notes').value = lead.notes || '';
  setNotesStatus('Salvo automaticamente.');

  const optOut = $('#drawer-optout');
  if (optOut) {
    optOut.textContent = lead.opt_out ? 'Voltar a contatar' : 'Não contatar';
    optOut.classList.toggle('active', Boolean(lead.opt_out));
  }

  const retry = $('#drawer-retry');
  if (retry) retry.classList.toggle('hidden', !(lead.auto_error && !lead.auto_sent_at));
  const autoNote = $('#drawer-auto-note');
  if (autoNote) {
    const parts = [];
    if (lead.auto_sent_at) parts.push(`Contato automático em ${dateTime(lead.auto_sent_at)}.`);
    if (lead.auto_error) parts.push(`Falha: ${lead.auto_error}`);
    if (lead.opt_out) parts.push('Marcado como não contatar.');
    autoNote.textContent = parts.join(' ');
    autoNote.classList.toggle('hidden', !parts.length);
    autoNote.classList.toggle('error', Boolean(lead.auto_error));
  }

  const tags = Array.isArray(lead.tags) ? lead.tags : [];
  $('#tag-editor').innerHTML = tags
    .map(
      (tag) =>
        `<span class="tag">${esc(tag)}<button type="button" data-remove-tag="${esc(tag)}" aria-label="Remover tag">×</button></span>`
    )
    .join('');

  const activities = lead.activities || [];
  renderAuditBox(lead);
  $('#drawer-timeline').innerHTML = activities.length
    ? activities
        .map(
          (activity) => `
          <div class="timeline-item ${activity.type === 'sistema' ? 'system' : ''}">
            <div class="timeline-meta"><strong>${esc(ACTIVITY_LABELS[activity.type] || activity.type)}</strong><span>${esc(dateTime(activity.created_at))}</span></div>
            <p>${esc(activity.content)}</p>
          </div>`
        )
        .join('')
    : '<div class="timeline-empty">Nenhuma interação registrada ainda.</div>';
}

function setNotesStatus(text, isError = false) {
  const el = $('#notes-status');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('error', isError);
}

let notesTimer = null;

function flushNotes({ silent = true } = {}) {
  if (!state.activeLead) return;
  const textarea = $('#drawer-notes');
  const value = textarea.value;
  const lead = state.activeLead;
  if (value === (lead.notes || '')) {
    if (state.notesDirty) {
      state.notesDirty = false;
      setNotesStatus('Salvo localmente.');
    }
    return;
  }

  clearTimeout(notesTimer);
  const previous = lead.notes || '';
  lead.notes = value;
  setNotesStatus('Salvando...');

  fetch(`/api/leads/${lead.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ notes: value }),
    keepalive: true,
  })
    .then((response) => {
      if (!response.ok) throw new Error('Falha ao salvar');
      return response.json();
    })
    .then((updated) => {
      const row = state.leads.find((item) => item.id === updated.id);
      if (row) row.notes = updated.notes;
      if (state.activeLead?.id === updated.id) {
        state.activeLead.notes = updated.notes;
        if ($('#drawer-notes').value === updated.notes) {
          state.notesDirty = false;
          setNotesStatus('Salvo localmente.');
        }
      }
      if (!silent) toast('Observações salvas.', 'success');
    })
    .catch(() => {
      lead.notes = previous;
      state.notesDirty = true;
      setNotesStatus('Não foi possível salvar.', true);
      toast('Não foi possível salvar as observações.', 'error');
    });
}

/** Ganho sem valor → pergunta o valor. Perdido → pergunta o motivo. Alimenta as Métricas. */
async function askAfterStatus(lead, status) {
  if (!lead) return;
  const patch = await askOutcome(lead, status);
  if (!patch) return;
  try {
    const updated = await api(`/api/leads/${lead.id}`, { method: 'PATCH', body: JSON.stringify(patch) });
    if (state.activeLead?.id === lead.id) {
      state.activeLead = updated;
      renderDrawer();
    }
    if (state.chat.lead?.id === lead.id) state.chat.lead = updated;
    toast(patch.value ? 'Venda registrada. 🎉' : 'Motivo salvo.', 'success');
    loadAll({ quiet: true });
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function patchLead(payload, successMessage) {
  if (!state.activeLead) return;
  try {
    const lead = await api(`/api/leads/${state.activeLead.id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    state.activeLead = lead;
    renderDrawer();
    await loadAll({ quiet: true });
    if (successMessage) toast(successMessage, 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

/* ---------- Collection ---------- */

function providerHint() {
  const value = $('#collect-provider').value;
  const hasKey = Boolean(state.settings?.hasPlacesKey);
  if (value === 'places' && !hasKey) {
    return 'Você ainda não salvou uma chave. Cole a chave em Configurações para usar a API oficial.';
  }
  if (value === 'places') return 'Usa a Google Places API oficial (cota gratuita mensal do Google).';
  if (value === 'maps') return 'Grátis: abre o Google Maps e lê cada ficha (~2s por lead).';
  return hasKey
    ? 'Automático: vai usar a Google Places API porque você tem uma chave salva.'
    : 'Automático: sem chave, usa o Google Maps grátis por scraping.';
}

function fillCollectDefaults() {
  if (!$('#collect-query').value) $('#collect-query').focus({ preventScroll: true });
  if (state.settings) {
    if (!state.settings.hasPlacesKey) {
      $('#collect-provider').value = state.settings.defaultProvider === 'places' ? 'auto' : state.settings.defaultProvider;
    } else if (!state.collectTouched) {
      $('#collect-provider').value = state.settings.defaultProvider || 'auto';
    }
    if (!$('#collect-location').value) $('#collect-location').value = state.settings.defaultLocation || '';
    if (!$('#collect-limit').value) $('#collect-limit').value = state.settings.collectLimit || 20;
  }
  $('#provider-hint').textContent = providerHint();
}

function renderCollectProgress(job) {
  $('#collect-progress').classList.remove('hidden');
  $('#collect-bar').style.width = `${job.pct || 0}%`;
  $('#collect-pct').textContent = `${job.pct || 0}%`;
  $('#collect-status').textContent = job.message || 'Trabalhando...';
  const log = $('#collect-log');
  log.innerHTML = (job.log || [])
    .map((entry) => `<li>${esc(entry.message)}</li>`)
    .join('');
  log.scrollTop = log.scrollHeight;

  if (job.status === 'done' || job.status === 'error') {
    state.jobRunning = false;
    $('#collect-start').disabled = false;
    $('#collect-start').textContent = 'Começar coleta';
    $('#collect-again').classList.remove('hidden');
    const summary = $('#collect-summary');
    summary.classList.remove('hidden');
    if (job.status === 'error') {
      summary.classList.add('error');
      summary.textContent = `Erro: ${job.error}`;
    } else {
      summary.classList.remove('error');
      const providerLabel =
        job.provider === 'ecommerce'
          ? `${job.engine || 'busca'} (${job.searches || 0} buscas)`
          : job.provider === 'meta'
          ? 'Biblioteca de Anúncios da Meta'
          : job.provider === 'cnpj'
            ? 'Receita Federal (empresas novas)'
            : job.provider === 'places'
            ? 'Google Places API'
            : 'Google Maps';
      summary.innerHTML = `${job.created} lead(s) novo(s) · ${job.updated} atualizado(s) via ${providerLabel}. <button class="btn ghost small" data-go-pipeline="1">Ver pipeline</button>`;
      loadAll({ quiet: true });
    }
  }
}

async function pollCollect(jobId) {
  const tick = async () => {
    try {
      const job = await api(`/api/collect/${jobId}`);
      renderCollectProgress(job);
      if (job.status === 'running') setTimeout(tick, 2000);
    } catch (error) {
      state.jobRunning = false;
      toast(error.message, 'error');
    }
  };
  tick();
}

function setCollectSource(source) {
  state.collectSource = source;
  const shop = source === 'shop';
  const cnpj = source === 'cnpj';
  const meta = source === 'meta';
  $$('.seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.source === source);
    b.setAttribute('aria-selected', String(b.dataset.source === source));
  });
  $$('.shop-only').forEach((el) => el.classList.toggle('hidden', !(shop || (meta && el.classList.contains('meta-too')))));
  $$('.cnpj-only').forEach((el) => el.classList.toggle('hidden', !cnpj));
  $$('.local-only').forEach((el) => el.classList.toggle('hidden', !(source === 'local' || (cnpj && el.classList.contains('cnpj-too')))));
  $('#collect-query').required = !cnpj;
  $('#collect-query-label').textContent = shop || meta ? 'O que a loja vende' : cnpj ? 'Atividade ou nome (opcional)' : 'O que buscar';
  $('#collect-query').placeholder = shop || meta
    ? 'Ex: moda fitness, cosméticos naturais, suplementos'
    : cnpj
      ? 'Ex: estética, pizzaria, odontologia, roupas'
      : 'Ex: clínicas de estética, pizzarias, advogados';
  $('#collect-intro').textContent = meta
    ? 'Marcas com anúncio ativo agora no Facebook/Instagram (Biblioteca de Anúncios pública). Já têm verba: o robô entra em cada loja e traz WhatsApp, e-mail, Instagram e plataforma. Ignora gigantes e quem já está no CRM.'
    : shop
    ? 'Encontra lojas virtuais brasileiras do nicho, entra em cada uma e traz WhatsApp, e-mail, Instagram, CNPJ e plataforma. Depois o CRM diagnostica o site sozinho.'
    : cnpj
      ? 'Empresas que acabaram de abrir, direto da base pública da Receita Federal: nome, atividade, telefone, e-mail e endereço. Quem acabou de abrir ainda não tem site.'
      : 'Busque um nicho e uma cidade. O CRM traz nome, telefone, site, endereço e avaliação, e ignora duplicados automaticamente.';
  renderEngineBox();
  if (cnpj) loadCnpjBox();
}

// Receitas do perfil da equipe: um clique preenche busca, fonte e filtros; só falta a cidade.
function renderRecipes() {
  const box = $('#collect-recipes');
  if (!box) return;
  const cnpjOn = !$('#seg-cnpj')?.classList.contains('hidden');
  const list = profile(perfil()).recipes.filter((r) => r.source !== 'cnpj' || cnpjOn);
  box.classList.toggle('hidden', !list.length);
  box.innerHTML = list.length
    ? `<span class="field-label">Atalhos para ${esc(profile(perfil()).short.toLowerCase())}</span>
       <div class="recipe-chips">${list.map((r, i) => `<button type="button" class="recipe-chip" data-recipe="${i}">${esc(r.label)}</button>`).join('')}</div>`
    : '';
  box.onclick = (event) => {
    const btn = event.target.closest('[data-recipe]');
    if (!btn) return;
    applyRecipe(list[Number(btn.dataset.recipe)]);
    $$('.recipe-chip').forEach((b) => b.classList.toggle('on', b === btn));
  };
}

// "Só quem anuncia" e "Só quem NÃO anuncia" não combinam: marcar um desmarca o outro.
document.addEventListener('change', (event) => {
  if (event.target.id === 'collect-only-ads' && event.target.checked) $('#collect-no-ads').checked = false;
  if (event.target.id === 'collect-no-ads' && event.target.checked) $('#collect-only-ads').checked = false;
});

function applyRecipe(r) {
  setCollectSource(r.source);
  $('#collect-query').value = r.query || '';
  if (r.source === 'shop') {
    $('#collect-only-ads').checked = Boolean(r.onlyAds);
    $('#collect-no-ads').checked = Boolean(r.noAds);
  }
  if (r.source === 'cnpj' && r.ramo) $('#collect-ramo').value = r.ramo;
  const city = $('#collect-location');
  if (r.source !== 'shop' && city && !city.value.trim()) city.focus();
  else $('#collect-start').focus();
}

function renderEngineBox() {
  const box = $('#engine-box');
  if (!box) return;
  const s = state.settings || {};
  if (s.hasSerperKey || s.hasBraveKey) {
    box.innerHTML = `<span class="engine ok">● Busca: ${s.hasSerperKey ? 'Google via Serper' : 'Brave Search'}</span>`;
    return;
  }
  box.innerHTML = `<div class="engine warn">
      <strong>Sem chave de busca, o resultado fica fraco.</strong>
      Crie uma chave grátis em <a href="https://serper.dev" target="_blank" rel="noopener">serper.dev</a> (2.500 buscas, sem cartão) e cole aqui:
      <div class="engine-key"><input id="engine-key-input" type="password" placeholder="Chave do Serper" autocomplete="off" /><button type="button" class="btn small" id="engine-key-save">Salvar</button></div>
    </div>`;
}

async function startCollect(event) {
  event.preventDefault();
  if (state.jobRunning) return;
  const query = $('#collect-query').value.trim();
  const location = $('#collect-location').value.trim();
  const limit = Number($('#collect-limit').value) || 20;
  const shop = state.collectSource === 'shop';
  const cnpj = state.collectSource === 'cnpj';
  const meta = state.collectSource === 'meta';
  const provider = cnpj ? 'cnpj' : shop ? 'ecommerce' : meta ? 'meta' : $('#collect-provider').value;
  const ramo = cnpj ? $('#collect-ramo').value : '';
  const days = cnpj ? Number($('#collect-days').value) : undefined;
  const mei = cnpj && $('#collect-mei').checked;
  const platforms = shop || meta ? $$('#collect-platforms input:checked').map((i) => i.value) : [];
  const onlyAds = shop && Boolean($('#collect-only-ads')?.checked);
  const noAds = shop && !onlyAds && Boolean($('#collect-no-ads')?.checked);
  if (!query && !(cnpj && ramo)) return toast(cnpj ? 'Escolha um ramo ou digite uma atividade.' : 'Informe o que buscar.', 'error');

  state.jobRunning = true;
  $('#collect-start').disabled = true;
  $('#collect-start').textContent = 'Coletando...';
  $('#collect-log').innerHTML = '';
  $('#collect-summary').classList.add('hidden');
  $('#collect-again').classList.add('hidden');
  $('#collect-progress').classList.remove('hidden');
  $('#collect-bar').style.width = '2%';
  $('#collect-status').textContent = 'Enviando busca...';
  $('#collect-pct').textContent = '2%';

  try {
    const response = await api('/api/collect', {
      method: 'POST',
      body: JSON.stringify({ query, location, limit, provider, platforms, onlyAds, noAds, ramo, days, mei }),
    });
    state.jobId = response.jobId;
    pollCollect(response.jobId);
  } catch (error) {
    state.jobRunning = false;
    $('#collect-start').disabled = false;
    $('#collect-start').textContent = 'Começar coleta';
    $('#collect-summary').classList.remove('hidden');
    $('#collect-summary').classList.add('error');
    $('#collect-summary').textContent = error.message;
  }
}

/* ---------- Settings ---------- */

function renderPerfilPick() {
  const box = $('#settings-perfil');
  if (!box) return;
  const current = perfil();
  box.innerHTML = Object.entries(PROFILES)
    .map(
      ([key, p]) => `<label class="perfil-card ${key === current ? 'on' : ''}">
        <input type="radio" name="perfil" value="${key}" ${key === current ? 'checked' : ''} />
        <strong>${esc(p.label)}</strong><span>${esc(p.about)}</span>
      </label>`
    )
    .join('');
}

function fillSettingsForm() {
  const settings = state.settings;
  if (!settings) return;
  renderPerfilPick();
  $('#settings-key').value = '';
  $('#settings-key').placeholder = settings.hasPlacesKey ? 'Chave salva — digite outra para substituir' : 'AIza...';
  $('#key-hint').textContent = settings.hasPlacesKey
    ? 'Chave salva. Ela não é exibida por segurança.'
    : 'Opcional. Sem chave, a coleta usa o Google Maps grátis.';
  $('#settings-provider').value = settings.defaultProvider || 'auto';
  $('#settings-limit').value = settings.collectLimit || 20;
  $('#settings-location').value = settings.defaultLocation || '';
  $('#settings-sheets-id').value = settings.sheetsSpreadsheetId || '';
  $('#settings-sheets-tab').value = settings.sheetsTab || 'Leads';
  $('#settings-sheets-creds').value = settings.sheetsServiceAccount || '';
  $('#settings-sheets-auto').checked = Boolean(settings.sheetsAutoSync);
  $('#settings-wa-so-leads').checked = Boolean(settings.waSoLeads);
  $('#remove-key').classList.toggle('hidden', !settings.hasPlacesKey);
  $('#settings-serper').value = '';
  $('#settings-brave').value = '';
  $('#serper-hint').textContent = settings.hasSerperKey
    ? 'Chave salva ✓ (deixe em branco para manter).'
    : 'Grátis em serper.dev (2.500 buscas, sem cartão). Usa os resultados do Google.';
  $('#brave-hint').textContent = settings.hasBraveKey ? 'Chave salva ✓' : 'Usada só se não houver chave do Serper.';
}

function settingsPayload() {
  const payload = {
    defaultProvider: $('#settings-provider').value,
    collectLimit: Number($('#settings-limit').value) || 20,
    defaultLocation: $('#settings-location').value.trim(),
    sheetsSpreadsheetId: $('#settings-sheets-id').value.trim(),
    sheetsTab: $('#settings-sheets-tab').value.trim() || 'Leads',
    sheetsServiceAccount: $('#settings-sheets-creds').value.trim(),
    sheetsAutoSync: $('#settings-sheets-auto').checked,
    waSoLeads: $('#settings-wa-so-leads').checked,
    perfil: document.querySelector('#settings-perfil input[name="perfil"]:checked')?.value || perfil(),
  };
  const key = $('#settings-key').value.trim();
  if (key) payload.googlePlacesApiKey = key;
  const serper = $('#settings-serper').value.trim();
  if (serper) payload.serperApiKey = serper;
  const brave = $('#settings-brave').value.trim();
  if (brave) payload.braveApiKey = brave;
  return payload;
}

async function refreshSheetsStatus() {
  try {
    state.sheets = await api('/api/sheets');
  } catch {
    state.sheets = null;
  }
  renderSheetsStatus();
}

function renderSheetsStatus() {
  const el = $('#sheets-status');
  if (!el) return;
  const sheets = state.sheets;
  if (!sheets) {
    el.textContent = '';
    return;
  }
  const missing = [];
  if (!sheets.spreadsheetId) missing.push('o link da planilha');
  if (!sheets.hasCredentials) missing.push('o JSON da conta de serviço');
  if (missing.length) {
    el.classList.remove('error');
    el.textContent = `Falta ${missing.join(' e ')} para o espelho funcionar.`;
    return;
  }
  if (sheets.lastError) {
    el.classList.add('error');
    el.textContent = `Último envio falhou: ${sheets.lastError}`;
    return;
  }
  el.classList.remove('error');
  const parts = [`${sheets.leadCount} lead(s) na aba "${sheets.tab}"`];
  if (sheets.lastSyncAt) parts.push(`último envio ${dateTime(sheets.lastSyncAt)}`);
  parts.push(sheets.autoSync ? 'sincronização automática ligada' : 'sincronização manual');
  el.textContent = parts.join(' · ');
}

async function saveSettings(event) {
  event.preventDefault();
  try {
    const before = perfil();
    state.settings = await api('/api/settings', { method: 'PUT', body: JSON.stringify(settingsPayload()) });
    fillSettingsForm();
    if (perfil() !== before) {
      // perfil novo: selos, ordem, mensagens e receitas de coleta mudam
      await Promise.all([loadAll({ quiet: true }), loadAutomation().catch(() => {})]);
      renderRecipes();
    }
    $('#provider-hint').textContent = providerHint();
    await refreshSheetsStatus();
    toast('Configurações salvas.', 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

/* ---------- Automation ---------- */

async function loadAutomation() {
  state.automation = await api('/api/automation');
  state.autoLastEventAt = state.automation.lastEventAt || state.autoLastEventAt;
  renderAutomation();
  renderNav();
  return state.automation;
}

function fillAutomationForm() {
  const a = state.automation;
  if (!a) return;
  $('#auto-limit').value = a.dailyLimit;
  $('#auto-max-errors').value = a.maxErrors;
  $('#auto-min-delay').value = a.minDelay;
  $('#auto-max-delay').value = a.maxDelay;
  $('#auto-window-start').value = a.windowStart;
  $('#auto-window-end').value = a.windowEnd;
  $('#auto-weekdays').checked = a.weekdaysOnly;
  $('#auto-dry').checked = a.dryRun;
  $('#auto-owner').value = a.ownerName || '';
  for (const key of ['none', 'weak', 'site']) $(`#auto-tpl-${key}`).value = a.templates?.[key] || '';
  renderTemplatePreviews();
}

function autoStatusPill(label, value, tone = '') {
  return `<div class="auto-pill ${tone}"><span>${label}</span><strong>${value}</strong></div>`;
}

function renderAutomation() {
  const a = state.automation;
  if (!a) return;

  const toggle = $('#auto-toggle');
  if (toggle) toggle.textContent = a.enabled ? 'Pausar automação' : 'Iniciar automação';
  const runButton = $('#auto-run-once');
  if (runButton) runButton.textContent = a.dryRun ? 'Testar próximo (dry-run)' : 'Enviar próximo agora';

  const statusEl = $('#auto-status');
  if (statusEl) {
    const nextInfo = a.nextSendIn > 0 ? `${a.nextSendIn}s` : '—';
    statusEl.innerHTML = `
      <div class="auto-pills">
        ${autoStatusPill(a.robotName || 'Mac do robô', a.robotOnline ? 'online' : 'offline', a.robotOnline ? 'ok' : 'warn')}
        ${autoStatusPill('Estado', a.enabled ? 'ativa' : 'pausada', a.enabled ? 'ok' : '')}
        ${autoStatusPill('WhatsApp', a.whatsappReady ? 'conectado' : 'desconectado', a.whatsappReady ? 'ok' : 'warn')}
        ${autoStatusPill('Hoje', `${a.sentToday}/${a.dailyLimit}`)}
        ${autoStatusPill('Na fila', a.queueCount)}
        ${autoStatusPill('Próximo envio', a.sending ? 'enviando...' : nextInfo)}
        ${autoStatusPill('Horário', a.withinWindow ? 'na janela' : 'fora da janela', a.withinWindow ? 'ok' : 'warn')}
      </div>
      ${a.dryRun ? '<p class="hint warn-text">Modo teste ligado: nada é enviado de verdade.</p>' : ''}
      ${a.pausedReason && !a.enabled ? `<p class="hint error">${esc(a.pausedReason)}</p>` : ''}
      ${a.lastError && a.enabled ? `<p class="hint error">${esc(a.lastError)}</p>` : ''}
    `;
  }

  renderWaConnect(a);

  const queueEl = $('#auto-queue');
  if (queueEl) {
    queueEl.innerHTML = a.preview
      ? `<p class="muted">Próximo: <strong>${esc(a.preview.name)}</strong> · ${esc(prettyPhone(a.preview.phone))}</p>
         <div class="auto-preview">${esc(a.preview.message)}</div>`
      : '<p class="muted">Fila vazia. Todo lead novo já foi contatado.</p>';
  }

  const logEl = $('#auto-log');
  if (logEl) {
    logEl.innerHTML = (a.logs || [])
      .map((entry) => `<li class="${entry.level}"><span>${esc(dateTime(entry.at))}</span> ${esc(entry.message)}</li>`)
      .join('');
  }
}

// Números de WhatsApp da equipe: cada um com estado, QR (quando precisa escanear) e ações.
const WA_STATUS = { connected: ['conectado', 'ok'], qr: ['esperando QR', 'warn'], connecting: ['conectando', ''], off: ['desligado', 'warn'] };
function renderWaConnect(a) {
  const el = $('#wa-connect');
  if (!el) return;
  const numbers = a.numbers || [];
  const many = numbers.length > 1;
  let html = '';
  if (!a.robotOnline) {
    html += `<p class="hint warn-text">O ${esc(a.robotName || 'Mac do robô')} está offline. Coleta, diagnóstico, IA e WhatsApp rodam nele e voltam quando ele estiver ligado.</p>`;
  }
  html += '<ul class="wa-numbers">';
  for (const n of numbers) {
    const [label, tone] = a.robotOnline ? WA_STATUS[n.status] || [n.status, ''] : ['offline', 'warn'];
    const phone = n.me || n.phone;
    html += `<li class="wa-number" data-id="${n.id}">
      <div class="wa-number-head">
        <input class="wa-label" data-action="rename" value="${esc(n.label)}" maxlength="40" aria-label="Nome do número" />
        <span class="wa-phone">${phone ? esc(prettyPhone(phone)) : 'sem número ainda'}</span>
        <span class="wa-badge ${tone}">${esc(label)}</span>
        ${n.isDefault ? (many ? '<span class="wa-badge">padrão</span>' : '') : '<button class="link-btn" type="button" data-action="default">Tornar padrão</button>'}
        ${a.robotOnline ? `<button class="link-btn" type="button" data-action="reset">${n.ready ? 'Trocar número' : 'Novo QR'}</button>` : ''}
        <button class="link-btn danger" type="button" data-action="remove">Remover</button>
      </div>
      ${
        a.robotOnline && n.status === 'qr' && n.qr
          ? `<div class="wa-qr">
              <img src="${n.qr}" alt="QR code do WhatsApp ${esc(n.label)}" width="220" height="220" />
              <ol>
                <li>Abra o WhatsApp no celular do número <strong>${esc(n.label)}</strong>.</li>
                <li>Toque em <strong>Aparelhos conectados</strong> → <strong>Conectar aparelho</strong>.</li>
                <li>Aponte a câmera para este QR.</li>
              </ol>
            </div>`
          : n.error && !n.ready
            ? `<p class="hint">${esc(n.error)}</p>`
            : ''
      }
    </li>`;
  }
  html += '</ul>';
  if (!numbers.length) html += '<p class="hint">Nenhum WhatsApp ligado ainda.</p>';
  html += `<form class="wa-add" id="wa-add">
      <input id="wa-add-label" placeholder="Nome do número (ex: Comercial)" maxlength="40" />
      <button class="btn small" type="submit">Adicionar número</button>
    </form>
    ${many ? '<p class="hint">Cada conversa continua no número que falou com o lead. Lead novo e automação usam o padrão.</p>' : ''}`;
  if (el.dataset.html !== html && !el.contains(document.activeElement)) {
    el.dataset.html = html;
    el.innerHTML = html;
  }
}

async function waNumbersAction(fn, success) {
  try {
    await fn();
    if (success) toast(success, 'success');
    state.automation = await api('/api/automation');
    renderAutomation();
  } catch (error) {
    toast(error.message, 'error');
  }
}

document.addEventListener('submit', (event) => {
  if (event.target.id !== 'wa-add') return;
  event.preventDefault();
  const input = $('#wa-add-label');
  const label = input.value.trim();
  input.blur();
  waNumbersAction(
    () => api('/api/wa-numbers', { method: 'POST', body: JSON.stringify({ label }) }),
    'Número adicionado. O QR aparece aqui em alguns segundos.'
  );
});

document.addEventListener('change', (event) => {
  const input = event.target.closest('.wa-label');
  if (!input) return;
  const id = input.closest('.wa-number').dataset.id;
  input.blur();
  waNumbersAction(() => api(`/api/wa-numbers/${id}`, { method: 'PATCH', body: JSON.stringify({ label: input.value }) }));
});

document.addEventListener('click', (event) => {
  const button = event.target.closest('.wa-number [data-action]');
  if (!button || button.dataset.action === 'rename') return;
  const id = Number(button.closest('.wa-number').dataset.id);
  const action = button.dataset.action;
  if (action === 'default') {
    return waNumbersAction(() => api(`/api/wa-numbers/${id}`, { method: 'PATCH', body: JSON.stringify({ isDefault: true }) }));
  }
  // desconectar/remover pede um segundo clique
  if (!button.dataset.armed) {
    button.dataset.armed = '1';
    const original = button.textContent;
    button.textContent = action === 'remove' ? 'Clique de novo para remover' : 'Clique de novo para desconectar';
    setTimeout(() => {
      delete button.dataset.armed;
      button.textContent = original;
    }, 4000);
    return;
  }
  if (action === 'reset') {
    return waNumbersAction(
      () => api('/api/automation/reset-whatsapp', { method: 'POST', body: JSON.stringify({ waNumberId: id }) }),
      'Gerando um QR novo. Ele aparece aqui em alguns segundos.'
    );
  }
  if (action === 'remove') {
    return waNumbersAction(() => api(`/api/wa-numbers/${id}`, { method: 'DELETE' }), 'Número removido.');
  }
});

async function saveAutomationSettings() {
  try {
    state.automation = await api('/api/automation/settings', {
      method: 'PUT',
      body: JSON.stringify({
        dailyLimit: Number($('#auto-limit').value) || 5,
        maxErrors: Number($('#auto-max-errors').value) || 3,
        minDelay: Number($('#auto-min-delay').value) || 90,
        maxDelay: Number($('#auto-max-delay').value) || 180,
        windowStart: $('#auto-window-start').value.trim(),
        windowEnd: $('#auto-window-end').value.trim(),
        weekdaysOnly: $('#auto-weekdays').checked,
        dryRun: $('#auto-dry').checked,
        ownerName: $('#auto-owner').value,
        templates: {
          none: $('#auto-tpl-none').value,
          weak: $('#auto-tpl-weak').value,
          site: $('#auto-tpl-site').value,
        },
      }),
    });
    renderAutomation();
    fillAutomationForm();
    toast('Regras salvas.', 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function pollAutomation({ silent = true } = {}) {
  try {
    const automation = await api('/api/automation');
    state.automation = automation;
    renderAutomation();
    renderNav();
    if (automation.lastEventAt && automation.lastEventAt !== state.autoLastEventAt) {
      const first = !state.autoLastEventAt;
      state.autoLastEventAt = automation.lastEventAt;
      if (!first) {
        await loadAll({ quiet: true });
        toast('Lead contatado automaticamente.', 'success');
      }
    }
  } catch (error) {
    if (!silent) toast(error.message, 'error');
  }
}

/* ---------- New lead ---------- */

function openNewModal() {
  $('#new-form').reset();
  $('#modal-backdrop').classList.remove('hidden');
  $('#new-modal').classList.remove('hidden');
  $('#new-name').focus();
  document.body.style.overflow = 'hidden';
}

function closeNewModal() {
  $('#modal-backdrop').classList.add('hidden');
  $('#new-modal').classList.add('hidden');
  document.body.style.overflow = '';
}

async function createLead(event) {
  event.preventDefault();
  const payload = {
    name: $('#new-name').value.trim(),
    phone: $('#new-phone').value.trim(),
    category: $('#new-category').value.trim(),
    address: $('#new-address').value.trim(),
    website: $('#new-website').value.trim(),
    status: $('#new-status').value,
    value: Number($('#new-value').value) || 0,
    followUpAt: $('#new-followup').value || null,
    tags: $('#new-tags')
      .value.split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
    notes: $('#new-notes').value.trim(),
  };
  if (!payload.name) return toast('Informe o nome do lead.', 'error');
  try {
    const lead = await api('/api/leads', { method: 'POST', body: JSON.stringify(payload) });
    closeNewModal();
    toast('Lead criado.', 'success');
    await loadAll({ quiet: true });
    openLead(lead.id);
  } catch (error) {
    toast(error.message, 'error');
  }
}

/* ---------- Movimento ---------- */

const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Fundo que desliza até a aba ativa (pílula e abas de Leads), como no Arc.
function placeIndicators() {
  for (const container of $$('.pill, .seg')) {
    let ind = container.querySelector(':scope > .nav-ind');
    if (!ind) {
      ind = document.createElement('span');
      ind.className = 'nav-ind';
      container.prepend(ind);
    }
    const active = container.querySelector(':scope > .nav-item.active');
    if (!active || !active.offsetWidth) {
      ind.style.opacity = '0';
      continue;
    }
    ind.style.opacity = '1';
    ind.style.width = `${active.offsetWidth}px`;
    ind.style.height = `${active.offsetHeight}px`;
    ind.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
    if (!container.classList.contains('ind-ready')) requestAnimationFrame(() => container.classList.add('ind-ready'));
  }
}
window.addEventListener('resize', () => requestAnimationFrame(placeIndicators));
// contadores aparecem e somem e mudam a largura das abas: o indicador acompanha
if ('ResizeObserver' in window) {
  const ro = new ResizeObserver(() => requestAnimationFrame(placeIndicators));
  document.querySelectorAll('.pill > .nav-item, .seg > .nav-item').forEach((el) => ro.observe(el));
}
document.fonts?.ready.then(placeIndicators);

// Números que contam até o valor novo.
const numMemory = new Map();
function animateNumbers(root) {
  for (const el of root.querySelectorAll('[data-to]')) {
    const key = el.dataset.key;
    const to = Number(el.dataset.to) || 0;
    const from = numMemory.has(key) ? numMemory.get(key) : 0;
    numMemory.set(key, to);
    if (from === to || reduceMotion()) {
      el.textContent = to;
      continue;
    }
    const start = performance.now();
    const dur = 650;
    const tick = (now) => {
      const t = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = Math.round(from + (to - from) * eased);
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
}

/* ---------- Ponte para o tour (tour.js) ---------- */
// O tour.js pode carregar depois do app.js: se ainda não chegou, deixa o pedido guardado.
function startTourWhenReady() {
  if (window.onigiriTour) window.onigiriTour.start();
  else window.__onigiriTourPending = true;
}
window.onigiri = {
  setView: (view) => setView(view),
  closeMenu: () => closeMenu(),
  closeCommand: () => closeCommand(),
  get view() {
    return state.view;
  },
};

/* ---------- Paleta ⌘K e menu da conta ---------- */

function openCommand() {
  $('#cmdk').classList.remove('hidden');
  const input = $('#global-search');
  input.focus();
  input.select();
}
function closeCommand() {
  $('#cmdk').classList.add('hidden');
}
function toggleCommand() {
  $('#cmdk').classList.contains('hidden') ? openCommand() : closeCommand();
}
function closeMenu() {
  $('#menu')?.classList.add('hidden');
  $('#menu-open')?.setAttribute('aria-expanded', 'false');
}

function bindCommandPalette() {
  $('#cmd-open').addEventListener('click', openCommand);
  $('#cmdk').addEventListener('click', (event) => {
    if (event.target.id === 'cmdk') return closeCommand(); // clique fora da caixa
    const item = event.target.closest('[data-cmd]');
    if (!item) return;
    closeCommand();
    const cmd = item.dataset.cmd;
    if (cmd === 'new') openNewModal();
    else if (cmd === 'collect') setView('collect');
    else if (cmd === 'go') setView(item.dataset.view);
    else if (cmd === 'audit') $('#audit-bulk').click();
  });
  $('#global-search').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!['pipeline', 'leads', 'followups'].includes(state.view)) setView('leads');
      closeCommand();
    }
  });
  $('#tour-open')?.addEventListener('click', (event) => {
    event.stopPropagation();
    closeMenu();
    startTourWhenReady();
  });
  $('#menu-open').addEventListener('click', (event) => {
    event.stopPropagation();
    const menu = $('#menu');
    menu.classList.toggle('hidden');
    $('#menu-open').setAttribute('aria-expanded', String(!menu.classList.contains('hidden')));
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.menu-wrap')) closeMenu();
  });
}

/* ---------- Events ---------- */

function bindEvents() {
  $$('.nav-item[data-view]').forEach((button) => {
    button.addEventListener('click', () => setView(button.dataset.view));
  });

  window.addEventListener('hashchange', () => setView(window.location.hash.replace('#', '') || 'pipeline', { updateHash: false }));

  $('#new-lead').addEventListener('click', openNewModal);
  $('#new-close').addEventListener('click', closeNewModal);
  $('#new-form').addEventListener('submit', createLead);
  $('#modal-backdrop').addEventListener('click', closeNewModal);
  bindCommandPalette();

  let searchTimer;
  $('#global-search').addEventListener('input', (event) => {
    state.filters.q = event.target.value.trim();
    if (state.filters.q && !['pipeline', 'leads', 'followups'].includes(state.view)) setView('leads');
    $('#clear-filters').classList.toggle(
      'hidden',
      !state.filters.q && state.filters.status === 'todos' && !state.filters.tag && !state.filters.follow
    );
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadLeads().catch((error) => toast(error.message, 'error')), 280);
  });

  $('#filter-status').addEventListener('change', (event) => {
    state.filters.status = event.target.value;
    syncFilterInputs();
    loadLeads().catch((error) => toast(error.message, 'error'));
  });
  $('#filter-tag').addEventListener('change', (event) => {
    state.filters.tag = event.target.value;
    syncFilterInputs();
    loadLeads().catch((error) => toast(error.message, 'error'));
  });
  $('#filter-follow').addEventListener('change', (event) => {
    state.filters.follow = event.target.value;
    syncFilterInputs();
    loadLeads().catch((error) => toast(error.message, 'error'));
  });
  $('#filter-sort').addEventListener('change', (event) => {
    state.filters.sort = event.target.value;
    loadLeads().catch((error) => toast(error.message, 'error'));
  });
  $('#clear-filters').addEventListener('click', () => {
    state.filters = { q: '', status: 'todos', tag: '', follow: '', sort: 'recent' };
    syncFilterInputs();
    loadLeads().catch((error) => toast(error.message, 'error'));
  });

  $('#board').addEventListener('click', (event) => {
    const card = event.target.closest('.card');
    if (card) openLead(Number(card.dataset.id));
  });

  let draggedId = null;
  const clearDragOver = () => $$('.column').forEach((col) => col.classList.remove('dragover'));

  $('#board').addEventListener('dragstart', (event) => {
    const card = event.target.closest('.card');
    if (!card) return;
    draggedId = Number(card.dataset.id);
    card.classList.add('dragging');
    event.dataTransfer.setData('text/plain', String(draggedId));
    event.dataTransfer.effectAllowed = 'move';
  });

  $('#board').addEventListener('dragend', (event) => {
    event.target.closest('.card')?.classList.remove('dragging');
    clearDragOver();
    draggedId = null;
  });

  $('#board').addEventListener('dragover', (event) => {
    const column = event.target.closest('.column');
    if (!column || !draggedId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    $$('.column').forEach((col) => col.classList.toggle('dragover', col === column));
  });

  $('#board').addEventListener('dragleave', (event) => {
    if (!event.target.closest('.column')) clearDragOver();
  });

  $('#board').addEventListener('drop', async (event) => {
    const column = event.target.closest('.column');
    if (!column || !draggedId) return;
    event.preventDefault();
    clearDragOver();
    const lead = state.leads.find((item) => item.id === draggedId);
    const newStatus = column.dataset.status;
    draggedId = null;
    if (!lead || lead.status === newStatus) return;
    lead.status = newStatus;
    renderBoard();
    try {
      await api(`/api/leads/${lead.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: newStatus }),
      });
      await loadAll({ quiet: true });
      askAfterStatus(lead, newStatus);
    } catch (error) {
      toast(error.message, 'error');
      await loadAll({ quiet: true });
    }
  });

  $('#leads-tbody').addEventListener('click', (event) => {
    const row = event.target.closest('tr[data-id]');
    if (row) openLead(Number(row.dataset.id));
  });

  $('#follow-groups').addEventListener('click', async (event) => {
    const done = event.target.closest('[data-done]');
    if (done) {
      const id = Number(done.dataset.done);
      const lead = state.leads.find((item) => item.id === id);
      done.disabled = true;
      try {
        await api(`/api/leads/${id}/activities`, {
          method: 'POST',
          body: JSON.stringify({ type: 'whatsapp', content: 'Contato feito — follow-up concluído.' }),
        });
        await api(`/api/leads/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({ followUpAt: null, status: lead?.status === 'novo' ? 'contatado' : lead?.status }),
        });
        toast('Follow-up concluído.', 'success');
        await loadAll({ quiet: true });
      } catch (error) {
        done.disabled = false;
        toast(error.message, 'error');
      }
      return;
    }
    const wa = event.target.closest('[data-wa]');
    if (wa) {
      const id = Number(wa.dataset.wa);
      api(`/api/leads/${id}/activities`, {
        method: 'POST',
        body: JSON.stringify({ type: 'whatsapp', content: 'Conversa iniciada pelo WhatsApp.' }),
      })
        .then(() => loadAll({ quiet: true }))
        .catch(() => {});
      return;
    }
    const open = event.target.closest('[data-open]');
    if (open) openLead(Number(open.dataset.open));
  });

  $('#drawer-close').addEventListener('click', hideDrawer);
  $('#drawer-backdrop').addEventListener('click', hideDrawer);

  $('#drawer-status').addEventListener('change', (event) => {
    const status = event.target.value;
    patchLead({ status }, 'Status atualizado.').then(() => askAfterStatus(state.activeLead, status));
  });
  $('#drawer-value').addEventListener('change', (event) => {
    patchLead({ value: Number(event.target.value) || 0 });
  });
  $('#drawer-followup').addEventListener('change', (event) => {
    patchLead({ followUpAt: event.target.value || null }, event.target.value ? 'Follow-up agendado.' : 'Follow-up removido.');
  });
  $('#drawer-notes').addEventListener('input', () => {
    state.notesDirty = true;
    setNotesStatus('Salvando...');
    clearTimeout(notesTimer);
    notesTimer = setTimeout(() => flushNotes(), 650);
  });
  $('#drawer-notes').addEventListener('blur', () => {
    clearTimeout(notesTimer);
    flushNotes();
  });

  window.addEventListener('beforeunload', () => {
    if (state.activeLead) flushNotes();
  });

  $('#tag-input').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const value = event.target.value.trim();
    if (!value || !state.activeLead) return;
    const current = Array.isArray(state.activeLead.tags) ? state.activeLead.tags : [];
    if (current.includes(value)) {
      event.target.value = '';
      return;
    }
    event.target.value = '';
    patchLead({ tags: [...current, value] });
  });

  $('#tag-editor').addEventListener('click', (event) => {
    const button = event.target.closest('[data-remove-tag]');
    if (!button || !state.activeLead) return;
    const tag = button.dataset.removeTag;
    const current = Array.isArray(state.activeLead.tags) ? state.activeLead.tags : [];
    patchLead({ tags: current.filter((item) => item !== tag) });
  });

  $('#activity-save').addEventListener('click', async () => {
    if (!state.activeLead) return;
    const content = $('#activity-content').value.trim();
    if (!content) return toast('Escreva o que aconteceu.', 'error');
    const type = $('#activity-type').value;
    try {
      const lead = await api(`/api/leads/${state.activeLead.id}/activities`, {
        method: 'POST',
        body: JSON.stringify({ type, content }),
      });
      state.activeLead = lead;
      $('#activity-content').value = '';
      renderDrawer();
      await loadAll({ quiet: true });
      toast('Interação registrada.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  $('#drawer-whatsapp').addEventListener('click', (event) => {
    event.preventDefault();
    if (!state.activeLead?.phone) return;
    const id = state.activeLead.id;
    hideDrawer();
    setView('conversations');
    openChat(id);
  });

  $('#drawer-delete').addEventListener('click', async () => {
    if (!state.activeLead) return;
    if (!confirm(`Excluir "${state.activeLead.name}"? Essa ação não pode ser desfeita.`)) return;
    try {
      await api(`/api/leads/${state.activeLead.id}`, { method: 'DELETE' });
      hideDrawer();
      toast('Lead excluído.');
      await loadAll({ quiet: true });
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  $('#collect-form').addEventListener('submit', startCollect);
  $$('.seg-btn').forEach((b) => b.addEventListener('click', () => setCollectSource(b.dataset.source)));
  document.addEventListener('click', async (event) => {
    if (event.target.id !== 'engine-key-save') return;
    const key = $('#engine-key-input').value.trim();
    if (!key) return;
    try {
      state.settings = await api('/api/settings', { method: 'PUT', body: JSON.stringify({ serperApiKey: key }) });
      renderEngineBox();
      toast('Chave do Serper salva.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
  });
  $('#collect-provider').addEventListener('change', () => {
    state.collectTouched = true;
    $('#provider-hint').textContent = providerHint();
  });
  $('#collect-again').addEventListener('click', () => {
    $('#collect-progress').classList.add('hidden');
    $('#collect-summary').classList.add('hidden');
    $('#collect-again').classList.add('hidden');
    $('#collect-query').focus();
    $('#collect-query').select();
  });
  $('#collect-summary').addEventListener('click', (event) => {
    if (event.target.closest('[data-go-pipeline]')) setView('pipeline');
  });

  $('#settings-form').addEventListener('submit', saveSettings);
  $('#sheets-sync').addEventListener('click', async () => {
    const button = $('#sheets-sync');
    const label = button.textContent;
    button.disabled = true;
    button.textContent = 'Sincronizando...';
    try {
      state.settings = await api('/api/settings', { method: 'PUT', body: JSON.stringify(settingsPayload()) });
      fillSettingsForm();
      const result = await api('/api/sheets/sync', { method: 'POST' });
      state.sheets = result.sheets || (await api('/api/sheets'));
      renderSheetsStatus();
      toast(`Planilha atualizada com ${result.rows ?? 0} lead(s).`, 'success');
    } catch (error) {
      await refreshSheetsStatus();
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  });
  $('#auto-save').addEventListener('click', saveAutomationSettings);
  $('#auto-connect').addEventListener('click', async () => {
    const button = $('#auto-connect');
    const label = button.textContent;
    button.disabled = true;
    button.textContent = 'Verificando...';
    try {
      const result = await api('/api/automation/connect', { method: 'POST' });
      state.automation = result.status;
      renderAutomation();
      renderNav();
      toast(
        result.message || (result.ready ? 'WhatsApp conectado.' : 'Escaneie o QR que aparece na tela.'),
        result.ready ? 'success' : ''
      );
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  });

  $('#auto-toggle').addEventListener('click', async () => {
    const automation = state.automation;
    if (!automation) return;
    try {
      if (automation.enabled) {
        state.automation = await api('/api/automation/pause', { method: 'POST' });
        toast('Automação pausada.');
      } else {
        if (!automation.dryRun && !automation.whatsappReady) {
          return toast('Conecte o WhatsApp antes de iniciar o envio real.', 'error');
        }
        const warning = automation.dryRun
          ? null
          : 'Ativar o envio real pelo WhatsApp oficial? Acompanhe os primeiros envios.';
        if (warning && !confirm(warning)) return;
        state.automation = await api('/api/automation/start', { method: 'POST' });
        toast('Automação ativada.', 'success');
      }
      state.autoLastEventAt = state.automation.lastEventAt || state.autoLastEventAt;
      renderAutomation();
      renderNav();
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  $('#auto-run-once').addEventListener('click', async () => {
    if (!state.automation?.dryRun && !confirm('Enviar agora de verdade pelo WhatsApp? Isso ignora o intervalo entre mensagens.')) return;
    const button = $('#auto-run-once');
    const label = button.textContent;
    button.disabled = true;
    button.textContent = 'Processando...';
    try {
      const { result, status } = await api('/api/automation/run-once', { method: 'POST' });
      state.automation = status;
      state.autoLastEventAt = status.lastEventAt || state.autoLastEventAt;
      renderAutomation();
      renderNav();
      if (result.simulated) {
        toast(`Simulação pronta para ${result.lead.name}.`);
      } else {
        await loadAll({ quiet: true });
        toast(`Mensagem enviada para ${result.lead.name}.`, 'success');
      }
    } catch (error) {
      await pollAutomation();
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  });

  $('#auto-test-send').addEventListener('click', async () => {
    const phone = $('#auto-test-phone').value.trim();
    if (!phone) return toast('Informe um telefone para o teste.', 'error');
    const button = $('#auto-test-send');
    const label = button.textContent;
    button.disabled = true;
    button.textContent = 'Enviando...';
    try {
      const result = await api('/api/automation/test', { method: 'POST', body: JSON.stringify({ phone }) });
      toast(`Mensagem de teste enviada para ${result.phone}.`, 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  });

  $('#drawer-optout').addEventListener('click', async () => {
    if (!state.activeLead) return;
    try {
      state.activeLead = await api(`/api/leads/${state.activeLead.id}/opt-out`, {
        method: 'POST',
        body: JSON.stringify({ optOut: !state.activeLead.opt_out }),
      });
      renderDrawer();
      await loadAll({ quiet: true });
      toast(state.activeLead.opt_out ? 'Lead marcado como não contatar.' : 'Lead liberado para contato.');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  $('#drawer-retry').addEventListener('click', async () => {
    if (!state.activeLead) return;
    try {
      await api(`/api/automation/retry/${state.activeLead.id}`, { method: 'POST' });
      state.activeLead = await api(`/api/leads/${state.activeLead.id}`);
      renderDrawer();
      await loadAll({ quiet: true });
      await pollAutomation();
      toast('Lead devolvido para a fila.');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  $('#remove-key').addEventListener('click', async () => {
    if (!confirm('Remover a chave da Google Places API salva?')) return;
    try {
      state.settings = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ removePlacesKey: true }),
      });
      fillSettingsForm();
      $('#provider-hint').textContent = providerHint();
      toast('Chave removida.');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  document.addEventListener('keydown', (event) => {
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      toggleCommand();
      return;
    }
    if (event.key === 'Escape') {
      if (!$('#cmdk').classList.contains('hidden')) closeCommand();
      else if (!$('#menu').classList.contains('hidden')) closeMenu();
      else if (!$('#new-modal').classList.contains('hidden')) closeNewModal();
      else if (!$('#drawer').classList.contains('hidden')) hideDrawer();
    }
    if ((event.key === 'n' || event.key === 'N') && !typing && !event.metaKey && !event.ctrlKey && $('#cmdk').classList.contains('hidden')) {
      event.preventDefault();
      openNewModal();
    }
    if (event.key === '/' && !typing) {
      event.preventDefault();
      openCommand();
    }
  });
}

async function init() {
  bindEvents();
  try {
    state.settings = await api('/api/settings');
  } catch {
    state.settings = null;
  }
  $('#collect-limit').value = state.settings?.collectLimit || 20;
  $('#collect-location').value = state.settings?.defaultLocation || '';
  $('#collect-provider').value =
    state.settings?.hasPlacesKey && state.settings?.defaultProvider === 'places'
      ? 'places'
      : state.settings?.defaultProvider === 'maps'
        ? 'maps'
        : 'auto';
  $('#provider-hint').textContent = providerHint();
  await loadAll();
  syncFilterInputs();
  setView(window.location.hash.replace('#', '') || 'pipeline', { updateHash: false });
  pollAutomation().catch(() => {});
  // Cada consulta = 1 execução na Vercel (plano grátis tem limite): aba escondida não consulta,
  // fora da tela Automação consulta devagar e, parado há 10 min, mais devagar ainda.
  let lastAuto = Date.now();
  setInterval(() => {
    if (document.hidden) return;
    // QR na tela muda a cada ~20s e não gera aviso: na Automação com QR aberto consulta a cada 8s.
    const showingQr = state.view === 'automation' && (state.automation?.numbers || []).some((n) => n.status === 'qr');
    const every = showingQr
      ? 8000
      : live.on
        ? isIdle() ? 300000 : 90000
        : state.view === 'automation' ? 6000 : isIdle() ? 120000 : 30000;
    if (Date.now() - lastAuto < every) return;
    lastAuto = Date.now();
    pollAutomation().catch(() => {});
  }, 3000);
}

// Sem mexer no painel há 10 min = consultas bem mais espaçadas.
let lastActivity = Date.now();
for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
  document.addEventListener(type, () => (lastActivity = Date.now()), { passive: true, capture: true });
}
document.addEventListener('visibilitychange', () => !document.hidden && (lastActivity = Date.now()));
function isIdle() {
  return Date.now() - lastActivity > 10 * 60e3;
}

init();

// Prévia ao vivo das mensagens de abertura, com um lead real de cada tipo.
function sampleLead(key) {
  const p = perfil();
  return state.leads.find((lead) => !isChain(lead.name) && leadOpportunity(lead, p).key === key) || PROFILE_SAMPLES[p][key];
}

// Títulos das três mensagens de abertura mudam com o perfil da equipe.
function renderTemplateLabels() {
  const slots = profile(perfil()).slots;
  for (const key of ['none', 'weak', 'site']) {
    const chip = $(`#tpl-chip-${key}`);
    if (chip) chip.textContent = slots[key].label;
    const hint = $(`#tpl-hint-${key}`);
    if (hint) hint.textContent = slots[key].hint;
  }
}

function renderTemplatePreviews() {
  renderTemplateLabels();
  const ownerName = $('#auto-owner')?.value.trim() || '';
  for (const key of ['none', 'weak', 'site']) {
    const box = $(`#auto-prev-${key}`);
    if (!box) continue;
    const lead = sampleLead(key);
    const { message } = renderOutreach(lead, { templates: { [key]: $(`#auto-tpl-${key}`).value }, ownerName, perfil: perfil() });
    box.innerHTML = `<span class="tpl-preview-label">Prévia · ${esc(lead.name)}</span>${esc(message)}`;
  }
}

document.addEventListener('input', (event) => {
  if (event.target.matches('#auto-owner, #auto-tpl-none, #auto-tpl-weak, #auto-tpl-site')) renderTemplatePreviews();
});

/* ---------- Conversas (WhatsApp dentro do CRM) ---------- */

state.chat = {
  list: [],
  activeId: null,
  lead: null,
  messages: [],
  ready: false,
  suggestion: null,
  suggestionFor: null,
  suggesting: false,
  search: '',
  unread: 0,
};

function shortDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function chatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) {
    return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'ontem';
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}

function initials(name) {
  return String(name || '?')
    .replace(/[^A-Za-zÀ-ú0-9 ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
}

// Aquecimento do lead pelo interesse na conversa: tag Quente / Morno / Frio
const HEAT_LABEL = { quente: 'Mostrou interesse', morno: 'Respondeu, ainda sem sinal claro', frio: 'Sem resposta ou sem interesse' };
function heatIcon(heat) {
  if (!HEAT_LABEL[heat]) return '';
  return `<em class="heat ${heat}" title="${HEAT_LABEL[heat]}">${heat[0].toUpperCase()}${heat.slice(1)}</em>`;
}

const STATUS_ICON = {
  sending: '<span class="tick sending" title="Enviando">🕓</span>',
  sent: '<span class="tick" title="Enviada">✓</span>',
  error: '<span class="tick error" title="Falhou">!</span>',
  simulated: '<span class="tick sim" title="Modo teste">teste</span>',
};

async function loadConversations() {
  try {
    const data = await api('/api/conversations');
    state.chat.list = data.conversations;
    state.chat.numbers = data.numbers || [];
    setWaState(data.ready);
    renderChatList();
    updateUnreadBadges();
  } catch {
    /* servidor reiniciando */
  }
}

function renderGreeting() {
  const el = $('#chat-greet');
  if (!el) return;
  const h = Number(new Intl.DateTimeFormat('pt-BR', { hour: 'numeric', hourCycle: 'h23', timeZone: 'America/Sao_Paulo' }).format(new Date()));
  const hello = h < 5 ? 'Boa madrugada' : h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
  const name = (state.me?.name || '').split(' ')[0];
  el.textContent = name ? `${hello}, ${name}` : hello;
  const unread = (state.chat?.list || []).filter((c) => c.unread).length;
  const total = (state.chat?.list || []).length;
  $('#chat-greet-sub').textContent = unread
    ? `${unread} ${unread === 1 ? 'resposta esperando' : 'respostas esperando'} você`
    : total
      ? 'Tudo respondido por aqui'
      : 'Nenhuma conversa ainda';
}

function updateUnreadBadges() {
  renderGreeting();
  const unread = state.chat.list.filter((c) => c.unread).length;
  state.chat.unread = unread;
  const badge = $('#nav-chat');
  badge.textContent = unread || '';
  badge.className = `nav-count ${unread ? 'warn' : ''}`;
  document.title = unread ? `(${unread}) Onigiri` : 'Onigiri';
}

function setWaState(ready) {
  state.chat.ready = ready;
  const el = $('#wa-state');
  el.className = `wa-state ${ready ? 'on' : 'off'}`;
  el.querySelector('span:last-child').textContent = ready ? 'WhatsApp conectado' : 'WhatsApp desconectado';
  el.title = ready ? '' : 'Conecte em Automação (QR do WhatsApp oficial)';
}

function renderChatList() {
  const q = state.chat.search.trim().toLowerCase();
  let list = state.chat.list;
  // conversa aberta que ainda não tem mensagens (nova conversa)
  if (state.chat.lead && !list.some((c) => c.leadId === state.chat.activeId)) {
    list = [
      {
        leadId: state.chat.lead.id,
        name: state.chat.lead.name,
        website: state.chat.lead.website,
        lastBody: 'Nova conversa',
        draft: true,
      },
      ...list,
    ];
  }
  // com 2+ números, cada conversa mostra por qual número ela anda (e dá para buscar pelo nome do número)
  const numbers = state.chat.numbers || [];
  const numberLabel = (c) => (numbers.length > 1 ? numbers.find((n) => n.id === c.waNumberId)?.label || '' : '');
  if (q) list = list.filter((c) => `${c.name} ${c.lastBody || ''} ${numberLabel(c)}`.toLowerCase().includes(q));
  $('#chat-items').innerHTML = list.length
    ? list
        .map((c) => {
          const lastPrefix = c.lastDirection === 'out' ? STATUS_ICON[c.lastStatus] || '' : '';
          const via = numberLabel(c);
          return `<button class="chat-item ${c.leadId === state.chat.activeId ? 'active' : ''} ${c.unread ? 'unread' : ''}" type="button" data-chat="${c.leadId}">
            <span class="avatar">${esc(initials(c.name))}</span>
            <span class="chat-item-main">
              <span class="chat-item-top"><strong>${esc(c.name)}</strong>${heatIcon(c.heat)}${via ? `<span class="chat-number">${esc(via)}</span>` : ''}<time>${esc(chatTime(c.at))}</time></span>
              <span class="chat-item-bottom"><span class="chat-item-last">${lastPrefix}${esc(c.lastBody || '')}</span>${turnTag(c)}</span>
            </span>
            ${c.unread ? '<span class="unread-dot"></span>' : ''}
          </button>`;
        })
        .join('')
    : `<p class="chat-list-empty">${q ? 'Nada encontrado.' : 'Nenhuma conversa ainda. Elas começam quando a automação ou você mandar a primeira mensagem.'}</p>`;
}

/* Espiar conversa: passar o mouse num item da lista mostra as últimas mensagens
   num cartão flutuante, sem abrir o chat e sem marcar como lida. Só com mouse. */
const peek = { timer: 0, leadId: 0, cache: new Map(), el: null };

function peekEl() {
  if (!peek.el) {
    peek.el = document.createElement('div');
    peek.el.className = 'chat-peek';
    peek.el.setAttribute('role', 'tooltip');
    document.body.appendChild(peek.el);
  }
  return peek.el;
}

function hidePeek() {
  clearTimeout(peek.timer);
  peek.leadId = 0;
  peek.el?.classList.remove('show');
}

function placePeek(item) {
  const el = peekEl();
  const r = item.getBoundingClientRect();
  const w = el.offsetWidth || 340;
  const h = el.offsetHeight || 200;
  let left = r.right + 10;
  if (left + w > innerWidth - 12) left = Math.max(12, r.left - w - 10);
  const top = Math.min(Math.max(12, r.top + r.height / 2 - h / 2), innerHeight - h - 12);
  el.style.left = `${left}px`;
  el.style.top = `${Math.max(12, top)}px`;
}

function renderPeek(conv, msgs) {
  const last = msgs.slice(-8);
  const el = peekEl();
  el.innerHTML = `
    <header><strong>${esc(conv?.name || '')}</strong>${conv ? `<time>${esc(chatTime(conv.at))}</time>` : ''}</header>
    <div class="peek-thread">${
      last.length
        ? last
            .map((m) => {
              const type = m.meta?.media?.type;
              const body = String(m.body || '').replace(/^\[(imagem|áudio)\]\s*/, '');
              const text = type === 'audio' ? `🎤 ${m.meta.transcript || 'áudio'}` : type === 'image' ? `📷 ${body || 'imagem'}` : body;
              return `<div class="peek-msg ${m.direction}"><span>${esc(text)}</span></div>`;
            })
            .join('')
        : '<p class="peek-empty">Sem mensagens ainda.</p>'
    }</div>
    ${msgs.length > last.length ? `<footer>+${msgs.length - last.length} anteriores · clique para abrir</footer>` : '<footer>clique para abrir</footer>'}`;
  const thread = el.querySelector('.peek-thread');
  thread.scrollTop = thread.scrollHeight;
}

async function showPeek(item) {
  const leadId = Number(item.dataset.chat);
  const conv = state.chat.list.find((c) => c.leadId === leadId);
  if (!conv || conv.draft || leadId === state.chat.activeId) return;
  peek.leadId = leadId;
  const key = `${leadId}:${conv.at}`;
  let msgs = peek.cache.get(key);
  if (!msgs) {
    try {
      msgs = await api(`/api/leads/${leadId}/messages`);
    } catch {
      return;
    }
    peek.cache.set(key, msgs);
    if (peek.cache.size > 40) peek.cache.delete(peek.cache.keys().next().value);
  }
  // a lista pode ter sido redesenhada (pulse/realtime) enquanto buscava: pega o item atual
  const current = $(`#chat-items [data-chat="${leadId}"]`);
  if (peek.leadId !== leadId || !current) return;
  renderPeek(conv, msgs);
  placePeek(current);
  peekEl().classList.add('show');
}

function bindChatPeek() {
  if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  const list = $('#chat-items');
  list.addEventListener('mouseover', (event) => {
    const item = event.target.closest('[data-chat]');
    if (!item || Number(item.dataset.chat) === peek.leadId) return;
    hidePeek();
    peek.leadId = Number(item.dataset.chat);
    peek.timer = setTimeout(() => showPeek(item), 380);
  });
  list.addEventListener('mouseleave', hidePeek);
  // só esconde quando a própria lista (ou a página) rola; outras rolagens não importam
  document.addEventListener('scroll', (event) => {
    const t = event.target;
    if (t === document || t === list || (t.contains && t.contains(list))) hidePeek();
  }, { capture: true, passive: true });
  addEventListener('blur', hidePeek);
}

/** Etiqueta de quem é a vez na conversa. Sua vez há mais de 1h fica vermelha. */
function turnTag(c) {
  if (c.turn === 'us') {
    const late = Date.now() - Date.parse(c.at) > 3600e3;
    return `<em class="turn us${late ? ' late' : ''}" title="O lead respondeu e está esperando vocês">Sua vez</em>`;
  }
  if (c.turn === 'lead') return '<em class="turn lead" title="Vocês falaram por último, aguardando o lead">Vez do lead</em>';
  return '';
}

async function openChat(leadId) {
  state.chat.activeId = leadId;
  $('#chat-app').classList.add('has-active');
  state.chat.suggestion = null;
  state.chat.suggestionFor = null;
  try {
    const [lead, messages] = await Promise.all([api(`/api/leads/${leadId}`), api(`/api/leads/${leadId}/messages`)]);
    if (state.chat.activeId !== leadId) return;
    state.chat.lead = lead;
    state.chat.messages = messages;
    state.chat.channel = defaultChannel(lead);
    renderChatPane({ scroll: true });
    renderChatList();
    const conv = state.chat.list.find((c) => c.leadId === leadId);
    if (conv?.unread) {
      await api(`/api/leads/${leadId}/read`, { method: 'POST' });
      conv.unread = 0;
      renderChatList();
      updateUnreadBadges();
    }
    maybeSuggest();
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function refreshActiveChat() {
  const id = state.chat.activeId;
  if (!id) return;
  const messages = await api(`/api/leads/${id}/messages`);
  if (state.chat.activeId !== id) return;
  const thread = $('#chat-thread');
  const nearBottom = thread ? thread.scrollHeight - thread.scrollTop - thread.clientHeight < 120 : true;
  state.chat.messages = messages;
  renderThread({ scroll: nearBottom });
  renderSuggestion();
  maybeSuggest();
}

// Resumo do lead ao lado do chat (estilo Dia): saúde do site, follow-up e atalhos.
function renderChatSide(lead) {
  const side = $('#chat-side');
  if (!side) return;
  const health = Number.isFinite(lead.audit_health) ? lead.audit_health : null;
  const tone = health == null ? '' : health >= 70 ? 'ok' : health >= 40 ? 'warn' : 'bad';
  const place = [lead.category, lead.city].filter(Boolean).join(' · ');
  const rating = lead.rating ? ` · ★ ${String(lead.rating).replace('.', ',')}${lead.reviews ? ` (${lead.reviews})` : ''}` : '';
  const site = lead.website ? lead.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '') : '';
  side.innerHTML = `
    <h3>${esc(lead.name)}</h3>
    <p class="side-sub">${esc(place)}${esc(rating)}</p>
    ${
      health == null
        ? ''
        : `<div class="side-score ${tone}"><small>Saúde do site</small><div><b>${health}</b><small> / 100</small></div>
           <div class="side-bar"><i style="width:${Math.max(4, health)}%"></i></div>
           ${lead.audit_top ? `<small>${esc(lead.audit_top)}</small>` : ''}</div>`
    }
    <dl class="side-kv">
      <div><dt>Follow-up</dt><dd>${lead.follow_up_at ? esc(shortDate(lead.follow_up_at)) : '—'}</dd></div>
      <div><dt>Valor</dt><dd>${lead.value ? esc(money(lead.value)) : '—'}</dd></div>
      <div><dt>Site</dt><dd>${site ? `<a href="${esc(lead.website)}" target="_blank" rel="noopener">${esc(site)}</a>` : 'sem site'}</dd></div>
    </dl>
    <div class="side-actions">
      ${lead.phone ? `<a class="btn" href="tel:+${esc(lead.phone)}">Ligar</a>` : ''}
      <button class="btn" type="button" data-side="ficha">Ficha</button>
    </div>`;
}

function lastMessage() {
  return state.chat.messages[state.chat.messages.length - 1];
}

function renderChatPane({ scroll = false } = {}) {
  const lead = state.chat.lead;
  if (!lead) return;
  const op = leadOpportunity(lead, perfil());
  const chip = isChain(lead.name)
    ? '<span class="opp-chip chain">Rede/franquia</span>'
    : `<span class="opp-chip ${op.key}">${esc(op.label)}</span>`;
  const statusOptions = STATUSES.map(
    (s) => `<option value="${s.key}" ${s.key === lead.status ? 'selected' : ''}>${s.label}</option>`
  ).join('');
  $('#chat-pane').innerHTML = `
    <header class="chat-head">
      <button class="icon-btn small chat-back" id="chat-back" type="button" aria-label="Voltar">‹</button>
      <span class="avatar big">${esc(initials(lead.name))}</span>
      <div class="chat-head-main">
        <strong>${esc(lead.name)}${heatIcon(state.chat.list.find((c) => c.leadId === lead.id)?.heat)}</strong>
        <span>${esc(prettyPhone(lead.phone) || 'sem telefone')} · ${esc(lead.category || '')} ${chip}</span>
      </div>
      <select id="chat-status" class="chat-status" aria-label="Status do lead">${statusOptions}</select>
      <button class="btn ghost small" id="chat-open-lead" type="button">Ficha</button>
    </header>
    <div class="chat-flag hidden" id="chat-flag"></div>
    <div class="chat-thread" id="chat-thread"></div>
    <div class="chat-suggest" id="chat-suggest"></div>
    <div class="chat-channel" id="chat-channel"></div>
    <form class="chat-composer" id="chat-composer">
      <textarea id="chat-input" rows="1" placeholder="Escreva uma mensagem…" ${channelOptions(lead).length ? '' : 'disabled'}></textarea>
      <button class="send-btn" id="chat-send" type="submit" aria-label="Enviar" ${channelOptions(lead).length ? '' : 'disabled'}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20.5 21 12 3 3.5 3 10l12 2-12 2z"/></svg>
      </button>
    </form>
    <p class="chat-hint">Enter envia · Shift+Enter quebra linha · vai de verdade pelo WhatsApp conectado</p>
  `;
  renderChannel();
  renderThread({ scroll });
  renderChatSide(lead);
  renderSuggestion();
  // conversa nova: já deixa a abertura pronta
  if (!state.chat.messages.length && lead.phone) {
    const { message } = renderOutreach(lead, {
      templates: state.automation?.templates || {},
      ownerName: state.automation?.ownerName || '',
      perfil: perfil(),
    });
    $('#chat-input').value = message;
    autoGrow($('#chat-input'));
  }
}

function mediaHTML(m) {
  const media = m.meta?.media;
  if (!media) return '';
  const src = `/api/media/${encodeURIComponent(media.file)}`;
  if (media.type === 'image') return `<a href="${src}" target="_blank" rel="noopener"><img class="bubble-img" src="${src}" alt="Imagem enviada pelo lead" /></a>`;
  if (media.type === 'audio') return `<audio class="bubble-audio" controls preload="none" src="${src}"></audio>`;
  return '';
}

function bubbleText(m) {
  let text = m.body;
  if (m.meta?.media) text = text.replace(/^\[(imagem|áudio)\]\s*/, '');
  if (m.meta?.media?.type === 'audio') {
    return m.meta.transcript
      ? `<span class="transcript">“${esc(m.meta.transcript)}”</span>`
      : '<span class="transcript pending">transcrevendo…</span>';
  }
  return esc(text);
}

function renderThread({ scroll = false } = {}) {
  const thread = $('#chat-thread');
  if (!thread) return;
  const msgs = state.chat.messages;
  // primeira vez numa conversa: nada anima; depois, só o que chegou/saiu de novo
  if (state.chat.seenFor !== state.chat.activeId) {
    state.chat.seenFor = state.chat.activeId;
    state.chat.seen = new Set(msgs.map((m) => m.id));
  }
  const fresh = new Set(msgs.filter((m) => !state.chat.seen.has(m.id)).map((m) => m.id));
  msgs.forEach((m) => state.chat.seen.add(m.id));
  let lastDay = '';
  thread.innerHTML = msgs.length
    ? msgs
        .map((m) => {
          const day = new Date(m.created_at).toLocaleDateString('pt-BR', { day: '2-digit', month: 'long' });
          const sep = day !== lastDay ? `<div class="day-sep"><span>${day}</span></div>` : '';
          lastDay = day;
          const tick = m.direction === 'out' ? STATUS_ICON[m.status] || '' : '';
          const err = m.status === 'error' ? `<div class="bubble-error">Não enviada: ${esc(m.error || 'erro')}</div>` : '';
          return `${sep}<div class="msg ${m.direction}${m.status === 'simulated' ? ' simulated' : ''}${fresh.has(m.id) ? ' msg-new' : ''}">
            ${mediaHTML(m)}${bubbleText(m) ? `<div class="msg-text">${bubbleText(m)}</div>` : ''}
            <span class="msg-meta">${m.meta?.via === 'email' ? '<span class="msg-via">e-mail</span>' : ''}${new Date(m.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}${tick}</span>
            ${err}
          </div>`;
        })
        .join('')
    : '<div class="chat-start">Ainda não há mensagens. A primeira mensagem já está pronta aí embaixo: revise e envie.</div>';
  if (fresh.size && !scroll) thread.scrollTo({ top: thread.scrollHeight, behavior: reduceMotion() ? 'auto' : 'smooth' });
  if (scroll) {
    thread.scrollTop = thread.scrollHeight;
    // imagens carregam depois: mantém o fim da conversa visível
    thread.querySelectorAll('img').forEach((img) => {
      if (!img.complete) img.addEventListener('load', () => (thread.scrollTop = thread.scrollHeight), { once: true });
    });
  }
}

function maybeSuggest() {
  const last = lastMessage();
  if (!last || last.direction !== 'in') return;
  if (state.chat.suggestionFor === last.id || state.chat.suggesting) return;
  suggestChat();
}

async function suggestChat() {
  const leadId = state.chat.activeId;
  const last = lastMessage();
  if (!leadId || !last) return;
  state.chat.suggesting = true;
  state.chat.suggestionFor = last.id;
  renderSuggestion();
  try {
    const s = await api(`/api/leads/${leadId}/ai-suggest`, { method: 'POST' });
    if (state.chat.activeId !== leadId) return;
    state.chat.suggestion = s;
  } catch (error) {
    state.chat.suggestion = { error: error.message };
  } finally {
    state.chat.suggesting = false;
    renderSuggestion();
  }
}

function renderSuggestion() {
  const box = $('#chat-suggest');
  const flag = $('#chat-flag');
  if (!box) return;
  const last = lastMessage();
  const waiting = last?.direction === 'in';
  const s = state.chat.suggestion;
  if (flag) {
    const show = waiting && s?.handoff;
    flag.classList.toggle('hidden', !show);
    flag.innerHTML = show ? `<strong>Sua vez:</strong> ${esc(s.reason.toLowerCase())}. Responda você mesmo ou use a sugestão segura.` : '';
  }
  if (!waiting) {
    box.innerHTML = '';
    return;
  }
  if (state.chat.suggesting) {
    box.innerHTML = '<div class="suggest-card loading"><span class="spark">✦</span> A IA está escrevendo uma sugestão…</div>';
    return;
  }
  if (!s) {
    box.innerHTML = '<button class="suggest-card ask" type="button" id="suggest-ask"><span class="spark">✦</span> Sugerir resposta com IA</button>';
    return;
  }
  if (s.error) {
    box.innerHTML = `<div class="suggest-card err">${esc(s.error)} <button class="link-btn" type="button" id="suggest-retry">Tentar de novo</button></div>`;
    return;
  }
  const interest = { baixo: 'interesse baixo', medio: 'interesse médio', alto: 'interesse alto' }[s.interest];
  box.innerHTML = `<div class="suggest-card">
    <div class="suggest-top"><span><span class="spark">✦</span> Sugestão da IA</span><span class="muted">${interest}${s.fixed ? ' · resposta segura' : ''}</span></div>
    <p>${esc(s.reply)}</p>
    <div class="suggest-actions">
      <button class="btn primary small" type="button" id="suggest-use">Usar</button>
      <button class="btn ghost small" type="button" id="suggest-retry">Outra</button>
      <button class="btn ghost small" type="button" id="suggest-dismiss">Dispensar</button>
    </div>
  </div>`;
}

function autoGrow(el) {
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
}

/* ---------- Alternador de canal (lead pediu para continuar por e-mail / outro WhatsApp) ---------- */

function channelOptions(lead) {
  if (!lead) return [];
  const opts = [];
  const altPhone = lead.alt_channel === 'whatsapp' ? lead.alt_to : '';
  const email = lead.alt_channel === 'email' ? lead.alt_to : lead.email;
  if (lead.whatsapp || lead.phone) opts.push({ key: 'whatsapp', label: 'WhatsApp', detail: prettyPhone(lead.whatsapp || lead.phone) });
  if (altPhone) opts.push({ key: 'whatsapp_alt', label: 'Novo WhatsApp', detail: prettyPhone(altPhone) });
  if (email) opts.push({ key: 'email', label: 'E-mail', detail: email });
  return opts;
}

function defaultChannel(lead) {
  const opts = channelOptions(lead);
  if (lead?.alt_channel === 'email' && opts.some((o) => o.key === 'email')) return 'email';
  if (lead?.alt_channel === 'whatsapp' && opts.some((o) => o.key === 'whatsapp_alt')) return 'whatsapp_alt';
  return opts[0]?.key || 'whatsapp';
}

function renderChannel() {
  const box = $('#chat-channel');
  const lead = state.chat.lead;
  if (!box || !lead) return;
  const opts = channelOptions(lead);
  if (opts.length < 2 && !lead.alt_channel) {
    box.innerHTML = '';
    return;
  }
  const current = opts.find((o) => o.key === state.chat.channel) || opts[0];
  const asked = lead.alt_channel
    ? `<span class="channel-asked">Pediram pra continuar por ${lead.alt_channel === 'email' ? 'e-mail' : 'outro WhatsApp'}</span>`
    : '';
  box.innerHTML = `${asked}<span class="channel-pick" role="radiogroup" aria-label="Enviar por">${opts
    .map(
      (o) =>
        `<button type="button" role="radio" aria-checked="${o.key === current?.key}" class="channel-opt${o.key === current?.key ? ' on' : ''}" data-channel="${o.key}" title="${esc(o.detail || '')}">${esc(o.label)}</button>`
    )
    .join('')}</span><span class="channel-to">${esc(current?.detail || '')}</span>`;
  const hint = document.querySelector('.chat-hint');
  if (hint) {
    hint.textContent =
      current?.key === 'email'
        ? 'Enter envia · Shift+Enter quebra linha · vai por e-mail'
        : 'Enter envia · Shift+Enter quebra linha · vai de verdade pelo WhatsApp conectado';
  }
}

async function sendChat() {
  const input = $('#chat-input');
  const body = input.value.trim();
  const leadId = state.chat.activeId;
  if (!body || !leadId) return;
  const channel = state.chat.channel || 'whatsapp';
  if (channel !== 'email' && !state.chat.ready) {
    toast('WhatsApp desconectado. Conecte em Automação.', 'error');
    return;
  }
  input.value = '';
  autoGrow(input);
  state.chat.suggestion = null;
  try {
    const r = await api(`/api/leads/${leadId}/messages/send`, { method: 'POST', body: JSON.stringify({ body, channel }) });
    state.chat.messages = r.messages;
    renderThread({ scroll: true });
    renderSuggestion();
    loadConversations();
  } catch (error) {
    input.value = body;
    toast(error.message, 'error');
  }
}

/* ---------- Tempo real + avisos ---------- */

let beepCtx = null;
function beep() {
  try {
    beepCtx = beepCtx || new AudioContext();
    const o = beepCtx.createOscillator();
    const g = beepCtx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(880, beepCtx.currentTime);
    o.frequency.exponentialRampToValueAtTime(1320, beepCtx.currentTime + 0.12);
    g.gain.setValueAtTime(0.0001, beepCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.18, beepCtx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, beepCtx.currentTime + 0.35);
    o.connect(g).connect(beepCtx.destination);
    o.start();
    o.stop(beepCtx.currentTime + 0.4);
  } catch {
    /* sem áudio */
  }
}

function notifyReply(event) {
  const watching = !document.hidden && state.view === 'conversations' && state.chat.activeId === event.leadId;
  if (watching) return;
  beep();
  toast(`${event.name}: ${String(event.body || '').slice(0, 80)}`, 'success');
  if ('Notification' in window && Notification.permission === 'granted') {
    const n = new Notification(event.name || 'Nova resposta', {
      body: String(event.body || '').slice(0, 140),
      icon: '/favicon-64.png',
      tag: `lead-${event.leadId}`,
    });
    n.onclick = () => {
      window.focus();
      setView('conversations');
      openChat(event.leadId);
      n.close();
    };
  }
}

function updateNotifyButton() {
  const btn = $('#notify-on');
  const show = 'Notification' in window && Notification.permission === 'default';
  btn.classList.toggle('hidden', !show);
}

// Pulso: a cada 5s pergunta ao servidor o que mudou (mensagens, WhatsApp, diagnóstico).
// Substitui o aviso em tempo real, que não funciona na Vercel.
const pulse = { stamp: null, lastInId: 0, audit: null };
async function pulseOnce() {
  let p;
  try {
    p = await api('/api/pulse');
  } catch {
    return;
  }
  setWaState(Boolean(p.waReady));
  if (pulse.stamp !== null && p.stamp !== pulse.stamp) {
    await loadConversations();
    if (state.chat.activeId) refreshActiveChat();
    if (p.lastIn && p.lastInId > pulse.lastInId) {
      notifyReply({ leadId: p.lastIn.leadId, name: p.lastIn.name, body: p.lastIn.body });
      window.onigiriPet?.happy();
      if (p.lastIn.leadId === state.chat.activeId && !document.hidden && state.view === 'conversations') {
        api(`/api/leads/${p.lastIn.leadId}/read`, { method: 'POST' }).then(loadConversations).catch(() => {});
      }
    }
  }
  pulse.stamp = p.stamp;
  pulse.lastInId = p.lastInId;
  onAuditPulse(p.audit);
  pulse.team = p.team;
  renderTeamOnline(p.team);
}

// Quem da equipe está online: bolinhas com as iniciais na barra (ponto verde = ativo nos últimos 3 min).
// Só aparece em equipe com mais gente além de mim. Atualiza junto com o pulso, sem consulta extra.
const ONLINE_MS = 3 * 60e3;
function renderTeamOnline(team) {
  const box = document.getElementById('pill-team');
  if (!box) return;
  if (!state.me) return; // espera saber quem sou eu (senão eu mesmo apareceria)
  const others = (team || []).filter((u) => u.id !== state.me.id);
  box.classList.toggle('hidden', !others.length);
  if (!others.length) return;
  const now = Date.now();
  const rows = others
    .map((u) => ({ ...u, on: Boolean(u.lastSeenAt) && now - Date.parse(u.lastSeenAt) < ONLINE_MS }))
    .sort((a, b) => b.on - a.on || String(a.name).localeCompare(String(b.name)));
  const on = rows.filter((u) => u.on).length;
  box.setAttribute('aria-label', on ? `${on} da equipe online` : 'Ninguém da equipe online agora');
  box.innerHTML = rows
    .map((u) => {
      const tip = `${u.name} · ${u.on ? 'online agora' : u.lastSeenAt ? `visto ${seenAgo(u.lastSeenAt)}` : 'nunca entrou'}`;
      return `<span class="pt-face${u.on ? ' is-on' : ''}" title="${esc(tip)}">${esc(initials(u.name))}<i></i></span>`;
    })
    .join('');
}

// Tempo real: o banco (Supabase Realtime) avisa "mudou algo" no canal da equipe e só então
// o painel busca os dados. Cada consulta é 1 execução na Vercel; aviso não custa nada lá.
// Enquanto o canal está ligado, as consultas de tempos em tempos viram só rede de segurança.
const live = { on: false, ws: null, cfg: null, ref: 0, beat: null, retry: 0, timers: {} };
function liveSoon(name, fn, wait) {
  if (live.timers[name]) return;
  live.timers[name] = setTimeout(() => {
    live.timers[name] = null;
    fn();
  }, wait);
}
function onLive(event) {
  if (event === 'msg') liveSoon('msg', pulseOnce, 300);
  else if (event === 'robot') {
    liveSoon('robot', () => pollAutomation().catch(() => {}), 500);
    liveSoon('msg', pulseOnce, 500);
  } else if (event === 'leads' && ['pipeline', 'list', 'followups'].includes(state.view)) {
    liveSoon('leads', () => loadAll({ quiet: true }), 3000);
  }
}
function liveConnect() {
  const cfg = live.cfg;
  if (!cfg || live.ws || document.hidden) return;
  const url = `${cfg.url.replace(/^http/, 'ws')}/realtime/v1/websocket?apikey=${encodeURIComponent(cfg.key)}&vsn=1.0.0`;
  const sock = new WebSocket(url);
  live.ws = sock;
  const topic = `realtime:${cfg.topic}`;
  const send = (msg) => sock.readyState === 1 && sock.send(JSON.stringify({ ...msg, ref: String(++live.ref) }));
  sock.onopen = () => {
    send({
      topic,
      event: 'phx_join',
      join_ref: '1',
      payload: { config: { broadcast: { self: false, ack: false }, presence: { key: '' }, postgres_changes: [], private: false } },
    });
    live.beat = setInterval(() => send({ topic: 'phoenix', event: 'heartbeat', payload: {} }), 25000);
  };
  sock.onmessage = (e) => {
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    if (m.topic !== topic) return;
    if (m.event === 'phx_reply' && m.payload?.status === 'ok' && !live.on) {
      live.on = true;
      live.retry = 0;
      pulseOnce(); // o que mudou enquanto estava desligado
    } else if (m.event === 'broadcast') onLive(m.payload?.event);
    else if (m.event === 'phx_error' || m.event === 'phx_close') sock.close();
  };
  sock.onclose = () => {
    clearInterval(live.beat);
    live.on = false;
    live.ws = null;
    if (document.hidden) return; // volta quando a aba aparecer
    const wait = Math.min(60000, 2000 * 2 ** live.retry++);
    setTimeout(liveConnect, wait);
  };
}
function startLive(cfg) {
  if (!cfg || !('WebSocket' in window)) return;
  live.cfg = cfg;
  liveConnect();
  document.addEventListener('visibilitychange', () => {
    // aba escondida: desliga o canal (sem custo e sem conexão parada); aparece: religa
    if (document.hidden) live.ws?.close();
    else liveConnect();
  });
}

function connectEvents() {
  pulseOnce();
  // Com tempo real ligado: só rede de segurança (robô caiu, aviso perdido): 60s, parado 5 min.
  // Sem tempo real: conversa aberta 5s · resto 15s · parado há 10 min 60s. Aba escondida: nada.
  let lastPulse = Date.now();
  setInterval(() => {
    if (document.hidden) return;
    const every = live.on
      ? isIdle() ? 300000 : 60000
      : isIdle() ? 60000 : state.view === 'conversations' ? 5000 : 15000;
    if (Date.now() - lastPulse < every) return;
    lastPulse = Date.now();
    pulseOnce();
  }, 2500);
  document.addEventListener('visibilitychange', () => !document.hidden && pulseOnce());
}

function bindChat() {
  $('#chat-side').addEventListener('click', (event) => {
    if (event.target.closest('[data-side="ficha"]') && state.chat.activeId) openLead(state.chat.activeId);
  });
  $('#kb-save').addEventListener('click', saveKnowledgeForm);
  $('#chat-items').addEventListener('click', (event) => {
    const item = event.target.closest('[data-chat]');
    hidePeek();
    if (item) openChat(Number(item.dataset.chat));
  });
  bindChatPeek();
  $('#chat-search').addEventListener('input', (event) => {
    state.chat.search = event.target.value;
    renderChatList();
  });
  $('#notify-on').addEventListener('click', async () => {
    try {
      await Notification.requestPermission();
    } catch {
      /* ignore */
    }
    updateNotifyButton();
    if (Notification.permission === 'granted') toast('Avisos ativados.', 'success');
  });
  $('#wa-show').addEventListener('click', async () => {
    try {
      await api('/api/whatsapp/window', { method: 'POST', body: JSON.stringify({ state: 'normal' }) });
    } catch (error) {
      toast(error.message, 'error');
    }
  });
  $('#chat-pane').addEventListener('submit', (event) => {
    if (event.target.id === 'chat-composer') {
      event.preventDefault();
      sendChat();
    }
  });
  $('#chat-pane').addEventListener('keydown', (event) => {
    if (event.target.id === 'chat-input' && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendChat();
    }
  });
  $('#chat-pane').addEventListener('input', (event) => {
    if (event.target.id === 'chat-input') autoGrow(event.target);
  });
  $('#chat-pane').addEventListener('change', async (event) => {
    if (event.target.id !== 'chat-status' || !state.chat.lead) return;
    try {
      state.chat.lead = await api(`/api/leads/${state.chat.lead.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: event.target.value }),
      });
      toast('Status atualizado.', 'success');
      loadAll({ quiet: true });
      askAfterStatus(state.chat.lead, event.target.value);
    } catch (error) {
      toast(error.message, 'error');
    }
  });
  $('#chat-pane').addEventListener('click', (event) => {
    const opt = event.target.closest('[data-channel]');
    if (opt) {
      state.chat.channel = opt.dataset.channel;
      renderChannel();
      $('#chat-input')?.focus();
      return;
    }
    const id = event.target.closest('button')?.id;
    if (id === 'chat-open-lead') openLead(state.chat.activeId);
    if (id === 'chat-back') $('#chat-app').classList.remove('has-active');
    if (id === 'suggest-ask' || id === 'suggest-retry') {
      state.chat.suggestionFor = null;
      suggestChat();
    }
    if (id === 'suggest-dismiss') {
      state.chat.suggestion = null;
      $('#chat-suggest').innerHTML = '';
    }
    if (id === 'suggest-use' && state.chat.suggestion?.reply) {
      const input = $('#chat-input');
      input.value = state.chat.suggestion.reply;
      autoGrow(input);
      input.focus();
    }
  });
  updateNotifyButton();
  connectEvents();
  loadConversations();
}

/* ---------- Base de conhecimento ---------- */

const KB_HINTS = {
  services: 'O que você faz, em palavras simples. Ex: site que aparece no Google, cardápio online, pedido pelo WhatsApp.',
  pricing: 'Deixe desligado se preferir que a IA nunca fale de preço (ela passa para você).',
  cases: 'Resultados e clientes reais. Nunca coloque nada que não aconteceu.',
  faq: 'Perguntas comuns e a sua resposta. Ex: "Vocês fazem manutenção?" → "Sim, ...".',
  tone: 'Como você fala. Ex: informal, sem emoji, sem pressão.',
};

async function loadKnowledge() {
  const [entries, health] = await Promise.all([api('/api/knowledge'), api('/api/ai/health')]);
  $('#kb-list').innerHTML = entries
    .map(
      (k) => `<div class="kb-item" data-key="${esc(k.key)}">
        <div class="kb-head">
          <strong>${esc(k.title)}</strong>
          <span class="switch"><input type="checkbox" id="kb-on-${esc(k.key)}" ${k.active ? 'checked' : ''} /><label for="kb-on-${esc(k.key)}">Usar</label></span>
        </div>
        <textarea rows="4">${esc(k.content)}</textarea>
        <small class="hint">${esc(profile(perfil()).kbHints?.[k.key] || KB_HINTS[k.key] || '')}</small>
      </div>`
    )
    .join('');
  const status = $('#ai-status');
  status.className = `ai-status ${health.ok ? 'ok' : 'bad'}`;
  status.textContent = health.ok
    ? `IA pronta · ${health.model} (${health.provider === 'ollama' ? 'local' : 'nuvem'})`
    : health.error || `Modelo ${health.model} não encontrado. Rode: ollama pull ${health.model}`;
}

async function saveKnowledgeForm() {
  const entries = $$('#kb-list .kb-item').map((item) => ({
    key: item.dataset.key,
    content: item.querySelector('textarea').value,
    active: item.querySelector('input[type=checkbox]').checked,
  }));
  try {
    await api('/api/knowledge', { method: 'PUT', body: JSON.stringify({ entries }) });
    toast('Base salva. A IA já usa na próxima sugestão.', 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

bindChat();

/* ---------- Diagnóstico do site ---------- */

state.audit = { running: null, queued: 0, cache: {} };

const SEVERITY_LABEL = { alta: 'Alta', media: 'Média', baixa: 'Baixa' };

function canAuditLead(lead) {
  const op = siteOpportunity(lead.website);
  return Boolean(lead.website) && (op.key === 'site' || op.label === 'Site gratuito');
}

async function renderAuditBox(lead) {
  const box = $('#drawer-audit');
  if (!box) return;
  if (!canAuditLead(lead)) {
    box.innerHTML = '';
    return;
  }
  const busy = state.audit.running === lead.id;
  let report = state.audit.cache[lead.id];
  if (report === undefined) {
    box.innerHTML = '<div class="audit-head"><strong>Diagnóstico do site</strong></div><p class="muted small">Carregando…</p>';
    try {
      report = await api(`/api/leads/${lead.id}/audit`);
    } catch {
      report = null;
    }
    state.audit.cache[lead.id] = report;
    if (state.activeLead?.id !== lead.id) return;
  }
  const button = `<button class="btn ghost small" id="audit-run" type="button" ${busy ? 'disabled' : ''}>${busy ? 'Analisando…' : report ? 'Refazer' : 'Diagnosticar agora'}</button>`;
  if (!report) {
    box.innerHTML = `<div class="audit-head"><strong>Diagnóstico do site</strong>${button}</div>
      <p class="muted small">${busy ? 'Abrindo o site como um celular em 4G… leva uns 10 segundos.' : 'Ainda não analisado. O CRM abre o site como um celular e aponta o que está atrapalhando o negócio.'}</p>`;
    return;
  }
  const tone = report.health >= 80 ? 'good' : report.health >= 50 ? 'mid' : 'bad';
  const findings = report.findings || [];
  box.innerHTML = `
    <div class="audit-head"><strong>Diagnóstico do site</strong>${button}</div>
    <div class="audit-summary">
      <div class="health ${tone}" style="--p:${report.health}"><span>${report.health}</span><small>saúde</small></div>
      <div class="audit-facts">
        ${report.platformLabel ? `<span>Plataforma: <strong>${esc(report.platformLabel)}</strong>${report.ecommerce ? ' · loja virtual' : ''}</span>` : report.ecommerce ? '<span>Loja virtual</span>' : ''}
        ${report.ads?.length ? `<span>Anuncia: <strong>${esc(report.ads.join(', '))}</strong></span>` : ''}
        ${report.metrics?.lcp ? `<span>Abre em <strong>${report.metrics.lcp.toFixed(1)}s</strong> no celular (4G)</span>` : ''}
        ${report.metrics?.mb ? `<span>${report.metrics.mb} MB · ${report.metrics.requests} arquivos</span>` : ''}
        <span class="muted">Analisado ${esc(shortDateTime(report.at))}</span>
      </div>
      ${report.screenshot ? `<a href="/api/media/${encodeURIComponent(report.screenshot)}" target="_blank" rel="noopener" class="audit-shot" title="Como aparece no celular"><img src="/api/media/${encodeURIComponent(report.screenshot)}?v=${encodeURIComponent(report.at)}" alt="Site no celular" /></a>` : ''}
    </div>
    ${findings.length
      ? `<ul class="findings">${findings
          .map(
            (x) => `<li class="finding ${x.severity}">
              <span class="sev">${SEVERITY_LABEL[x.severity]}</span>
              <div><strong>${esc(x.title)}</strong>
              <p>Como falar: “${esc(x.pitch)}”</p></div>
            </li>`
          )
          .join('')}</ul>`
      : '<p class="audit-ok">Nenhum gargalo importante. Site bem cuidado: aqui o argumento é outro (novas funções, automações, loja).</p>'}
    ${report.down ? '' : '<div class="proposal-box" id="proposal-box"></div>'}
  `;
  if (!report.down) renderProposalBox(lead);
}

/* ---------- PDF de diagnóstico (modelo padrão) ---------- */

state.proposals = state.proposals || {}; // leadId -> { proposal, taskId, error }

async function renderProposalBox(lead) {
  const box = $('#proposal-box');
  if (!box) return;
  let entry = state.proposals[lead.id];
  if (!entry) {
    box.innerHTML = '<p class="muted small">Carregando PDF…</p>';
    try {
      entry = state.proposals[lead.id] = { proposal: (await api(`/api/leads/${lead.id}/proposal`)).proposal };
    } catch {
      entry = state.proposals[lead.id] = { proposal: null };
    }
    if (state.activeLead?.id !== lead.id) return;
  }
  const p = entry.proposal;
  const busy = Boolean(entry.taskId);
  const head = `<div class="proposal-head"><strong>PDF de diagnóstico</strong>${p && !busy ? `<span class="muted small">${esc(shortDateTime(p.at))}</span>` : ''}</div>`;
  if (busy) {
    box.innerHTML = `${head}<p class="muted small">Gerando o PDF no Mac: print do site, números e plano. Leva uns 30 segundos.</p>`;
    return;
  }
  const err = entry.error ? `<p class="proposal-error small">${esc(entry.error)}</p>` : '';
  if (!p) {
    box.innerHTML = `${head}<p class="muted small">Uma página com o print do site no celular, os números do diagnóstico e o que a gente faria. Visual limpo, pronto para mandar.</p>${err}
      <div class="proposal-actions"><button class="btn small" type="button" data-proposal="make">Gerar PDF</button></div>`;
    return;
  }
  box.innerHTML = `${head}${err}
    <a class="proposal-file" href="/api/leads/${lead.id}/proposal.pdf?v=${encodeURIComponent(p.at)}" target="_blank" rel="noopener">
      <span class="proposal-icon">PDF</span><span><strong>${esc(p.file)}</strong><small>${esc(p.headline || '')}</small></span>
    </a>
    <div class="proposal-actions">
      <button class="btn primary small" type="button" data-proposal="send">Enviar no WhatsApp</button>
      <a class="btn ghost small" href="/api/leads/${lead.id}/proposal.pdf?download=1&v=${encodeURIComponent(p.at)}">Baixar</a>
      <button class="btn ghost small" type="button" data-proposal="make">Gerar de novo</button>
    </div>`;
}

async function pollProposal(leadId) {
  const entry = state.proposals[leadId];
  if (!entry?.taskId) return;
  try {
    const r = await api(`/api/leads/${leadId}/proposal?task=${entry.taskId}`);
    const st = r.task?.status;
    if (st === 'done' || st === 'error' || !r.task) {
      state.proposals[leadId] = { proposal: r.proposal, error: st === 'error' ? r.task.error : null };
      if (st === 'done') toast('PDF de diagnóstico pronto.', 'success');
      if (state.activeLead?.id === leadId) renderProposalBox(state.activeLead);
      return;
    }
  } catch {
    /* tenta de novo */
  }
  setTimeout(() => pollProposal(leadId), 3000);
}

document.addEventListener('click', async (event) => {
  const btn = event.target.closest('[data-proposal]');
  if (!btn || !state.activeLead) return;
  const lead = state.activeLead;
  if (btn.dataset.proposal === 'make') {
    try {
      const r = await api(`/api/leads/${lead.id}/proposal`, { method: 'POST', body: '{}' });
      state.proposals[lead.id] = { ...(state.proposals[lead.id] || {}), taskId: r.taskId, error: null };
      renderProposalBox(lead);
      pollProposal(lead.id);
    } catch (error) {
      toast(error.message, 'error');
    }
  }
  if (btn.dataset.proposal === 'send') {
    const file = state.proposals[lead.id]?.proposal?.file || 'o PDF';
    if (!confirm(`Enviar "${file}" para ${lead.name} no WhatsApp agora?`)) return;
    btn.disabled = true;
    try {
      await api(`/api/leads/${lead.id}/proposal/send`, { method: 'POST', body: '{}' });
      toast('PDF na fila de envio. Aparece em Conversas quando sair.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }
});

function setAuditBulkLabel() {
  const btn = $('#audit-bulk');
  if (!btn) return;
  const { running, queued } = state.audit;
  const active = running || queued;
  btn.disabled = Boolean(active);
  btn.querySelector('span').textContent = active ? `Diagnosticando… faltam ${queued + (running ? 1 : 0)}` : 'Diagnosticar sites';
}

// Diagnóstico em segundo plano (robô): acompanha pelo pulso e atualiza a tela quando termina.
function onAuditPulse(audit) {
  if (!audit) return;
  const prev = pulse.audit;
  pulse.audit = audit;
  Object.assign(state.audit, { running: audit.running, queued: audit.queued });
  setAuditBulkLabel();
  if (!prev) return;
  if (prev.running && prev.running !== audit.running) {
    delete state.audit.cache[prev.running];
    if (state.activeLead?.id === prev.running) renderAuditBox(state.activeLead);
    loadAll({ quiet: true });
    if (!audit.running && !audit.queued) toast('Diagnóstico dos sites concluído.', 'success');
  } else if (state.activeLead && audit.running === state.activeLead.id && prev.running !== audit.running) {
    renderAuditBox(state.activeLead);
  }
}

function bindAudit() {
  $('#audit-bulk').addEventListener('click', async () => {
    try {
      const r = await api('/api/audit/bulk', { method: 'POST', body: '{}' });
      if (!r.added) toast('Todos os sites já foram diagnosticados nos últimos 30 dias.', 'success');
      else toast(`Diagnosticando ${r.added} site(s) em segundo plano. Pode continuar usando o CRM.`, 'success');
      Object.assign(state.audit, { running: r.running, queued: r.queued });
      setAuditBulkLabel();
    } catch (error) {
      toast(error.message, 'error');
    }
  });
  document.addEventListener('click', async (event) => {
    if (event.target.id !== 'audit-run' || !state.activeLead) return;
    const id = state.activeLead.id;
    try {
      const r = await api(`/api/leads/${id}/audit`, { method: 'POST', body: '{}' });
      Object.assign(state.audit, { running: r.running, queued: r.queued });
      renderAuditBox(state.activeLead);
    } catch (error) {
      toast(error.message, 'error');
    }
  });
  api('/api/audit/status')
    .then((st) => {
      Object.assign(state.audit, { running: st.running, queued: st.queued });
      setAuditBulkLabel();
    })
    .catch(() => {});
}

bindAudit();

// Sessão: mostra quem está logado e permite sair.
api('/api/me')
  .then((me) => {
    const who = document.getElementById('who');
    if (who && me) who.textContent = `${me.name || me.email} · ${me.workspaceName || 'sem CNPJ'}`;
    state.me = me;
    startLive(me?.realtime);
    renderTeamSwitch(me);
    if (pulse.team) renderTeamOnline(pulse.team);
    if (me?.isAdmin) document.getElementById('menu-users')?.classList.remove('hidden');
    else if (state.view === 'users') setView('pipeline');
    const ini = document.getElementById('me-initials');
    if (ini && me) ini.textContent = initials(me.name || me.email);
    renderGreeting();
    if (me && !me.tourDone) setTimeout(startTourWhenReady, 400);
  })
  .catch((error) => console.error('[me]', error));
// Troca de equipe (só aparece para quem está em mais de uma, ex.: Comercial + Pessoal).
function renderTeamSwitch(me) {
  const box = document.getElementById('menu-teams');
  const teams = me?.teams || [];
  if (!box || teams.length < 2) return;
  box.innerHTML = teams
    .map(
      (t) =>
        `<button type="button" class="menu-item team-item${t.id === me.workspaceId ? ' current' : ''}" data-team="${t.id}" role="menuitemradio" aria-checked="${t.id === me.workspaceId}">` +
        `<svg viewBox="0 0 24 24" aria-hidden="true">${t.id === me.workspaceId ? '<path d="m5 12 5 5 9-10"/>' : ''}</svg>${esc(t.name || 'sem CNPJ')}</button>`
    )
    .join('');
  box.classList.remove('hidden');
  box.addEventListener('click', async (event) => {
    const id = Number(event.target.closest('[data-team]')?.dataset.team);
    if (!id || id === me.workspaceId) return;
    try {
      await api('/api/me/team', { method: 'POST', body: JSON.stringify({ id }) });
      location.reload();
    } catch (error) {
      toast(error.message || 'Não deu para trocar de equipe.', 'error');
    }
  });
}
document.getElementById('logout')?.addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  location.replace('/login.html');
});


/* ---------- Admin: usuários cadastrados (só contas, nunca conversas) ---------- */
async function loadAdminUsers() {
  const { users, teams } = await api('/api/admin/users');
  const active = users.filter((u) => u.active).length;
  const pending = users.length - active;
  const tile = (n, label) => `<div class="admin-stat"><strong>${n}</strong><span>${label}</span></div>`;
  $('#admin-stats').innerHTML =
    tile(users.length, users.length === 1 ? 'usuário' : 'usuários') +
    tile(active, active === 1 ? 'com acesso' : 'com acesso') +
    tile(pending, pending === 1 ? 'convite pendente' : 'convites pendentes') +
    tile(teams.length, teams.length === 1 ? 'equipe' : 'equipes');
  const teamById = new Map(teams.map((t) => [t.id, t]));
  const active7 = teams.reduce((sum, t) => sum + Number(t.activeConversations || 0), 0);
  $('#admin-stats').innerHTML += tile(active7, active7 === 1 ? 'conversa ativa (7 dias)' : 'conversas ativas (7 dias)');
  $('#admin-users').innerHTML = users.length
    ? users
        .map(
          (u) => `<li class="admin-user">
        <span class="admin-avatar">${esc(initials(u.name || u.email))}</span>
        <div class="admin-who">
          <strong>${esc(u.name || u.email)}${u.isAdmin ? ' <span class="wa-badge">admin</span>' : ''}</strong>
          <span>${esc(u.email)}</span>
        </div>
        <div class="admin-meta">
          <span>${esc(u.workspaceName || 'sem CNPJ')} · ${u.role === 'owner' ? 'dono' : 'membro'}</span>
          <span>${u.active ? (u.lastSeenAt || u.lastLoginAt ? `online ${esc(seenAgo(u.lastSeenAt || u.lastLoginAt))}` : 'nunca entrou') : '<span class="wa-badge warn">convite pendente</span>'}</span>
          <span>${convLabel(teamById.get(u.workspaceId))}</span>
        </div>
      </li>`
        )
        .join('')
    : '<li class="hint">Ninguém cadastrado ainda.</li>';
}

function seenAgo(iso) {
  const min = Math.floor((Date.now() - Date.parse(iso)) / 60e3);
  if (min < 2) return 'agora';
  if (min < 60) return `há ${min} min`;
  if (min < 24 * 60) return `há ${Math.floor(min / 60)} h`;
  return `em ${dateTime(iso)}`;
}

function convLabel(team) {
  const n = Number(team?.activeConversations || 0);
  const total = Number(team?.conversations || 0);
  return `${n} ${n === 1 ? 'conversa ativa' : 'conversas ativas'} · ${total} no total`;
}

/* ---------- Coleta: empresas novas (CNPJ) ---------- */
let cnpjPoll = null;
async function loadCnpjBox() {
  const box = $('#cnpj-box');
  if (!box) return;
  clearTimeout(cnpjPoll);
  let info;
  try {
    info = await api('/api/cnpj');
  } catch (error) {
    box.innerHTML = `<span class="engine warn">${esc(error.message)}</span>`;
    return;
  }
  const select = $('#collect-ramo');
  if (select && select.options.length <= 1) {
    for (const r of info.ramos) select.add(new Option(r.label, r.id));
  }
  const fmt = (n) => Number(n || 0).toLocaleString('pt-BR');
  const month = (m) => (m ? m.split('-').reverse().join('/') : '');
  if (info.syncing) {
    box.innerHTML = `<div class="engine warn"><strong>Baixando a base da Receita (${esc(month(info.syncing.month))}): ${info.syncing.pct}%</strong>${esc(info.syncing.message || '')}<br><small>Leva de 30 min a 2 h. Pode usar o resto do Onigiri normalmente.</small></div>`;
  } else if (info.base) {
    box.innerHTML = `<span class="engine ok">● Base da Receita de ${esc(month(info.base.month))}: ${fmt(info.base.count)} empresas abertas até ${esc(shortDate(info.base.newest))}</span>`;
  } else {
    box.innerHTML = `<div class="engine warn">
        <strong>A base de empresas novas ainda não foi baixada.</strong>
        É a base pública da Receita Federal (uns 7 GB, uma vez por mês). O ${esc(info.robotName || 'Mac')} baixa e guarda só as empresas novas, e depois atualiza sozinho todo mês.
        ${info.error ? `<br><small class="warn-text">Última tentativa falhou: ${esc(info.error)}</small>` : ''}
        <div class="engine-key"><button type="button" class="btn small" id="cnpj-sync" ${info.robotOnline ? '' : 'disabled'}>${info.robotOnline ? 'Baixar base agora' : 'Mac offline'}</button></div>
      </div>`;
    $('#cnpj-sync')?.addEventListener('click', async (event) => {
      event.target.disabled = true;
      event.target.textContent = 'Pedindo ao Mac…';
      try {
        await api('/api/cnpj/sync', { method: 'POST' });
        toast('Pedido enviado. O download começa em instantes.');
        setTimeout(loadCnpjBox, 5000);
      } catch (error) {
        toast(error.message, 'error');
        event.target.disabled = false;
      }
    });
  }
  if (info.syncing && state.view === 'collect' && state.collectSource === 'cnpj') cnpjPoll = setTimeout(loadCnpjBox, 10000);
}
