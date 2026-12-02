// Perfis de equipe: o que a equipe vende muda o que o Onigiri procura, como pontua e como aborda.
// Módulo sem dependências: painel (browser), servidor (Vercel) e robô (Mac) usam.
//   dev      = sites e presença online (comportamento original)
//   trafego  = gestão de tráfego pago
//   criativo = edição de vídeo e design gráfico
// Cada perfil tem 3 tipos de oportunidade, guardados nas "vagas" none / weak / site
// (mesma ordem de prioridade: none primeiro). As mensagens de abertura são por vaga.
// Regra da casa: nada de travessão nos textos que vão para o cliente.

export const PROFILE_KEYS = ['dev', 'trafego', 'criativo'];

export function profileKey(value) {
  return PROFILE_KEYS.includes(value) ? value : 'dev';
}

export const PROFILES = {
  dev: {
    label: 'Sites e presença online',
    short: 'Sites',
    about: 'Acha negócios sem site, com site fraco ou com problema no site.',
    role: 'desenvolvedor web',
    pitchLine: 'trabalho com sites e presença online pra negócios locais',
    goal: 'entender como o negócio consegue clientes hoje e se há interesse em melhorar isso',
    slots: {
      none: { label: 'Sem site', hint: 'Não tem site próprio' },
      weak: { label: 'Presença fraca', hint: 'Só Instagram, delivery ou site grátis' },
      site: { label: 'Tem site', hint: 'Já tem site próprio' },
    },
    examples: [
      ['quem é?', 'Sou o {me}, trabalho com sites e presença online pra negócios locais. Hoje a maioria dos clientes chega como até vocês?'],
      ['é mais boca a boca', 'Boca a boca é ótimo sinal, quer dizer que o pessoal gosta. Vocês recebem encomenda ou pedido pelo WhatsApp também?'],
      ['a gente usa o instagram', 'Legal! E quando alguém procura vocês no Google, vocês sentem que chega cliente por lá também?'],
    ],
    kbHints: {
      services: 'O que você faz, em palavras simples. Ex: site que aparece no Google, cardápio online, pedido pelo WhatsApp.',
    },
    recipes: [],
  },

  trafego: {
    label: 'Gestão de tráfego',
    short: 'Tráfego',
    about: 'Acha negócios bem avaliados que não anunciam, ou que anunciam e perdem dinheiro no caminho.',
    role: 'gestor de tráfego pago (anúncios no Instagram, Facebook e Google)',
    pitchLine: 'cuido de anúncios no Instagram e no Google pra negócios como o de vocês',
    goal: 'entender como o negócio consegue clientes hoje, se já anuncia e se há interesse em trazer mais clientes com anúncios',
    slots: {
      none: { label: 'Não anuncia', hint: 'Tem clientes, mas não roda anúncio' },
      weak: { label: 'Anuncia mal', hint: 'Anuncia, mas perde contato no caminho' },
      site: { label: 'Já anuncia', hint: 'Anuncia e o caminho parece ok' },
    },
    examples: [
      ['quem é?', 'Sou o {me}, cuido de anúncios no Instagram e no Google pra negócios da região. Hoje vocês fazem algum anúncio?'],
      ['é mais boca a boca', 'Boca a boca é ótimo sinal, o pessoal gosta de vocês. Já pensaram em anunciar pra quem mora perto e ainda não conhece?'],
      ['a gente já impulsiona no insta', 'Boa! E vocês conseguem saber quantos clientes chegam por causa do impulsionamento?'],
    ],
    kbHints: {
      services: 'O que você faz, em palavras simples. Ex: anúncio no Instagram e no Google pra trazer cliente pelo WhatsApp, acompanhamento semanal.',
      cases: 'Resultados reais que você pode citar. Ex: clínica que passou a receber 40 contatos por mês com R$ 600 de anúncio.',
    },
    // source: local (Maps/Places na cidade) · shop (lojas virtuais) · cnpj (empresas novas)
    recipes: [
      { label: 'Clínicas de estética', source: 'local', query: 'clínica de estética' },
      { label: 'Dentistas', source: 'local', query: 'dentista' },
      { label: 'Imobiliárias', source: 'local', query: 'imobiliária' },
      { label: 'Academias', source: 'local', query: 'academia' },
      { label: 'Energia solar', source: 'local', query: 'energia solar' },
      { label: 'Advocacia', source: 'local', query: 'advogado' },
      { label: 'Lojas que NÃO anunciam', source: 'shop', query: 'loja', noAds: true },
      { label: 'Lojas que anunciam', source: 'shop', query: 'loja', onlyAds: true },
      { label: 'Clínicas novas', source: 'cnpj', query: '', ramo: 'saude' },
    ],
  },

  criativo: {
    label: 'Vídeo e design',
    short: 'Vídeo e design',
    about: 'Acha quem anuncia (e precisa de criativo novo toda semana), quem tem Instagram fraco e marcas novas.',
    role: 'editor de vídeo e designer gráfico (vídeos, reels, criativos de anúncio e identidade visual)',
    pitchLine: 'faço vídeos, reels, criativos de anúncio e identidade visual pra negócios como o de vocês',
    goal: 'entender quem cuida do conteúdo e das artes do negócio hoje e se há interesse em melhorar isso',
    slots: {
      none: { label: 'Anuncia', hint: 'Roda anúncio: precisa de criativo novo sempre' },
      weak: { label: 'Presença fraca', hint: 'Instagram pequeno, sem Instagram ou marca nova' },
      site: { label: 'Tem presença', hint: 'Já tem Instagram e site' },
    },
    examples: [
      ['quem é?', 'Sou o {me}, faço vídeos, reels e artes pra negócios da região. Hoje quem cuida do Instagram de vocês?'],
      ['a gente mesmo posta', 'Massa, vocês conhecem o negócio melhor que ninguém. Sobra tempo pra gravar e editar com frequência?'],
      ['a gente tem uma agência', 'Show! E os vídeos e artes dos anúncios, a agência também faz ou fica com vocês?'],
    ],
    kbHints: {
      services: 'O que você faz, em palavras simples. Ex: edição de reels, criativo pra anúncio, logo e identidade visual, pacote mensal de posts.',
      cases: 'Trabalhos que você pode citar. Ex: reels de uma hamburgueria que passaram de 50 mil visualizações.',
    },
    recipes: [
      { label: 'Lojas que anunciam', source: 'shop', query: 'loja', onlyAds: true },
      { label: 'Hamburguerias', source: 'local', query: 'hamburgueria' },
      { label: 'Restaurantes', source: 'local', query: 'restaurante' },
      { label: 'Estética', source: 'local', query: 'clínica de estética' },
      { label: 'Moda', source: 'local', query: 'loja de roupas' },
      { label: 'Academias', source: 'local', query: 'academia' },
      { label: 'Imobiliárias', source: 'local', query: 'imobiliária' },
      { label: 'Marcas novas', source: 'cnpj', query: '', ramo: 'moda' },
      { label: 'Restaurantes novos', source: 'cnpj', query: '', ramo: 'comida' },
    ],
  },
};

