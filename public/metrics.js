// Onigiri · Métricas. Semáforo: verde = deu certo, amarelo = em andamento, vermelho = atenção.
// Recebe do app.js: { api, toast, openChat, openLead }.

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (n) => Math.round(Number(n) || 0).toLocaleString('pt-BR');
const money = (n) => 'R$ ' + fmt(n);
const pct = (n) => (n === null || n === undefined ? '·' : String(Math.round(n * 10) / 10).replace('.', ','));
const C = { g: 'var(--mx-green)', y: 'var(--mx-yellow)', r: 'var(--mx-red)' };
const INK = { g: 'var(--mx-green-ink)', y: 'var(--mx-yellow-ink)', r: 'var(--mx-red-ink)' };
const LEVEL = { green: 'g', yellow: 'y', red: 'r' };

const ICONS = {
  send: '<path d="M22 2 11 13M22 2l-7 20-4-9-9-4Z"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/>',
  trophy: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0Z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  funnel: '<path d="M3 4h18l-7 8v6l-4 2v-8Z"/>',
  pie: '<path d="M21 12A9 9 0 1 1 12 3v9Z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15Z"/>',
  star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9Z"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7Z"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a2 2 0 0 0 3.4 0"/>',
  cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18"/>',
  bars: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  team: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20a6 6 0 0 1 12 0"/><path d="M16 4.6a3.2 3.2 0 0 1 0 6.2M18 14.4A6 6 0 0 1 21 20"/>',
  bulb: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3Z"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
};
const ico = (k) => `<svg class="mx-i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[k]}</svg>`;
const badge = (c, k) => `<span class="mx-badge ${c}">${ico(k)}</span>`;

const state = { days: 30, number: '', rankKey: 'template', data: null, numbers: [], loading: false };
let helpers = {};
let root = null;

function minutes(v) {
  if (v === null || v === undefined) return { n: '·', u: '' };
  if (v < 1) return { n: '<1', u: 'min' };
  if (v < 60) return { n: Math.round(v), u: 'min' };
  if (v < 60 * 48) return { n: pct(v / 60), u: 'h' };
  return { n: Math.round(v / 1440), u: 'dias' };
}
function hours(v) {
  if (v === null || v === undefined) return { n: '·', u: '' };
  return minutes(v * 60);
}

/* ---------- carregar ---------- */

export async function loadMetrics(el, h) {
  root = el;
  helpers = h;
  if (!root.dataset.ready) {
    root.dataset.ready = '1';
    root.innerHTML = shell();
    bind();
    helpers
      .api('/api/wa-numbers')
      .then((r) => {
        state.numbers = r.numbers || [];
        const sel = root.querySelector('#mx-number');
        if (state.numbers.length > 1) {
          sel.innerHTML =
            '<option value="">Todos os números</option>' +
            state.numbers.map((n) => `<option value="${n.id}">${esc(n.label || n.phone)}</option>`).join('');
          sel.classList.remove('hidden');
        }
      })
      .catch(() => {});
  }
  await refresh();
}

async function refresh() {
  if (state.loading) return;
  state.loading = true;
  root.classList.add('mx-loading');
  try {
    const q = new URLSearchParams({ days: state.days });
    if (state.number) q.set('number', state.number);
    state.data = await helpers.api(`/api/metrics?${q}`);
    render();
  } catch (error) {
    helpers.toast(error.message, 'error');
  } finally {
    state.loading = false;
    root.classList.remove('mx-loading');
  }
}

function shell() {
  return `
  <div class="mx">
    <div class="mx-bar">
      <div class="mx-key">
        <span><i class="mx-dot y"></i>Em andamento</span>
        <span><i class="mx-dot g"></i>Deu certo</span>
        <span><i class="mx-dot r"></i>Precisa de atenção</span>
      </div>
      <div class="mx-filters">
        <div class="mx-seg" id="mx-period">
          <button data-d="7">7 dias</button><button data-d="30" class="on">30 dias</button><button data-d="90">90 dias</button>
        </div>
        <select class="mx-select hidden" id="mx-number" aria-label="Número de WhatsApp"></select>
      </div>
    </div>
    <div id="mx-body"></div>
  </div>`;
}

