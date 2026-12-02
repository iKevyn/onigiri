// PDF de diagnóstico (modelo padrão): 1 página A4 com print do site no celular, números do diagnóstico,
// 2 a 3 achados, plano de 3 passos e convite pro WhatsApp.
// Roda no robô (Mac): precisa do Chrome. Os textos saem do diagnóstico, escritos à mão por tipo de achado,
// então o PDF fica bom com qualquer IA (ou nenhuma). O PDF é guardado no banco e abre de qualquer lugar.
import { db } from './db.js';
import { ws } from './ws.js';
import { auditLeadNow, dismissOverlays, getAudit } from './audit.js';

const DAY = 86400000;
const nowIso = () => new Date().toISOString();
const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// sem travessão em texto de cliente
const clean = (t) => String(t || '').replace(/\s*[—–]\s*/g, ', ').replace(/\s+-\s+/g, ', ').replace(/\s+/g, ' ').trim();
const fmt = (n, d = 1) => Number(n).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });

/* ---------------- Textos por achado ---------------- */

// título curto + explicação para dono de negócio + o que a gente faria
const COPY = {
  down: { t: 'O site está fora do ar', p: 'Quem procura a marca no Google cai numa página com erro e vai para o concorrente.', fix: ['Site no ar de novo', 'Colocar o site para abrir e monitorar para não cair mais.'] },
  'http-error': { t: 'O site abre com erro', p: 'A página principal responde com erro, e parte de quem chega desiste ali mesmo.', fix: ['Corrigir o erro', 'Achar a causa do erro e deixar a página principal abrindo sempre.'] },
  unstable: { t: 'O site às vezes não carrega no celular', p: 'No teste de celular a página falhou. Cada falha é uma visita perdida.', fix: ['Site estável', 'Achar o que derruba o carregamento e deixar o site leve.'] },
  crash: { t: 'Não carregou no teste de 4G', p: 'Num celular comum no 4G a página travou. É assim que boa parte dos clientes acessa.', fix: ['Site estável no 4G', 'Reduzir o que trava no celular para abrir em qualquer rede.'] },
  slow: { t: 'Demora para abrir no celular', p: 'A primeira tela leva {lcp} s para aparecer. Muita gente desiste antes de ver o produto.', fix: ['Primeira tela mais rápida', 'Otimizar imagens e scripts do topo para abrir abaixo de 2,5 s.'] },
  slowish: { t: 'Primeira tela demora {lcp} s no celular', p: 'Parece pouco, mas quem chega pelo celular tem pouca paciência, e parte das visitas se perde antes de ver o produto.', fix: ['Primeira tela mais rápida', 'Otimizar banner e imagens do topo para abrir abaixo de 2,5 s no celular.'] },
  'ads-waste': { t: 'Paga anúncio, mas o site perde a visita', p: 'O anúncio traz a pessoa, mas o site demora ou quebra no celular. Parte da verba vai embora antes da página aparecer.', fix: ['Anúncio que converte', 'Deixar a página de destino rápida e pronta para o celular.'] },
  heavy: { t: 'Página pesada ({mb} MB)', p: 'O celular precisa baixar muita coisa antes de mostrar a página, e isso gasta tempo e dados do cliente.', fix: ['Página mais leve', 'Comprimir imagens e cortar scripts que não ajudam a vender.'] },
  images: { t: 'Imagens grandes demais', p: 'Algumas imagens são muito maiores do que a tela precisa e atrasam a abertura.', fix: ['Imagens otimizadas', 'Converter e redimensionar as imagens sem perder qualidade.'] },
  'no-viewport': { t: 'Não está adaptado ao celular', p: 'No celular a página aparece miniatura, e o cliente precisa dar zoom para ler.', fix: ['Celular em primeiro lugar', 'Adaptar o layout para o celular, onde está a maior parte das visitas.'] },
  overflow: { t: 'Layout quebra no celular', p: 'A página sobra para os lados no celular e passa impressão de site mal cuidado.', fix: ['Celular sem quebras', 'Ajustar o layout para caber certinho em qualquer tela.'] },
  'no-https': { t: 'Site sem cadeado de segurança', p: 'O navegador avisa que o site não é seguro, e isso afasta quem ia comprar ou deixar contato.', fix: ['Site seguro', 'Ativar o cadeado (HTTPS) e redirecionar tudo para a versão segura.'] },
  'no-whatsapp': { t: 'Sem botão de WhatsApp', p: 'Quem tem dúvida não acha um jeito rápido de chamar, e é pelo WhatsApp que o cliente quer falar.', fix: ['WhatsApp à mão', 'Botão de WhatsApp em todas as páginas, com mensagem pronta.'] },
  'no-reviews': { t: 'Sem avaliações de clientes', p: 'A loja não mostra o que outros clientes acharam. Para quem não conhece a marca, é a prova que mais convence.', fix: ['Avaliações com foto', 'Ativar avaliações e pedir para as últimas clientes, com foto.'] },
  'no-search': { t: 'Loja sem busca', p: 'Quem já sabe o que quer não tem como procurar, e acaba saindo.', fix: ['Busca que acha', 'Busca visível no topo, com sugestões enquanto digita.'] },
  'no-og': { t: 'Link sem prévia no WhatsApp', p: 'Quando alguém manda o link do site, não aparece foto nem prévia, e o link parece estranho.', fix: ['Link bonito no WhatsApp', 'Imagem e descrição de prévia para cada página compartilhada.'] },
  'no-pixel': { t: 'Sem Pixel da Meta', p: 'Sem o pixel não dá para medir vendas dos anúncios nem anunciar para quem já visitou o site.', fix: ['Anúncio que mede', 'Instalar Pixel e API de conversões para medir e remarketing.'] },
  'no-ads': { t: 'Ainda não anuncia', p: 'Não encontramos nenhum pixel de anúncio. Há espaço para crescer com tráfego pago.', fix: ['Pronto para anunciar', 'Preparar site e pixel para começar a anunciar medindo tudo.'] },
  'ads-partial': { t: 'Anuncia em um canal só', p: 'Os anúncios rodam em um só lugar. Dá para alcançar quem pesquisa ou quem rola o feed também.', fix: ['Mais um canal', 'Preparar o site e a medição para o segundo canal de anúncio.'] },
  'free-builder': { t: 'Site em construtor gratuito', p: 'O endereço e as limitações do construtor passam menos confiança e travam o crescimento.', fix: ['Site próprio', 'Site rápido no domínio da marca, pronto para crescer.'] },
  stale: { t: 'Site parece parado', p: 'O rodapé mostra um ano antigo, e isso passa a impressão de marca pouco ativa.', fix: ['Site atualizado', 'Atualizar conteúdo, rodapé e vitrines com o que a marca faz hoje.'] },
  title: { t: 'Título genérico no Google', p: 'No Google o site aparece com um título vago, que não diz o que a marca vende.', fix: ['Aparecer melhor no Google', 'Título e descrição claros em cada página.'] },
  'no-description': { t: 'Sem descrição para o Google', p: 'No Google aparece um texto aleatório embaixo do nome, em vez de uma descrição bem escrita.', fix: ['Aparecer melhor no Google', 'Título e descrição claros em cada página.'] },
  'no-local': { t: 'Google não entende o negócio local', p: 'O site não informa endereço e horário de um jeito que o Google lê, e isso pesa nas buscas da região.', fix: ['Busca local', 'Dados do negócio e mapa para aparecer nas buscas da região.'] },
  'no-tel': { t: 'Telefone não é clicável', p: 'No celular a pessoa precisa copiar o número em vez de tocar para ligar.', fix: ['Contato em um toque', 'Telefone e WhatsApp clicáveis em todo o site.'] },
  'no-video': { t: 'Site sem vídeo', p: 'Vídeo mostra o produto em uso e segura a atenção de quem chega pelo celular.', fix: ['Vídeo que vende', 'Vídeo curto do produto na home e nas páginas principais.'] },
  'default-theme': { t: 'Tema padrão da plataforma', p: 'A loja usa o visual padrão e fica parecida com muitas outras.', fix: ['Visual com a cara da marca', 'Tema ajustado à identidade da marca, sem refazer a loja.'] },
};
// passos extras quando o diagnóstico não rende 3 (cada um só entra se fizer sentido pro site)
const FIX_FILL = [
  { when: (c) => c.ecommerce, fix: ['Produto que vende mais', 'Página de produto com medidas, kits e provas para subir o ticket.'] },
  { when: (c) => c.ecommerce, fix: ['Recuperar quem quase comprou', 'Carrinho abandonado e recompra pelo WhatsApp, no automático.'] },
  { when: (c) => !c.whatsapp, fix: ['Contato em um toque', 'WhatsApp e formulário que chegam direto para quem atende.'] },
  { when: (c) => !c.ecommerce, fix: ['Página que vira contato', 'Serviços, provas e um caminho curto até o WhatsApp.'] },
  { when: (c) => c.lcp && c.lcp >= 2.5, fix: ['Primeira tela mais rápida', 'Otimizar o topo para abrir abaixo de 2,5 s no celular.'] },
  { when: () => true, fix: ['Medir o que vende', 'Eventos de compra e contato medidos para saber o que traz resultado.'] },
];
const SPEED = new Set(['slow', 'slowish', 'ads-waste', 'heavy', 'images']);

