// Equipe (workspace) da requisição/tarefa atual.
// O painel abre o contexto no login (requireUser); o robô abre por tarefa, por número de WhatsApp
// e por ciclo da automação. Sem contexto = erro (nunca "vaza" para a equipe errada).
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage();

export const GLOBAL_WS = 0;

/** Id da equipe atual. Lança erro se não houver contexto. */
export function ws() {
  const id = store.getStore();
  if (!id) throw new Error('Sem equipe no contexto (bug: consulta fora de withWs).');
  return id;
}

/** Equipe atual ou null (para código que funciona com ou sem equipe). */
export const wsOrNull = () => store.getStore() || null;

/** Roda fn dentro da equipe `id`. */
export function withWs(id, fn) {
  const n = Number(id);
  if (!n) throw new Error('Equipe inválida.');
  return store.run(n, fn);
}

/** Middleware/next dentro da equipe (Express). */
export const enterWs = (id, next) => store.run(Number(id), next);