function bind() {
  root.addEventListener('click', (e) => {
    const p = e.target.closest('#mx-period button');
    if (p) {
      root.querySelectorAll('#mx-period button').forEach((b) => b.classList.toggle('on', b === p));
      state.days = Number(p.dataset.d);
      return refresh();
    }
    const tab = e.target.closest('#mx-rank-tabs button');
    if (tab) {
      state.rankKey = tab.dataset.k;
      root.querySelectorAll('#mx-rank-tabs button').forEach((b) => b.classList.toggle('on', b === tab));
      return renderRank();
    }
    const act = e.target.closest('[data-mx-lead]');
    if (act) {
      const id = Number(act.dataset.mxLead);
      if (act.dataset.kind === 'chat') helpers.openChat(id);
      else helpers.openLead(id);
    }
  });
  root.addEventListener('change', (e) => {
    if (e.target.id === 'mx-number') {
      state.number = e.target.value;
      refresh();
    }
  });
}

/* ---------- desenhar ---------- */

function render() {
  const D = state.data;
  const body = root.querySelector('#mx-body');
  const k = D.kpis;
  const empty = !k.contacted.value && !k.wins.value;

  body.innerHTML = `
    ${D.needsMigration ? `<div class="mx-warn">${ico('bell')}Falta aplicar a migração de Métricas no banco. Funil e vendas ficam incompletos até lá.</div>` : ''}
    <section class="mx-card mx-summary">
      <div class="mx-face"><img src="/mascot.png?v=onigiri2" alt="" /></div>
      <p>${summary(D)}</p>
    </section>
    <section class="mx-grid mx-kpis">${kpis(D)}</section>
    ${empty ? emptyState() : ''}
    <section class="mx-grid mx-two">
      <div class="mx-card">
        ${head('y', 'funnel', 'Caminho até a venda', 'Dos leads contatados no período, quantos chegaram em cada etapa')}
        <div class="mx-flow">${funnel(D)}</div>
        <div class="mx-chips">
          <div class="mx-chip"><i class="mx-dot g"></i>De cada 100 contatados, <b>${D.funnel.contatados ? pct((D.funnel.ganhos / D.funnel.contatados) * 100) : '0'}</b> compram</div>
          <div class="mx-chip"><i class="mx-dot g"></i>Ticket médio <b>${D.ticket ? money(D.ticket) : '·'}</b></div>
        </div>
      </div>
      <div class="mx-card">
        ${head('g', 'pie', 'Quem a gente contatou', 'O que aconteceu depois da 1ª mensagem')}
        ${donut(D)}
        <div class="mx-subhead">${badge('r', 'x')}<div><b>Por que perdemos</b><p class="mx-hint">Motivo marcado ao mover o lead pra "Perdido"</p></div></div>
        ${lost(D)}
      </div>
    </section>
    <section class="mx-grid mx-two">
      <div class="mx-card">
        ${head('g', 'star', 'O que mais responde', '% que respondeu a 1ª mensagem · a linha é a média')}
        <div class="mx-seg mx-tabs" id="mx-rank-tabs">${rankTabs(D)}</div>
        <div id="mx-rank"></div>
      </div>
      <div class="mx-card">
        ${head('y', 'bolt', 'Rapidez', 'A bolinha mais pra esquerda é melhor')}
        ${speed(D)}
      </div>
    </section>
    <section class="mx-grid mx-two">
      <div class="mx-card">
        ${head('r', 'bell', 'Faça isso hoje', 'Conversas paradas que ainda podem virar venda')}
        ${attention(D)}
      </div>
      <div class="mx-card">
        ${head('g', 'cal', 'Melhor hora pra mandar', 'Quanto mais verde, mais gente respondeu a 1ª mensagem')}
        ${heat(D)}
      </div>
    </section>
    <section class="mx-grid mx-two">
      <div class="mx-card">
        <div class="mx-head">
          <div><h2>${badge('y', 'bars')}${D.seriesStep > 1 ? 'Mensagens por semana' : 'Mensagens por dia'}</h2></div>
          <div class="mx-legend"><span><i class="mx-dot y"></i>Enviadas</span><span><i class="mx-dot g"></i>Recebidas</span></div>
        </div>
        ${bars(D)}
      </div>
      <div class="mx-card">
        <div class="mx-head">
          <div><h2>${badge('g', 'team')}Equipe</h2><p class="mx-hint">Quem mandou mensagem no período</p></div>
          <div class="mx-legend"><span><i class="mx-dot g"></i>Fechou</span><span><i class="mx-dot y"></i>Conversando</span><span><i class="mx-dot r"></i>Sem resposta</span></div>
        </div>
        ${team(D)}
      </div>
    </section>`;
  renderRank();
  // anima as barras na entrada
  requestAnimationFrame(() => body.querySelectorAll('[data-w]').forEach((el) => (el.style.width = el.dataset.w)));
}

