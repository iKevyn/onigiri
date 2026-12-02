// Ramos prontos da coleta "Empresas novas": prefixos de CNAE (atividade na Receita).
// Arquivo sem dependências: o painel (Vercel) e o robô (Mac) usam.
export const RAMOS = {
  moda: { label: 'Moda, calçados e acessórios', cnaes: ['4781', '4782', '4783', '1412', '1413', '1414', '1531', '1539'] },
  beleza: { label: 'Beleza, estética e cosméticos', cnaes: ['9602', '4772', '9609205'] },
  comida: { label: 'Restaurantes, lanchonetes e delivery', cnaes: ['5611', '5612', '5620', '1091', '1092', '1093', '4721'] },
  saude: { label: 'Saúde (clínicas, consultórios, odonto)', cnaes: ['8630', '8640', '8650', '8660', '8690'] },
  fitness: { label: 'Academias e esportes', cnaes: ['9313', '9311', '8591', '4763'] },
  pet: { label: 'Pet shop e veterinária', cnaes: ['4789004', '9609208', '7500'] },
  casa: { label: 'Casa, móveis e decoração', cnaes: ['4754', '4755', '4759', '3101', '3102', '3103', '3104'] },
  servicos: { label: 'Escritórios (advocacia, contabilidade, arquitetura)', cnaes: ['6911', '6920', '7111', '7119', '7020', '7319', '7311'] },
  imoveis: { label: 'Imobiliárias e corretores', cnaes: ['6821', '6822', '6810'] },
  educacao: { label: 'Cursos e escolas', cnaes: ['8599', '8593', '8592', '8511', '8512', '8513', '8520'] },
  obras: { label: 'Construção, reformas e acabamento', cnaes: ['4330', '4321', '4322', '4329', '4120', '4744'] },
  auto: { label: 'Automotivo (oficinas, peças, lava-rápido)', cnaes: ['4520', '4530', '4511', '4512', '4541'] },
  varejo: { label: 'Comércio varejista em geral', cnaes: ['47'] },
};