function brandOf(name, domain) {
  let b = String(name || '').split(/\s[|·:•]\s|\s[-–—]\s/)[0].trim();
  if (!b || b.length > 26) b = (domain || '').replace(/^www\./, '').split('.')[0] || b;
  b = b.length > 26 ? b.slice(0, 26).trim() : b;
  return b.charAt(0).toUpperCase() + b.slice(1);
}

/** Monta todos os textos e números do PDF a partir do lead + diagnóstico. */
export function buildCopy(lead, audit) {
  const m = audit.metrics || {};
  const lcp = m.lcp ? Number(m.lcp) : null;
  const ids = new Set((audit.findings || []).map((x) => x.id));
  const domain = (lead.domain || '').replace(/^www\./, '');
  const brand = brandOf(lead.name, domain);
  const ads = audit.ads || [];
  const fill = (s) => clean(String(s).replace('{lcp}', lcp ? fmt(lcp) : '').replace('{mb}', m.mb ? fmt(m.mb) : ''));

  // pontos fortes medidos
  const strengths = [];
  if (!ids.has('no-reviews') && audit.ecommerce) strengths.push('avaliações na vitrine');
  if (!ids.has('no-whatsapp')) strengths.push('WhatsApp à mão');
  if (!ids.has('no-search') && audit.ecommerce) strengths.push('busca visível');
  if (!ids.has('no-https') && !audit.down) strengths.push('site seguro');
  const loadIssue = ['crash', 'unstable', 'slow', 'slowish', 'heavy', 'images', 'ads-waste'].some((k) => ids.has(k));
  if (lcp && lcp < 2.5 && !loadIssue) strengths.push('abre rápido no celular');
  if (m.mb && m.mb < 1.5 && !loadIssue) strengths.push('página leve');
  const listPt = (a) => (a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} e ${a.at(-1)}`);

  // achados: os que pesam primeiro (máx. 2) + card de ponto forte
  const order = { alta: 0, media: 1, baixa: 2 };
  const issues = (audit.findings || [])
    .filter((x) => COPY[x.id])
    .sort((a, b) => order[a.severity] - order[b.severity])
    .slice(0, 2)
    .map((x) => ({ id: x.id, title: fill(COPY[x.id].t), text: fill(COPY[x.id].p), sev: x.severity }));
  const top = issues[0];

  const headline = ads.length
    ? [`A ${brand} já paga anúncio.`, top && SPEED.has(top.id) ? 'Falta o site abrir mais rápido.' : 'O site pode devolver mais.']
    : [`A ${brand} tem uma boa base.`, top ? 'Dá para vender mais com o mesmo site.' : 'Dá para crescer em cima dela.'];
  const lead1 = `Abrimos o site como um cliente que chega pelo celular, numa conexão comum.`;
  const lead2 = strengths.length >= 2 ? ` A base é boa: **${listPt(strengths.slice(0, 3))}**.` : '';
  const lead3 = top ? ` O que mais segura a venda hoje: ${top.title.charAt(0).toLowerCase()}${top.title.slice(1)}.` : ' Não achamos nada grave, só ajustes finos.';

  const health = Number(audit.health) || 0;
  const scoreText =
    health >= 85 ? 'Site bem montado. Os ajustes que faltam são finos, mas pesam na venda.' : health >= 65 ? 'Base boa, com pontos que estão custando venda hoje.' : 'Tem pontos importantes travando a venda.';

  // plano: 1 passo por achado + completa até 3
  const plan = [];
  const seen = new Set();
  for (const x of [...issues, ...(audit.findings || []).filter((f) => COPY[f.id])]) {
    const fx = COPY[x.id]?.fix;
    if (fx && !seen.has(fx[0])) {
      seen.add(fx[0]);
      plan.push(fx);
    }
    if (plan.length === 3) break;
  }
  const ctx = { ecommerce: Boolean(audit.ecommerce), whatsapp: !ids.has('no-whatsapp'), lcp };
  for (const { when, fix } of FIX_FILL) {
    if (plan.length >= 3) break;
    if (when(ctx) && !seen.has(fix[0])) {
      seen.add(fix[0]);
      plan.push(fix);
    }
  }

  return {
    brand,
    domain,
    platform: audit.platformLabel || lead.platform || '',
    headline,
    lead: clean(lead1 + lead2 + lead3),
    health,
    scoreText,
    lcp,
    crash: ids.has('crash') || ids.has('unstable'),
    mb: m.mb || null,
    requests: m.requests || null,
    ecommerce: Boolean(audit.ecommerce),
    reviews: !ids.has('no-reviews'),
    whatsapp: !ids.has('no-whatsapp'),
    ads,
    issues,
    strengths: strengths.length ? `${listPt(strengths.slice(0, 4)).charAt(0).toUpperCase()}${listPt(strengths.slice(0, 4)).slice(1)}. Dá para crescer sem refazer nada.` : '',
    plan: plan.slice(0, 3).map(([t, p], i) => ({ week: i < 2 ? 'Semana 1' : 'Semana 2', title: clean(t), text: clean(p) })),
  };
}

/* ---------------- HTML (modelo padrão) ---------------- */

const CSS = `
:root{--bg:#fff;--card:#f5f5f7;--line:rgba(0,0,0,.08);--fg:#1d1d1f;--muted:#6e6e73;--accent:#0071e3;--green:#248a3d;--amber:#b25000;--red:#d70015;--font:'Mona Sans',-apple-system,BlinkMacSystemFont,sans-serif}
@page{size:A4;margin:0}*{box-sizing:border-box;margin:0;padding:0}
html,body{background:var(--bg);color:var(--fg);font-family:var(--font);-webkit-font-smoothing:antialiased;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.page{width:210mm;height:297mm;padding:13mm 14mm 9mm;overflow:hidden;display:flex;flex-direction:column;gap:10px}
.top{display:flex;justify-content:space-between;align-items:baseline;padding-bottom:11px;border-bottom:1px solid var(--line)}
.logo{font-size:21px;font-weight:700;letter-spacing:-.3px}.logo i{font-style:normal;color:var(--accent)}
.small{font-size:10px;color:var(--muted);font-weight:500}
.eyebrow{font-size:11px;font-weight:600;color:var(--accent)}
h1{font-size:29px;font-weight:700;letter-spacing:-.03em;line-height:1.07;margin-top:5px;font-stretch:105%}h1 em{font-style:normal;color:var(--muted)}
.lead{font-size:12.5px;line-height:1.6;color:var(--muted)}.lead b{color:var(--fg);font-weight:600}
.card{background:var(--card);border-radius:18px;padding:11px 14px}
.hero{display:grid;grid-template-columns:60mm 1fr;gap:12px;flex:1;min-height:0}
.phone{background:#1d1d1f;border-radius:32px;padding:8px;display:flex;flex-direction:column;min-height:0}
.phone .scr{border-radius:25px;overflow:hidden;flex:1 1 0;min-height:0;background:#fff}
.phone img{width:100%;height:100%;object-fit:cover;object-position:top;display:block}
.phone .cap{font-size:8.5px;color:#a1a1a6;text-align:center;padding:7px 0 2px;font-weight:500}
.side{display:flex;flex-direction:column;gap:9px;min-height:0}
.score{display:flex;align-items:center;gap:16px}.ring{width:72px;height:72px;flex:none;position:relative}
.ring svg{width:100%;height:100%;transform:rotate(-90deg)}.ring b{position:absolute;inset:0;display:grid;place-items:center;font-size:24px;font-weight:700}
.score p{font-size:11px;color:var(--muted);line-height:1.5}.score p b{color:var(--fg)}
.kpis{display:grid;grid-template-columns:1fr 1fr;gap:9px}.lbl{font-size:9.5px;color:var(--muted);font-weight:600}
.kpi .v{font-size:20px;font-weight:700;letter-spacing:-.025em;margin:4px 0 2px;font-variant-numeric:tabular-nums}
.kpi .d{font-size:9.5px;color:var(--muted);line-height:1.45}
.bar{height:5px;border-radius:99px;background:rgba(0,0,0,.08);margin-top:8px;position:relative}.bar i{position:absolute;left:0;top:0;bottom:0;border-radius:99px}
.bar .goal{position:absolute;top:-3px;bottom:-3px;width:2px;background:var(--fg);border-radius:2px}
.chips{display:flex;gap:6px;margin-top:6px}.chip{font-size:10px;font-weight:600;background:#fff;border-radius:99px;padding:3px 10px}
.finds{display:flex;flex-direction:column;gap:7px}
.find{display:grid;grid-template-columns:18px 1fr auto;gap:8px;align-items:start;padding:10px 13px}
.find .n{font-size:10px;font-weight:700;color:var(--accent);padding-top:2px}
.find h3{font-size:12.5px;font-weight:650;margin-bottom:2px;letter-spacing:-.01em}.find p{font-size:10.5px;color:var(--muted);line-height:1.45}
.sev{font-size:8.5px;font-weight:650;border-radius:99px;padding:3px 9px;white-space:nowrap;background:#fff}
.sev.alta{color:var(--red)}.sev.media,.sev.baixa{color:var(--amber)}.sev.ok{color:var(--green)}
.plan{display:grid;grid-template-columns:repeat(3,1fr);gap:9px}.plan .card{display:flex;flex-direction:column;gap:3px}
.plan .k{font-size:9.5px;font-weight:600;color:var(--accent)}.plan h3{font-size:12.5px;font-weight:650}.plan p{font-size:10.5px;color:var(--muted);line-height:1.5}
.cta{background:#1d1d1f;color:#f5f5f7;border-radius:18px;padding:16px 19px;display:flex;justify-content:space-between;align-items:center;gap:16px}
.cta h3{font-size:16px;font-weight:700;letter-spacing:-.02em}.cta p{font-size:11px;color:#a1a1a6;margin-top:3px;line-height:1.5}
.cta .btn{background:var(--accent);color:#fff;border-radius:99px;padding:10px 17px;font-size:12px;font-weight:600;white-space:nowrap}
.foot{display:flex;justify-content:space-between;padding-top:9px;border-top:1px solid var(--line)}`;

const SEV_LABEL = { alta: 'Pesa muito', media: 'Ajustar', baixa: 'Ajustar' };

export function renderHtml(c, { team = 'Onigiri', tagline = '', shot = '', date = new Date() } = {}) {
  const day = date.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const dash = Math.round((Math.max(0, Math.min(100, c.health)) / 100) * 97.4 * 10) / 10;
  const lcpColor = !c.lcp ? '#a1a1a6' : c.lcp < 2.5 ? '#34c759' : c.lcp < 4 ? '#ff9f0a' : '#ff3b30';
  const lcpText = !c.lcp ? 'n/d' : `${fmt(c.lcp)} s`;
  const lcpClass = !c.lcp ? '' : c.lcp < 2.5 ? 'var(--green)' : c.lcp < 4 ? 'var(--amber)' : 'var(--red)';
  const lcpBar = c.lcp ? Math.min(100, Math.round((c.lcp / 4) * 100)) : 0;
  const mbBar = c.mb ? Math.min(100, Math.round((c.mb / 3) * 100)) : 0;
  const leadHtml = esc(c.lead).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');

  const kpi3 = c.ecommerce
    ? `<div class="lbl">Avaliações na vitrine</div><div class="v" style="color:${c.reviews ? 'var(--green)' : 'var(--red)'}">${c.reviews ? 'Sim' : 'Nenhuma'}</div><div class="d">${c.reviews ? 'Boa prova para quem não conhece a marca.' : 'O cliente não vê o que outros acharam.'}</div>`
    : `<div class="lbl">WhatsApp no site</div><div class="v" style="color:${c.whatsapp ? 'var(--green)' : 'var(--red)'}">${c.whatsapp ? 'Sim' : 'Não'}</div><div class="d">${c.whatsapp ? 'O cliente chama em um toque.' : 'Quem tem dúvida não acha como chamar.'}</div>`;
  const kpi4 = c.ads.length
    ? `<div class="lbl">Anúncios ativos</div><div class="v">${c.ads.length} ${c.ads.length === 1 ? 'canal' : 'canais'}</div><div class="chips">${c.ads.map((a) => `<span class="chip">${esc(a)}</span>`).join('')}</div>`
    : `<div class="lbl">Anúncios</div><div class="v">Nenhum</div><div class="d">Não achamos pixel de anúncio no site.</div>`;

  const finds = [
    ...c.issues.map((x, i) => `<div class="card find"><span class="n">0${i + 1}</span><div><h3>${esc(x.title)}</h3><p>${esc(x.text)}</p></div><span class="sev ${x.sev}">${SEV_LABEL[x.sev] || 'Ajustar'}</span></div>`),
    c.strengths ? `<div class="card find"><span class="n">0${c.issues.length + 1}</span><div><h3>O que já está bem feito</h3><p>${esc(c.strengths)}</p></div><span class="sev ok">Ponto forte</span></div>` : '',
  ].join('');

  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${esc(c.brand)} · Diagnóstico do site · ${esc(team)}.</title>
<link href="https://fonts.googleapis.com/css2?family=Mona+Sans:ital,wdth,wght@0,75..125,200..900;1,75..125,200..900&display=swap" rel="stylesheet">
<style>${CSS}</style></head><body><section class="page">
<div class="top"><span class="logo">${esc(team)}<i>.</i></span><span class="small">Diagnóstico gratuito · ${day}</span></div>
<div><div class="eyebrow">${esc(c.domain)}${c.platform ? ` · ${esc(c.platform)}` : ''}</div><h1>${esc(c.headline[0])} <em>${esc(c.headline[1])}</em></h1></div>
<p class="lead">${leadHtml}</p>
<div class="hero">
  <div class="phone"><div class="scr">${shot ? `<img src="${shot}" alt="">` : ''}</div><div class="cap">Como o cliente vê no celular</div></div>
  <div class="side">
    <div class="card score"><div class="ring"><svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15.5" fill="none" stroke="rgba(0,0,0,.08)" stroke-width="3"/><circle cx="18" cy="18" r="15.5" fill="none" stroke="#0071e3" stroke-width="3" stroke-linecap="round" stroke-dasharray="${dash} 97.4"/></svg><b>${c.health}</b></div>
      <p><b>Nota do site: ${c.health} de 100.</b><br>${esc(c.scoreText)}</p></div>
    <div class="kpis">
      ${c.crash
        ? `<div class="card kpi"><div class="lbl">Abre no celular em 4G</div><div class="v" style="color:var(--red)">Travou</div><div class="d">A página não terminou de carregar num celular comum.</div><div class="bar"><i style="width:100%;background:#ff3b30"></i><span class="goal" style="left:62%"></span></div></div>`
        : `<div class="card kpi"><div class="lbl">Abre no celular em</div><div class="v" style="color:${lcpClass || 'var(--fg)'}">${lcpText}</div><div class="d">O ideal é abaixo de 2,5 s.</div><div class="bar"><i style="width:${lcpBar}%;background:${lcpColor}"></i><span class="goal" style="left:62%"></span></div></div>`}
      <div class="card kpi"><div class="lbl">Peso da página</div><div class="v">${c.mb ? `${fmt(c.mb, 2)} MB` : 'n/d'}</div><div class="d">${c.requests ? `${c.requests} arquivos na primeira tela.` : ''}</div><div class="bar"><i style="width:${mbBar}%;background:${c.mb && c.mb > 2 ? '#ff9f0a' : '#34c759'}"></i></div></div>
      <div class="card kpi">${kpi3}</div>
      <div class="card kpi">${kpi4}</div>
    </div>
    <div class="finds">${finds}</div>
  </div>
</div>
<div class="eyebrow">O que a gente faria</div>
<div class="plan">${c.plan.map((p) => `<div class="card"><span class="k">${p.week}</span><h3>${esc(p.title)}</h3><p>${esc(p.text)}</p></div>`).join('')}</div>
<div class="cta"><div><h3>Quer ver isso aplicado no seu site?</h3><p>Uma conversa de 15 minutos, sem compromisso. A gente mostra na tela o que mudaria primeiro.</p></div><span class="btn">Responder no WhatsApp</span></div>
<div class="foot"><span class="small">${esc(team)}.${tagline ? ` · ${esc(tagline)}` : ''}</span><span class="small">Análise feita num celular comum</span></div>
</section></body></html>`;
}

/* ---------------- Print e PDF ---------------- */

/** Print alto do celular, sem simular 4G (só para o PDF), com pop-ups fechados. */
export async function phoneShot(browser, url) {
  const { devices } = await import('playwright');
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'pt-BR', ignoreHTTPSErrors: true });
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 45000 });
    await page.waitForTimeout(2000);
    await dismissOverlays(page);
    await page.evaluate(async () => {
      for (let y = 0; y < 2600; y += 400) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 250));
      }
      window.scrollTo(0, 0);
    });
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(800);
    await dismissOverlays(page); // pop-ups que abrem depois de alguns segundos (roleta, newsletter)
    // o que sobrar cobrindo a tela (pop-up sem botão de fechar acessível) some só no print
    await page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      for (const el of document.querySelectorAll('body *')) {
        const cs = getComputedStyle(el);
        if (cs.position !== 'fixed' || cs.display === 'none' || cs.visibility === 'hidden') continue;
        const r = el.getBoundingClientRect();
        const area = (Math.min(r.right, vw) - Math.max(r.left, 0)) * (Math.min(r.bottom, vh) - Math.max(r.top, 0));
        if (area > vw * vh * 0.3) el.style.setProperty('display', 'none', 'important');
      }
      for (const el of [document.documentElement, document.body]) {
        el.style.setProperty('overflow', 'visible', 'important');
      }
    });
    await page.waitForTimeout(400);
    const buf = await page.screenshot({ type: 'jpeg', quality: 74, fullPage: true, clip: { x: 0, y: 0, width: 390, height: 1150 } });
    return `data:image/jpeg;base64,${buf.toString('base64')}`;
  } catch {
    return '';
  } finally {
    await context.close().catch(() => {});
  }
}