function head(c, icon, title, hint) {
  return `<div class="mx-head"><div><h2>${badge(c, icon)}${title}</h2>${hint ? `<p class="mx-hint">${hint}</p>` : ''}</div></div>`;
}

function periodText(days) {
  return days === 7 ? 'Nos últimos 7 dias' : days === 30 ? 'Nos últimos 30 dias' : 'Nos últimos 3 meses';
}

function summary(D) {
  const k = D.kpis;
  const s = D.speed;
  if (!k.contacted.value) {
    return `${periodText(D.days)} ninguém recebeu a primeira mensagem ainda. <span class="mx-hl y">Liga a automação</span> ou manda uma mensagem em Conversas e as métricas começam a aparecer aqui.`;
  }
  let text = `${periodText(D.days)} vocês falaram com <span class="mx-hl y">${fmt(k.contacted.value)} ${k.contacted.value === 1 ? 'lead' : 'leads'}</span>, <span class="mx-hl y">${fmt(k.rate.replied)} ${k.rate.replied === 1 ? 'respondeu' : 'responderam'}</span>`;
  text += k.wins.value
    ? ` e <span class="mx-hl g">${k.wins.value} ${k.wins.value === 1 ? 'virou venda' : 'viraram venda'}</span>${k.wins.revenue ? ` (${money(k.wins.revenue)})` : ''}.`
    : ' e ainda nenhuma venda fechou.';
  const todo = [];
  if (s.awaitingUs) todo.push(`<span class="mx-hl r">responder ${s.awaitingUs} ${s.awaitingUs === 1 ? 'lead que está' : 'leads que estão'} esperando</span>`);
  if (s.lateFollow) todo.push(`<span class="mx-hl r">fazer ${s.lateFollow} follow-up${s.lateFollow > 1 ? 's' : ''}</span>`);
  if (!todo.length && s.ours > 10) todo.push('<span class="mx-hl r">responder mais rápido</span>');
  if (!todo.length && k.rate.value !== null && k.rate.value < 10 && k.contacted.value >= 20) todo.push('<span class="mx-hl r">testar outra mensagem</span>');
  text += todo.length ? ` Agora: ${todo.join(' e ')}.` : ' <span class="mx-hl g">Tudo em dia</span> por aqui.';
  return text;
}

function delta(d, { goodWhenDown = false, unit = '%' } = {}) {
  if (d === null || d === undefined || !Number.isFinite(d)) return '';
  if (d === 0) return '<span class="mx-delta flat">= anterior</span>';
  const good = goodWhenDown ? d < 0 : d > 0;
  return `<span class="mx-delta ${good ? 'up' : 'down'}">${ico(d > 0 ? 'up' : 'down')}${Math.abs(d)}${unit}</span>`;
}

function spark(values, color) {
  const w = 200;
  const h = 38;
  if (!values.length || values.every((v) => !v)) return `<svg class="mx-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><path d="M0 ${h - 2} L${w} ${h - 2}" style="stroke:${color};opacity:.35"/></svg>`;
  const max = Math.max(...values);
  const pts = values.map((y, i) => [(i / Math.max(1, values.length - 1)) * w, h - 3 - (y / (max || 1)) * (h - 8)]);
  const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  return `<svg class="mx-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><path class="area" d="${d} L${w} ${h} L0 ${h}Z" style="fill:${color}"/><path d="${d}" style="stroke:${color}"/></svg>`;
}