export function profile(key) {
  return PROFILES[profileKey(key)];
}

export const PROFILE_TEMPLATES = {
  dev: {
    none:
      '{{saudacao}}, tudo bem? Aqui é o {{meu_nome}}. {Achei|Encontrei} {{empresa}} pesquisando no Google Maps{{elogio}}. ' +
      '{Você é o responsável aí|É você quem cuida do negócio}? Queria te fazer uma pergunta rápida sobre como os clientes chegam até vocês hoje.',
    weak:
      '{{saudacao}}, tudo bem? Aqui é o {{meu_nome}}. {Achei|Encontrei} {{empresa}} no Google e acabei indo parar no {{canal}} de vocês{{elogio}}. ' +
      'Quem cuida da divulgação {aí|de vocês}? {Queria|Gostaria de} trocar uma ideia rápida.',
    site:
      '{{saudacao}}, tudo bem? Aqui é o {{meu_nome}}. {Achei|Encontrei|Conheci} {{empresa}} {{origem}}{{elogio}}. ' +
      '{Quem é a melhor pessoa pra|Com quem eu consigo} {falar|conversar} sobre a parte digital {de vocês|da loja}? {É coisa rápida|Coisa rápida|Prometo ser breve}.',
  },
  trafego: {
    none:
      '{{saudacao}}, tudo bem? Aqui é o {{meu_nome}}. {Achei|Encontrei} {{empresa}} no Google{{elogio}}. ' +
      'Dá pra ver que o pessoal gosta de vocês, mas não achei nenhum anúncio de vocês rodando. ' +
      '{Você é o responsável aí|É você quem cuida do negócio}? Queria te mostrar uma ideia rápida pra trazer mais cliente da região.',
    weak:
      '{{saudacao}}, tudo bem? Aqui é o {{meu_nome}}. {Achei|Encontrei} {{empresa}} no Google{{elogio}}. ' +
      'Vi que vocês já anunciam e notei uma coisa no caminho do cliente até vocês que pode estar deixando cada contato mais caro. ' +
      'Quem cuida dos anúncios {aí|de vocês}? É coisa rápida.',
    site:
      '{{saudacao}}, tudo bem? Aqui é o {{meu_nome}}. {Achei|Encontrei} {{empresa}} no Google{{elogio}}. ' +
      'Vi que vocês já anunciam. Quem cuida dessa parte hoje? {Queria|Gostaria de} trocar uma ideia rápida sobre como baixar o custo por cliente.',
  },
  criativo: {
    none:
      '{{saudacao}}, tudo bem? Aqui é o {{meu_nome}}. {Achei|Encontrei} {{empresa}}{{elogio}} e vi que vocês estão anunciando. ' +
      'Quem anuncia precisa de vídeo e arte nova toda semana pra não cansar o público. ' +
      'Quem cuida dos criativos {aí|de vocês} hoje?',
    weak:
      '{{saudacao}}, tudo bem? Aqui é o {{meu_nome}}. {Achei|Encontrei} {{empresa}} no Google{{elogio}} e fui dar uma olhada no {{canal}} de vocês. ' +
      'O trabalho de vocês merece aparecer mais bonito por lá. Quem cuida do conteúdo {aí|de vocês}?',
    site:
      '{{saudacao}}, tudo bem? Aqui é o {{meu_nome}}. {Achei|Encontrei} {{empresa}} no Google{{elogio}}. ' +
      'Eu faço vídeos, reels e artes pra negócios como o de vocês. Quem é a melhor pessoa pra falar sobre o Instagram de vocês?',
  },
};

