// Aquecimento do lead (quente / morno / frio) pelo interesse que ele mostrou na conversa.
import { detectHandoff } from './ai.js';
import { isAutoReply } from './utils.js';

/**
 * status: status do lead · inbound: textos que o lead mandou (do mais antigo pro mais novo)
 * interest: leitura da IA na última sugestão (baixo|medio|alto)
 */
export function leadHeat({ status, inbound = [], interest = '' }) {
  const real = inbound.filter((t) => t && !isAutoReply(t));
  const last = real.length ? detectHandoff(real[real.length - 1]) : '';
  if (status === 'perdido' || last === 'Pediu para parar' || last === 'Lead irritado') return 'frio';
  if (status === 'ganho' || status === 'negociacao') return 'quente';
  if (interest === 'alto') return 'quente';
  if (real.some((t) => ['Aceitou conversar', 'Pediu preço ou orçamento'].includes(detectHandoff(t)))) return 'quente';
  if (!real.length) return 'frio';
  if (interest === 'baixo') return 'frio';
  return 'morno';
}