function kpis(D) {
  const k = D.kpis;
  const s = D.series;
  // linha acumulada: com poucos dados fica legível (sobe a cada contato) em vez de um pico solto
  const cum = (key) => {
    let t = 0;
    return s.map((x) => (t += x[key]));
  };
  const resp = minutes(k.response.value);
  const respColor = k.response.value === null ? 'y' : k.response.value <= 10 ? 'g' : k.response.value <= 30 ? 'y' : 'r';
  const rateColor = k.rate.value === null ? 'y' : k.rate.value >= 20 ? 'g' : k.rate.value >= 8 ? 'y' : 'r';
  const cards = [
    { c: 'y', icon: 'send', label: 'Leads contatados', n: fmt(k.contacted.value), d: delta(k.contacted.delta), sub: 'receberam a 1ª mensagem', sp: cum('contacted') },
    { c: rateColor, icon: 'chat', label: 'Responderam', n: pct(k.rate.value), u: k.rate.value === null ? '' : '%', d: delta(k.rate.delta, { unit: ' pts' }), sub: `${fmt(k.rate.replied)} ${k.rate.replied === 1 ? 'pessoa' : 'pessoas'}`, sp: cum('replies') },
    { c: 'g', icon: 'trophy', label: 'Vendas fechadas', n: fmt(k.wins.value), d: delta(k.wins.delta), sub: k.wins.revenue ? money(k.wins.revenue) : 'marque como Ganho', sp: cum('wins') },
    { c: respColor, icon: 'clock', label: 'Tempo pra responder', n: resp.n, u: resp.u ? ' ' + resp.u : '', d: delta(k.response.delta, { goodWhenDown: true }), sub: 'meta: até 10 min', sp: cum('in') },
  ];
  return cards
    .map(
      (c, i) => `
    <div class="mx-card mx-kpi" style="--c:${C[c.c]};--i:${i}">
      <div class="mx-label">${badge(c.c, c.icon)}${c.label}</div>
      <div class="mx-num">${c.n}${c.u ? `<small>${c.u}</small>` : ''}</div>
      <div class="mx-foot">${c.d}<span>${c.sub}</span></div>
      ${spark(c.sp, C[c.c])}
    </div>`
    )
    .join('');
}

function emptyState() {
  return `<div class="mx-card mx-empty"><img src="/mascot.png?v=onigiri2" alt="" /><div><b>Ainda tem pouca coisa pra medir</b><p>Os gráficos enchem sozinhos conforme os leads recebem mensagem e respondem. Quanto mais conversas, mais certeiras ficam as dicas.</p></div></div>`;
}

function funnel(D) {
  const f = D.funnel;
  const steps = [
    ['Leads novos', f.novos, 'entraram no Onigiri', 'y'],
    ['Contatados', f.contatados, 'receberam mensagem', 'y'],
    ['Responderam', f.responderam, 'puxaram conversa', 'y'],
    ['Negociando', f.negociando, 'pediram preço ou reunião', 'y'],
    ['Fecharam', f.ganhos, 'viraram cliente', 'g'],
  ];
  const top = Math.max(1, ...steps.map((s) => s[1]));
  let html = '';
  steps.forEach(([name, v, sub, c], i) => {
    if (i > 1) {
      const prev = steps[i - 1][1];
      if (prev > 0) {
        const lostN = Math.max(0, prev - v);
        html += `<div class="mx-drop"><span>${lostN ? `${fmt(lostN)} ficaram pelo caminho · ` : ''}${Math.round((v / prev) * 100)}% seguiram</span></div>`;
      } else html += '<div class="mx-gap"></div>';
    } else if (i === 1) html += '<div class="mx-gap"></div>';
    const w = v ? Math.max(10, Math.sqrt(v / top) * 100) : 0;
    html += `<div class="mx-step"><div class="mx-step-lab"><b>${name}</b><span>${sub}</span></div>
      <div class="mx-step-track">${v ? `<div class="mx-step-bar ${c}" style="width:0" data-w="${w}%">${fmt(v)}</div>` : '<span class="mx-zero">0</span>'}</div></div>`;
  });
  return html;
}

