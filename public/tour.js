// "Como usar": tour guiado com o onigiri de guia. Abre sozinho no primeiro acesso de cada pessoa
// e fica no menu da conta para rever. Precisa de window.onigiri (exposto pelo app.js).
(() => {
  const STEPS = [
    {
      title: 'Oi! Eu sou o Onigiri 🍙',
      text: 'Vou te mostrar em 1 minuto como achar clientes, conversar com eles e fechar negócio por aqui. Pode usar as setas do teclado.',
    },
    {
      target: '.pill',
      title: 'Tudo começa aqui em cima',
      text: 'Essa pílula é o seu menu: Conversas, Leads, Coleta e Automação. O número vermelho mostra quem respondeu e está esperando você.',
    },
    {
      view: 'pipeline',
      target: '.seg',
      title: 'Seus leads em três jeitos',
      text: 'Quadro para arrastar os cards entre as etapas, Lista para ver tudo e filtrar, e Follow-ups para quem você combinou de chamar de volta.',
    },
    {
      view: 'pipeline',
      target: '#board',
      fallback: '#pipeline-view',
      title: 'Cada card é um negócio',
      text: 'Arraste de Novo até Ganho conforme a conversa avança. Clique no card para abrir a ficha com telefone, site, anotações e o diagnóstico do site.',
    },
    {
      view: 'pipeline',
      target: '#cmd-open',
      title: 'Atalho para tudo: ⌘K',
      text: 'Busque qualquer lead pelo nome, telefone ou tag, ou faça ações rápidas. No teclado: ⌘K para abrir e N para criar um lead novo.',
    },
    {
      view: 'collect',
      target: '#collect-view .panel',
      title: 'Coleta: o Onigiri acha clientes',
      text: 'Diga o nicho e a cidade (ex: dentista, Taubaté). O Mac do robô busca no Google, traz telefone e site, e ainda mede a saúde de cada site para você ter assunto na conversa.',
    },
    {
      view: 'conversations',
      target: '#chat-app',
      title: 'Conversas: o WhatsApp de vendas',
      text: 'As respostas dos leads chegam sozinhas. A IA sugere a próxima mensagem, você usa, edita ou escreve do zero. Ao lado fica o resumo do lead.',
    },
    {
      view: 'automation',
      target: '#wa-connect',
      fallback: '#automation-view .panel',
      title: 'Conecte o WhatsApp oficial',
      text: 'Escaneie o QR com o celular do número da empresa (Aparelhos conectados). Tudo isso roda no Mac do robô, que precisa estar ligado: o selo verde mostra quando ele está online.',
    },
    {
      view: 'automation',
      target: '#auto-toggle',
      fallback: '#automation-view .panel',
      title: 'Primeiro contato no automático',
      text: 'O Mac do robô manda a primeira mensagem para os leads novos, com limite por dia e só em horário comercial. Comece no modo teste e com poucas mensagens.',
    },
    {
      target: '#menu-open',
      title: 'Seu cantinho',
      text: 'Aqui ficam a Base da IA (o que a IA sabe sobre você), Configurações, exportar a planilha, o tema e este tour, em "Como usar".',
    },
    {
      view: 'pipeline',
      title: 'Prontinho!',
      text: 'Comece pela Coleta para encher o quadro de leads. Se esquecer de algo, é só abrir o menu e clicar em "Como usar". Bom trabalho! 🍙',
      final: true,
    },
  ];

  const app = () => window.onigiri || {};
  const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let index = 0;
  let els = null;
  let startView = null;

  function build() {
    const wrap = document.createElement('div');
    wrap.className = 'tour';
    wrap.innerHTML = `
      <div class="tour-shade"></div>
      <div class="tour-spot"></div>
      <div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-title">
        <div class="tour-head">
          <span class="pet" data-pet><img src="/mascot.png?v=onigiri2" alt="" /></span>
          <span class="tour-count"></span>
          <button class="tour-x" type="button" aria-label="Fechar tour">×</button>
        </div>
        <h3 id="tour-title"></h3>
        <p></p>
        <div class="tour-foot">
          <div class="tour-dots"></div>
          <button class="tour-back" type="button">Voltar</button>
          <button class="tour-next" type="button">Próximo</button>
        </div>
      </div>`;
    document.body.appendChild(wrap);
    window.onigiriPet?.refresh();
    wrap.querySelector('.tour-x').addEventListener('click', () => end(true));
    wrap.querySelector('.tour-back').addEventListener('click', () => go(index - 1));
    wrap.querySelector('.tour-next').addEventListener('click', () => (STEPS[index].final ? end(true) : go(index + 1)));
    wrap.querySelector('.tour-shade').addEventListener('click', () => go(index + 1));
    wrap.querySelector('.tour-dots').innerHTML = STEPS.map((_, i) => `<i data-i="${i}"></i>`).join('');
    wrap.querySelector('.tour-dots').addEventListener('click', (e) => e.target.dataset.i && go(Number(e.target.dataset.i)));
    return {
      wrap,
      spot: wrap.querySelector('.tour-spot'),
      card: wrap.querySelector('.tour-card'),
      title: wrap.querySelector('h3'),
      text: wrap.querySelector('p'),
      count: wrap.querySelector('.tour-count'),
      back: wrap.querySelector('.tour-back'),
      next: wrap.querySelector('.tour-next'),
      dots: [...wrap.querySelectorAll('.tour-dots i')],
    };
  }

  const visible = (el) => el && el.offsetWidth > 0 && el.offsetHeight > 0;

  function place() {
    if (!els) return;
    const step = STEPS[index];
    let target = step.target && document.querySelector(step.target);
    if (!visible(target) && step.fallback) target = document.querySelector(step.fallback);
    const pad = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const card = els.card;
    const cw = Math.min(360, vw - 32);
    card.style.width = `${cw}px`;

    if (!visible(target)) {
      // sem alvo: cartão no centro, holofote encolhe no meio
      els.wrap.classList.add('center');
      Object.assign(els.spot.style, { left: `${vw / 2}px`, top: `${vh / 2}px`, width: '0px', height: '0px' });
      card.style.left = `${(vw - cw) / 2}px`;
      card.style.top = `${Math.max(24, vh / 2 - card.offsetHeight / 2)}px`;
      return;
    }
    els.wrap.classList.remove('center');
    target.scrollIntoView({ block: 'nearest', behavior: still() ? 'auto' : 'smooth' });
    const r = target.getBoundingClientRect();
    const box = {
      left: Math.max(6, r.left - pad),
      top: Math.max(6, r.top - pad),
      right: Math.min(vw - 6, r.right + pad),
      bottom: Math.min(vh - 6, r.bottom + pad),
    };
    const radius = parseFloat(getComputedStyle(target).borderRadius) || 14;
    Object.assign(els.spot.style, {
      left: `${box.left}px`,
      top: `${box.top}px`,
      width: `${box.right - box.left}px`,
      height: `${box.bottom - box.top}px`,
      borderRadius: `${Math.min(radius + pad, 28)}px`,
    });

    // cartão: abaixo, acima, ao lado ou por cima (alvos enormes)
    const ch = card.offsetHeight;
    const gap = 14;
    let left = Math.min(Math.max(16, (box.left + box.right) / 2 - cw / 2), vw - cw - 16);
    let top;
    if (box.bottom + gap + ch < vh - 12) top = box.bottom + gap;
    else if (box.top - gap - ch > 12) top = box.top - gap - ch;
    else if (box.right + gap + cw < vw - 12) {
      left = box.right + gap;
      top = Math.min(Math.max(16, box.top), vh - ch - 16);
    } else if (box.left - gap - cw > 12) {
      left = box.left - gap - cw;
      top = Math.min(Math.max(16, box.top), vh - ch - 16);
    } else top = vh - ch - 24; // alvo ocupa a tela: cartão flutua embaixo
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
  }

  async function go(i) {
    if (!els) return;
    if (i < 0) return;
    if (i >= STEPS.length) return end(true);
    index = i;
    const step = STEPS[i];
    app().closeMenu?.();
    app().closeCommand?.();
    if (step.view && app().view !== step.view) {
      app().setView?.(step.view);
      await new Promise((r) => setTimeout(r, still() ? 50 : 480));
    }
    els.card.classList.remove('swap');
    void els.card.offsetWidth;
    els.card.classList.add('swap');
    els.title.textContent = step.title;
    els.text.textContent = step.text;
    els.count.textContent = `${i + 1} de ${STEPS.length}`;
    els.back.style.visibility = i === 0 ? 'hidden' : 'visible';
    els.next.textContent = step.final ? 'Começar' : i === 0 ? 'Bora!' : 'Próximo';
    els.dots.forEach((d, k) => d.classList.toggle('on', k === i));
    requestAnimationFrame(place);
    if (step.final) window.onigiriPet?.happy();
  }

  function onKey(e) {
    if (!els) return;
    if (e.key === 'Escape') end(true);
    else if (e.key === 'ArrowRight' || e.key === 'Enter') {
      e.preventDefault();
      STEPS[index].final ? end(true) : go(index + 1);
    } else if (e.key === 'ArrowLeft') go(index - 1);
  }

  function start() {
    if (els) return;
    startView = app().view;
    els = build();
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    requestAnimationFrame(() => els.wrap.classList.add('on'));
    go(0);
  }

  function end(markDone) {
    if (!els) return;
    const { wrap } = els;
    els = null;
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', place);
    wrap.classList.remove('on');
    setTimeout(() => wrap.remove(), still() ? 0 : 300);
    if (startView && startView !== app().view && STEPS[index]?.final !== true) app().setView?.(startView);
    if (markDone) {
      fetch('/api/me/tour', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"done":true}' }).catch(() => {});
    }
  }

  window.onigiriTour = { start, end };
  // o app.js pediu o tour antes deste arquivo carregar
  if (window.__onigiriTourPending) {
    window.__onigiriTourPending = false;
    setTimeout(start, 200);
  }
})();