// Chaves das mensagens de abertura nas configurações (dev mantém as antigas).
export function templateKeys(perfil) {
  const p = profileKey(perfil);
  if (p === 'dev') return { none: 'auto_template_none', weak: 'auto_template_weak', site: 'auto_template' };
  return { none: `auto_template_${p}_none`, weak: `auto_template_${p}_weak`, site: `auto_template_${p}_site` };
}

// Leads de exemplo para a prévia das mensagens (um por vaga).
export const SAMPLE_LEADS = {
  dev: {
    none: { name: 'Padaria Exemplo', category: 'Padaria', rating: 4.7, reviews: 120 },
    weak: { name: 'Studio Exemplo', category: 'Salão de beleza', website: 'instagram.com/exemplo', rating: 4.5 },
    site: { name: 'Clínica Exemplo', category: 'Clínica', website: 'clinicaexemplo.com.br' },
  },
  trafego: {
    none: { name: 'Clínica Exemplo', category: 'Clínica de estética', website: 'clinicaexemplo.com.br', rating: 4.8, reviews: 210, tags: [] },
    weak: { name: 'Odonto Exemplo', category: 'Dentista', website: 'odontoexemplo.com.br', rating: 4.6, reviews: 90, tags: ['anuncia'], audit_issues: 3 },
    site: { name: 'Imobiliária Exemplo', category: 'Imobiliária', website: 'imobexemplo.com.br', tags: ['anuncia'] },
  },
  criativo: {
    none: { name: 'Loja Exemplo', category: 'Loja de roupas', website: 'lojaexemplo.com.br', tags: ['anuncia'] },
    weak: { name: 'Burger Exemplo', category: 'Hamburgueria', website: 'instagram.com/burgerexemplo', rating: 4.7, reviews: 300, ig_followers: 850 },
    site: { name: 'Studio Exemplo', category: 'Estúdio de pilates', website: 'studioexemplo.com.br', ig_followers: 12000 },
  },
};