function donut(D) {
  const d = D.donut;
  const total = d.replied + d.waiting + d.noReply;
  const parts = [
    ['g', d.replied, 'Responderam'],
    ['y', d.waiting, 'Aguardando (menos de 3 dias)'],
    ['r', d.noReply, 'Não responderam'],
  ];
  const R = 60;
  const L = 2 * Math.PI * R;
  let off = 0;
  const arcs = total
    ? parts
        .map(([c, v]) => {
          if (!v) return '';
          const len = (v / total) * L;
          const gap = parts.filter((p) => p[1]).length > 1 ? 4 : 0;
          const s = `<circle r="${R}" cx="75" cy="75" stroke="${C[c]}" stroke-dasharray="${Math.max(0.1, len - gap)} ${L}" stroke-dashoffset="${-off}"/>`;
          off += len;
          return s;
        })
        .join('')
    : '';
  const rate = total ? Math.round((d.replied / total) * 100) : 0;
  return `<div class="mx-donut-wrap">
    <div class="mx-donut"><svg viewBox="0 0 150 150"><circle r="${R}" cx="75" cy="75" class="track"/>${arcs}</svg>
      <div class="mx-donut-mid"><div><div class="mx-big" style="color:${INK.g}">${rate}%</div><small>responderam</small></div></div></div>
    <div class="mx-dl">${parts.map(([c, v, l]) => `<div><i class="mx-dot ${c}"></i>${l}<b>${fmt(v)}</b></div>`).join('')}</div>
  </div>`;
}

function lost(D) {
  if (!D.lost.length) return '<p class="mx-none">Nenhum lead perdido no período. 🎉</p>';
  const max = Math.max(...D.lost.map((x) => x.n));
  return `<div class="mx-rank">${D.lost
    .map(
      (x) => `<div class="mx-row mx-row-lost"><div class="mx-who"><span>${esc(x.label)}</span></div>
      <div class="mx-track"><div class="mx-fill" style="width:0;background:${C.r}" data-w="${(x.n / max) * 100}%"></div></div>
      <div class="mx-pct" style="color:${INK.r}">${x.n}</div></div>`
    )
    .join('')}</div>`;
}

const RANK_TABS = [
  ['template', 'Mensagem'],
  ['fonte', 'De onde veio'],
  ['nicho', 'Nicho'],
  ['cidade', 'Cidade'],
  ['saude', 'Nota do site'],
];
function rankTabs(D) {
  const tabs = RANK_TABS.filter(([k]) => D.rank[k]?.length);
  if (!tabs.find(([k]) => k === state.rankKey)) state.rankKey = tabs[0]?.[0] || 'template';
  return tabs.map(([k, l]) => `<button data-k="${k}" class="${k === state.rankKey ? 'on' : ''}">${l}</button>`).join('');
}

function renderRank() {
  const el = root.querySelector('#mx-rank');
  if (!el) return;
  const rows = state.data.rank[state.rankKey] || [];
  if (!rows.length) {
    el.innerHTML = '<p class="mx-none">Ainda sem dados suficientes pra comparar.</p>';
    return;
  }
  const max = Math.max(5, ...rows.map((x) => x.rate)) * 1.08;
  const totalN = rows.reduce((s, x) => s + x.n, 0);
  const avg = rows.reduce((s, x) => s + x.replied, 0) / (totalN || 1) * 100;
  const color = (r) => (rows.length < 2 ? 'y' : r >= avg * 1.15 && r > 0 ? 'g' : r <= avg * 0.75 ? 'r' : 'y');
  let html = `<div class="mx-rank">${rows
    .map((x) => {
      const c = color(x.rate);
      return `<div class="mx-row"><div class="mx-who"><span>${esc(x.label)}</span><small>${esc(x.sub ? x.sub + ' · ' : '')}${x.n} ${x.n === 1 ? 'lead' : 'leads'}</small></div>
        <div class="mx-track"><div class="mx-fill" style="width:0;background:${C[c]}" data-w="${Math.max(x.rate ? 2 : 0, (x.rate / max) * 100)}%"></div>
          ${rows.length > 1 ? `<i class="mx-avg" style="left:${(avg / max) * 100}%"></i>` : ''}</div>
        <div class="mx-pct" style="color:${INK[c]}">${pct(x.rate)}%</div></div>`;
    })
    .join('')}</div>`;
  const best = rows[0];
  const worst = rows[rows.length - 1];
  if (rows.length > 1 && best.rate > 0 && totalN >= 10) {
    const times = worst.rate ? `${pct(best.rate / worst.rate)}x mais que` : 'bem mais que';
    html += `<div class="mx-tip">${ico('bulb')}<span><b>${esc(best.label)}</b> responde ${times} <b>${esc(worst.label)}</b>. Vale focar a coleta e as mensagens aí.</span></div>`;
  } else if (totalN < 10) {
    html += `<div class="mx-tip soft">${ico('bulb')}<span>Com poucos leads a comparação ainda engana. Com uns 30 contatos já dá pra confiar.</span></div>`;
  }
  el.innerHTML = html;
  requestAnimationFrame(() => el.querySelectorAll('[data-w]').forEach((b) => (b.style.width = b.dataset.w)));
}