async function teamBrand() {
  const row = await db.get('SELECT name FROM workspaces WHERE id = ?', ws()).catch(() => null);
  const name = (row?.name || 'Onigiri').trim();
  return { team: name, tagline: '' };
}

/**
 * Gera o PDF do lead e guarda no banco (enrichment_findings, kind 'proposal_pdf').
 * Usa o diagnóstico existente (ou roda um novo se não houver / tiver mais de 7 dias).
 */
export async function buildProposal(leadId) {
  const lead = await db.get('SELECT id, name, website, domain, platform FROM leads WHERE id = ? AND workspace_id = ?', leadId, ws());
  if (!lead) throw new Error('Lead não encontrado.');
  if (!lead.website) throw new Error('Esse lead não tem site para analisar.');
  let audit = await getAudit(lead.id);
  if (!audit || Date.now() - new Date(audit.at).getTime() > 7 * DAY) {
    await auditLeadNow(lead.id);
    audit = await getAudit(lead.id);
  }
  if (!audit) throw new Error('Não consegui diagnosticar o site.');
  if (audit.down) throw new Error('O site está fora do ar. Melhor avisar por mensagem do que mandar PDF.');

  const copy = buildCopy(lead, audit);
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  let pdf;
  try {
    const shot = await phoneShot(browser, audit.finalUrl || lead.website);
    const page = await browser.newPage();
    await page.setContent(renderHtml(copy, { ...(await teamBrand()), shot }), { waitUntil: 'networkidle', timeout: 30000 });
    await page.evaluate(() => document.fonts.ready);
    pdf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true });
  } finally {
    await browser.close().catch(() => {});
  }

  const at = nowIso();
  const file = `Diagnostico ${copy.brand}.pdf`.replace(/[\\/:*?"<>|]/g, '');
  await db.run("DELETE FROM enrichment_findings WHERE lead_id = ? AND kind = 'proposal_pdf'", lead.id);
  await db.run(
    `INSERT INTO enrichment_findings (lead_id, kind, label, value_json, evidence, confidence, created_at)
     VALUES (?, 'proposal_pdf', ?, ?, ?, 1, ?)`,
    lead.id,
    file,
    JSON.stringify({ file, at, size: pdf.length, pdf: Buffer.from(pdf).toString('base64'), headline: copy.headline.join(' ') }),
    audit.finalUrl || lead.website,
    at
  );
  return { file, at, size: pdf.length };
}

/** PDF guardado (ou null). */
export async function getProposal(leadId, { withPdf = false } = {}) {
  const row = await db.get(
    "SELECT value_json FROM enrichment_findings WHERE lead_id = ? AND kind = 'proposal_pdf' ORDER BY id DESC LIMIT 1",
    leadId
  );
  if (!row) return null;
  try {
    const v = JSON.parse(row.value_json);
    if (!withPdf) delete v.pdf;
    return v;
  } catch {
    return null;
  }
}
