// Acesso ao Postgres (Supabase) com a mesma "cara" do node:sqlite, só que assíncrono:
//   await db.get(sql, ...params)  → primeira linha ou undefined
//   await db.all(sql, ...params)  → todas as linhas
//   await db.run(sql, ...params)  → { changes, lastInsertRowid }
//   await db.tx(async (t) => { await t.run(...) })  → transação
// Os placeholders continuam "?" (convertidos para $1, $2...). Datas seguem como TEXT ISO.
import postgres from 'postgres';

import { AsyncLocalStorage } from 'node:async_hooks';

// Vercel ou Cloudflare Workers: painel sem processo fixo.
export const CLOUD = Boolean(process.env.VERCEL || process.env.ONIGIRI_CLOUD);
// No Cloudflare Workers uma conexão não pode passar de um pedido para outro: cada pedido abre a sua.
export const PER_REQUEST = process.env.ONIGIRI_CLOUD === 'cloudflare';

const MAX = CLOUD ? 3 : 6;

function makeSql() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL não configurada (veja .env.example).');
  const conn = postgres(url, {
    prepare: false, // obrigatório no pooler de transação do Supabase (porta 6543)
    max: MAX,
    idle_timeout: 20,
    connect_timeout: 15,
    onnotice: () => {},
    types: {
      // COUNT(*) e afins vêm como int8: devolve número, igual ao SQLite.
      bigint: { to: 20, from: [20, 1700], serialize: (x) => String(x), parse: (x) => Number(x) },
    },
  });
  // semáforo por conexão (ver limited)
  conn.__active = 0;
  conn.__waiting = [];
  return conn;
}

const perRequest = new AsyncLocalStorage();
let shared = null;
const current = () => perRequest.getStore() || (shared ??= makeSql());

/** Middleware do Express (Workers): conexão própria do pedido, fechada quando a resposta sai. */
export function requestDb(req, res, next) {
  const conn = makeSql();
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    conn.end({ timeout: 1 }).catch(() => {});
  };
  res.on('finish', close);
  res.on('close', close);
  perRequest.run(conn, next);
}

function toPg(text) {
  let n = 0;
  let out = '';
  let quote = false;
  for (const ch of text) {
    if (ch === "'") quote = !quote;
    out += ch === '?' && !quote ? `$${++n}` : ch;
  }
  return out;
}

const clean = (params) => params.flat().map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));

// O pooler de transação do Supabase trava quando o driver empilha (pipeline) consultas numa
// mesma conexão — o que o postgres.js faz quando há mais consultas simultâneas que conexões.
// Este semáforo segura o excesso aqui, então nunca há empilhamento.
async function limited(conn, fn) {
  if (conn.__active >= MAX) await new Promise((resolve) => conn.__waiting.push(resolve));
  conn.__active += 1;
  try {
    return await fn();
  } finally {
    conn.__active -= 1;
    conn.__waiting.shift()?.();
  }
}

// getConn: função que devolve a conexão (a do pedido no Workers, a compartilhada no resto).
function wrap(getConn, { limit = false } = {}) {
  const exec = (q, params) => {
    const conn = getConn();
    return limit ? limited(conn, () => conn.unsafe(q, params)) : conn.unsafe(q, params);
  };
  const all = async (text, ...params) => [...(await exec(toPg(text), clean(params)))];
  return {
    all,
    get: async (text, ...params) => (await all(text, ...params))[0],
    run: async (text, ...params) => {
      let q = toPg(text);
      // settings e schema_migrations não têm coluna id.
      const isInsert =
        /^\s*INSERT\s/i.test(q) && !/\bRETURNING\b/i.test(q) && !/INTO\s+(settings|schema_migrations|workspace_members)\b/i.test(q);
      if (isInsert) q += ' RETURNING id';
      const r = await exec(q, clean(params));
      return { changes: r.count, lastInsertRowid: isInsert ? r[0]?.id ?? null : null };
    },
    exec: async (text) => getConn().unsafe(text),
  };
}

export const db = {
  ...wrap(current, { limit: true }),
  // A transação ocupa uma conexão inteira (conta no semáforo); dentro dela as consultas são em série.
  tx: (fn) => {
    const conn = current();
    return limited(conn, () => conn.begin((t) => fn(wrap(() => t))));
  },
  end: () => (shared ? shared.end({ timeout: 5 }) : Promise.resolve()),
  get raw() {
    return current();
  },
};

export const isUniqueViolation = (error) => error?.code === '23505';