function meter(label, value, pos, c, verdict) {
  const off = value.n === '·';
  return `<div class="mx-sp ${off ? 'off' : ''}" style="--c:${C[c]};--ink:${INK[c]}">
    <span class="mx-sp-t">${label}</span><div class="mx-num">${value.n}${value.u ? `<small> ${value.u}</small>` : ''}</div>
    <div class="mx-meter"><i style="left:${Math.min(96, Math.max(4, pos * 100))}%"></i></div><span class="mx-verdict">${verdict}</span></div>`;
}

function speed(D) {
  const s = D.speed;
  const scale = (v, good, bad) => (v === null ? 0.5 : Math.log1p(v) / Math.log1p(bad * 1.6));
  const ours = s.ours;
  const oc = ours === null ? 'y' : ours <= 10 ? 'g' : ours <= 30 ? 'y' : 'r';
  const theirs = s.theirs;
  const tc = theirs === null ? 'y' : theirs <= 2 ? 'g' : theirs <= 24 ? 'y' : 'r';
  const cyc = s.cycle;
  const cc = cyc === null ? 'y' : cyc <= 7 ? 'g' : cyc <= 21 ? 'y' : 'r';
  const wait = s.awaitingUs + s.lateFollow;
  const wc = wait === 0 ? 'g' : wait <= 3 ? 'y' : 'r';
  return `<div class="mx-speed">
    ${meter('A gente responde o lead em', minutes(ours), scale(ours, 10, 60), oc, ours === null ? 'Sem conversa ainda' : oc === 'g' ? 'Rápido' : oc === 'y' ? 'Ok, meta é até 10 min' : 'Lento: meta é até 10 min')}
    ${meter('O lead responde a gente em', hours(theirs), scale(theirs, 1, 48), tc, theirs === null ? 'Ninguém respondeu ainda' : tc === 'g' ? 'Rápido' : 'Normal')}
    ${meter('Do 1º contato até fechar', cyc === null ? { n: '·', u: '' } : { n: pct(cyc), u: 'dias' }, scale(cyc, 7, 30), cc, cyc === null ? 'Nenhuma venda no período' : cc === 'g' ? 'Rápido' : cc === 'y' ? 'Normal' : 'Demorado')}
    ${meter('Esperando retorno da gente', { n: wait, u: '' }, wait ? scale(wait, 1, 10) : 0, wc, wait === 0 ? 'Tudo respondido' : `${s.awaitingUs} sem resposta · ${s.lateFollow} follow-up${s.lateFollow === 1 ? '' : 's'}`)}
  </div>`;
}

function initials(name) {
  return String(name || '?')
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
}

function attention(D) {
  if (!D.attention.length) {
    return `<div class="mx-allgood">${badge('g', 'check')}<div><b>Tudo em dia!</b><p class="mx-hint">Ninguém esperando resposta e nenhum follow-up atrasado.</p></div></div>`;
  }
  const more = D.attentionTotal - D.attention.length;
  return `<div class="mx-list">${D.attention
    .map((a) => {
      const c = LEVEL[a.level] || 'y';
      return `<div class="mx-lead ${c}" style="--c:${C[c]};--ink:${INK[c]}">
        <div class="mx-av">${esc(initials(a.name))}</div>
        <div class="mx-lead-main" data-mx-lead="${a.id}" data-kind="lead"><div class="mx-nm">${esc(a.name)}</div><div class="mx-why">${esc(a.why)}</div>
        ${a.quote ? `<div class="mx-quote">“${esc(a.quote)}”</div>` : ''}</div>
        <button class="mx-go" type="button" data-mx-lead="${a.id}" data-kind="${a.kind}">${esc(a.action)}</button>
      </div>`;
    })
    .join('')}</div>${more > 0 ? `<p class="mx-more">+ ${more} ${more === 1 ? 'outra conversa' : 'outras conversas'} esperando</p>` : ''}`;
}

function heat(D) {
  const dias = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
  const total = D.heat.flat().reduce((s, c) => s + c.n, 0);
  const minN = total >= 60 ? 3 : 1;
  let best = null;
  D.heat.forEach((row, di) =>
    row.forEach((c, h) => {
      if (c.n >= minN && c.r && (!best || c.r / c.n > best.rate || (c.r / c.n === best.rate && c.n > best.n))) best = { di, h, rate: c.r / c.n, n: c.n };
    })
  );
  let html = '<div class="mx-heat"><span></span>' + Array.from({ length: 12 }, (_, i) => `<span class="mx-h">${i % 2 ? '' : 8 + i + 'h'}</span>`).join('');
  D.heat.forEach((row, di) => {
    html += `<span class="mx-hl-day">${dias[di]}</span>`;
    row.forEach((c, h) => {
      const isBest = best && best.di === di && best.h === h;
      const a = c.n ? 0.14 + (c.r / c.n) * 0.86 : 0;
      const cls = !c.n ? 'none' : c.r ? '' : 'sent';
      html += `<span class="mx-c ${cls} ${isBest ? 'best' : ''}" style="--a:${a.toFixed(2)}" title="${dias[di]} ${8 + h}h · ${c.n ? `${c.n} enviada${c.n > 1 ? 's' : ''}, ${c.r} respondeu` : 'nada enviado'}"></span>`;
    });
  });
  html += '</div>';
  html += `<div class="mx-scale"><span class="mx-sw none"></span>nada enviado <span class="mx-sw sent"></span>ninguém respondeu <span class="mx-sw grad"></span>mais respostas</div>`;
  html += best
    ? `<p class="mx-heat-best">${badge('g', 'star')}<span>Melhor horário até agora: <b>${dias[best.di]} às ${8 + best.h}h</b>${total < 30 ? ' · ainda poucos envios, fica mais preciso com o tempo' : ''}</span></p>`
    : '<p class="mx-heat-best muted">Assim que alguém responder, o melhor horário aparece aqui.</p>';
  return html;
}

function bars(D) {
  const s = D.series;
  const max = Math.max(1, ...s.map((x) => x.out + x.in));
  const label = (day) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;
  const every = Math.ceil(s.length / 6);
  return `<div class="mx-bars">${s
    .map(
      (x, i) => `<div class="mx-b" title="${D.seriesStep > 1 ? 'Semana de ' : ''}${label(x.day)} · ${x.out} enviadas · ${x.in} recebidas">
        <div class="mx-b-stack"><div class="mx-b-o" style="height:${(x.out / max) * 100}%"></div><div class="mx-b-i" style="height:${(x.in / max) * 100}%"></div></div>
        <span class="mx-b-l">${i % every === 0 || i === s.length - 1 ? label(x.day) : ''}</span></div>`
    )
    .join('')}</div>`;
}

function team(D) {
  if (!D.team.length) return '<p class="mx-none">Ninguém mandou mensagem no período.</p>';
  return `<div class="mx-people">${D.team
    .map((p) => {
      const tot = Math.max(1, p.wins + p.talking + p.stalled);
      return `<div class="mx-person"><div class="mx-av ${p.robot ? 'robot' : ''}">${p.robot ? '🤖' : esc(initials(p.name))}</div><div>
        <div class="mx-person-top"><b>${esc(p.name)}</b><span>${p.wins ? `<b style="color:${INK.g}">${p.wins} ${p.wins === 1 ? 'venda' : 'vendas'}</b> · ` : ''}${p.conversations} ${p.conversations === 1 ? 'conversa' : 'conversas'} · ${p.sent} ${p.sent === 1 ? 'msg' : 'msgs'}</span></div>
        <div class="mx-stack">
          <i style="width:0;background:${C.g}" data-w="${(p.wins / tot) * 100}%"></i><i style="width:0;background:${C.y}" data-w="${(p.talking / tot) * 100}%"></i><i style="width:0;background:${C.r}" data-w="${(p.stalled / tot) * 100}%"></i>
        </div></div></div>`;
    })
    .join('')}</div>`;
}

/* ---------- motivo de perda / valor da venda ---------- */

const LOST_REASONS = ['Achou caro', 'Já tem fornecedor', 'Sem interesse agora', 'Sumiu na conversa', 'Pediu pra não chamar', 'Fechou com outro'];

/** Pergunta o motivo (Perdido) ou o valor (Ganho, se ainda não tem). Devolve o PATCH ou null. */
export function askOutcome(lead, status) {
  if (status === 'perdido') return sheet(lead, 'lost');
  if (status === 'ganho' && !(Number(lead?.value) > 0)) return sheet(lead, 'won');
  return Promise.resolve(null);
}

function sheet(lead, kind) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'mx-sheet-wrap';
    wrap.innerHTML =
      kind === 'lost'
        ? `<div class="mx-sheet" role="dialog" aria-modal="true" aria-label="Motivo da perda">
            <div class="mx-sheet-ico r">${ico('x')}</div>
            <h3>Por que não rolou?</h3>
            <p>${esc(lead?.name || 'Lead')}. Isso aparece em Métricas pra vocês saberem onde estão perdendo venda.</p>
            <div class="mx-reasons">${LOST_REASONS.map((r) => `<button type="button" data-r="${esc(r)}">${esc(r)}</button>`).join('')}</div>
            <input class="mx-input" placeholder="Outro motivo..." maxlength="80" />
            <div class="mx-sheet-actions"><button type="button" class="mx-skip">Pular</button><button type="button" class="mx-save r">Salvar</button></div>
          </div>`
        : `<div class="mx-sheet" role="dialog" aria-modal="true" aria-label="Valor da venda">
            <div class="mx-sheet-ico g">${ico('trophy')}</div>
            <h3>Venda fechada! 🎉</h3>
            <p>Quanto foi a venda com ${esc(lead?.name || 'esse lead')}? Entra na receita e no ticket médio.</p>
            <div class="mx-money"><b>R$</b><input class="mx-input" type="number" min="0" step="1" inputmode="decimal" placeholder="0" aria-label="Valor da venda em reais" /></div>
            <div class="mx-sheet-actions"><button type="button" class="mx-skip">Depois</button><button type="button" class="mx-save g">Salvar</button></div>
          </div>`;
    document.body.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('show'));
    const input = wrap.querySelector('.mx-input');
    setTimeout(() => (kind === 'won' ? input.focus() : null), 120);
    let picked = '';
    const close = (val) => {
      wrap.classList.remove('show');
      setTimeout(() => wrap.remove(), 220);
      document.removeEventListener('keydown', onKey);
      resolve(val);
    };
    const save = () => {
      if (kind === 'lost') {
        const r = input.value.trim() || picked;
        close(r ? { lostReason: r } : null);
      } else {
        const v = Number(String(input.value).replace(',', '.'));
        close(v > 0 ? { value: v } : null);
      }
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(null);
      if (e.key === 'Enter' && e.target === input) save();
    };
    document.addEventListener('keydown', onKey);
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap || e.target.closest('.mx-skip')) return close(null);
      const r = e.target.closest('[data-r]');
      if (r) {
        picked = r.dataset.r;
        input.value = '';
        return close({ lostReason: picked });
      }
      if (e.target.closest('.mx-save')) save();
    });
  });
}
