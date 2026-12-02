// Empresas recém-abertas (dados abertos do CNPJ, Receita Federal).
// O robô baixa a base do mês (≈7 GB, em fluxo, sem guardar os zips), filtra só as empresas ATIVAS abertas
// nos últimos meses que têm telefone ou e-mail, e guarda num SQLite local (data/cnpj-novos.db).
// A coleta "Empresas novas" consulta esse arquivo. Nada disso vai para o Supabase.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { RAMOS } from './ramos.js';

export { RAMOS };

const SHARE = 'gn672Ad4CF8N6TK'; // compartilhamento público da Receita (Nextcloud)
const DAV = 'https://arquivos.receitafederal.gov.br/public.php/webdav/Dados/Cadastros/CNPJ';
const DATA_DIR = join(import.meta.dirname, '..', 'data');
const DB_FILE = process.env.CNPJ_DB || join(DATA_DIR, 'cnpj-novos.db');
// só para teste: CNPJ_PARTS=9 lê uma parte só (o normal são as 10)
const PARTS = (process.env.CNPJ_PARTS || '0,1,2,3,4,5,6,7,8,9').split(',').map(Number);
const TMP_DIR = join(DATA_DIR, 'cnpj-download'); // zips do mês, apagados depois de lidos
const KEEP_DAYS = 200; // guarda ~6 meses de aberturas

export const norm = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/* ---------------- Download em fluxo ---------------- */

async function dav(path, method = 'GET') {
  return fetch(`${DAV}/${path}`, {
    method,
    headers: { Authorization: `Basic ${Buffer.from(`${SHARE}:`).toString('base64')}`, ...(method === 'PROPFIND' ? { Depth: '1' } : {}) },
  });
}

/** Último mês publicado (ex: "2026-10"). */
export async function latestMonth() {
  const res = await dav('', 'PROPFIND');
  if (!res.ok) throw new Error(`Receita respondeu ${res.status}`);
  const months = [...(await res.text()).matchAll(/CNPJ\/(20\d\d-\d\d)\//g)].map((m) => m[1]);
  if (!months.length) throw new Error('Nenhum mês encontrado na Receita.');
  return months.sort().at(-1);
}

/** Tamanho de cada arquivo do mês (para saber se o download terminou de verdade). */
async function monthSizes(month) {
  const res = await dav(`${month}/`, 'PROPFIND');
  if (!res.ok) throw new Error(`Receita respondeu ${res.status}`);
  const sizes = {};
  for (const block of (await res.text()).split(/<d:response>/).slice(1)) {
    const name = block.match(/\/([A-Za-z0-9]+\.zip)<\/d:href>/)?.[1];
    const len = Number(block.match(/<d:getcontentlength>(\d+)/)?.[1] || 0);
    if (name) sizes[name] = len;
  }
  return sizes;
}

const run = (cmd, args) =>
  new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: 'ignore' });
    p.on('close', (code) => resolve(code));
  });

/**
 * O servidor da Receita é lento e derruba a conexão no meio (arquivos de 2 GB).
 * Baixa para o disco e, se cair, continua de onde parou (curl -C -) até bater o tamanho.
 */
async function download(month, file, size, onWait = () => {}) {
  mkdirSync(TMP_DIR, { recursive: true });
  const path = join(TMP_DIR, `${month}-${file}`);
  for (let attempt = 1; attempt <= 40; attempt += 1) {
    const have = existsSync(path) ? statSync(path).size : 0;
    if (size && have >= size) return path;
    if (attempt > 1) onWait(`a conexão com a Receita caiu, continuando ${file} de ${Math.round(have / 1e6)} MB (tentativa ${attempt})…`);
    const code = await run('curl', ['-sfL', '-C', '-', '--connect-timeout', '30', '--speed-limit', '1000', '--speed-time', '120', '-u', `${SHARE}:`, '-o', path, `${DAV}/${month}/${file}`]);
    if (code === 0 && !size) return path;
    if (code !== 0) await new Promise((r) => setTimeout(r, Math.min(60, attempt * 5) * 1000));
  }
  throw new Error(`não consegui baixar ${file} da Receita (conexão caindo).`);
}

/** Lê as linhas de um zip da Receita (CSV ; latin1): baixa para o disco, lê e apaga. */
async function zipLines(month, file, onLine, { size = 0, onWait } = {}) {
  const path = await download(month, file, size, onWait);
  try {
    await readZip(path, file, onLine);
  } finally {
    rmSync(path, { force: true });
  }
}

function readZip(path, file, onLine) {
  return new Promise((resolve, reject) => {
    const tar = spawn('bsdtar', ['-xOf', path]);
    tar.stdout.setEncoding('latin1');
    const rl = createInterface({ input: tar.stdout, crlfDelay: Infinity });
    let failed = null;
    rl.on('line', (line) => {
      try {
        onLine(line.slice(1, -1).split('";"'));
      } catch (error) {
        failed = error;
      }
    });
    tar.on('close', (code) => {
      if (failed) reject(failed);
      else if (code) reject(new Error(`não consegui abrir ${file} (bsdtar ${code})`));
      else resolve();
    });
  });
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS municipios (code TEXT PRIMARY KEY, name TEXT, norm TEXT);
  CREATE TABLE IF NOT EXISTS cnaes (code TEXT PRIMARY KEY, descr TEXT, norm TEXT);
  CREATE TABLE IF NOT EXISTS empresas (
    cnpj TEXT PRIMARY KEY, basico TEXT, fantasia TEXT, razao TEXT, natureza TEXT,
    cnae TEXT, cnae2 TEXT, opened TEXT, uf TEXT, mun TEXT, bairro TEXT, endereco TEXT, cep TEXT,
    tel1 TEXT, tel2 TEXT, email TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_emp_local ON empresas(uf, mun, opened);
  CREATE INDEX IF NOT EXISTS idx_emp_basico ON empresas(basico);
`;

const fmtDate = (d) => (d && d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : '');
const phoneOf = (ddd, tel) => {
  const n = `${ddd || ''}${tel || ''}`.replace(/\D/g, '');
  return n.length >= 10 ? n : '';
};

let syncing = null; // { month, pct, message }

export function cnpjStatus() {
  let base = null;
  if (existsSync(DB_FILE)) {
    try {
      const db = new DatabaseSync(DB_FILE, { readOnly: true });
      const meta = Object.fromEntries(db.prepare('SELECT key, value FROM meta').all().map((r) => [r.key, r.value]));
      base = { month: meta.month || '', count: Number(meta.count || 0), syncedAt: meta.synced_at || '', newest: meta.newest || '' };
      db.close();
    } catch {
      base = null;
    }
  }
  return { base, syncing };
}

/**
 * Baixa e filtra a base do mês. Grava num arquivo novo e troca no final (coletas continuam funcionando enquanto isso).
 * Leva de 15 min a 1 h, depende da internet.
 */
export async function syncCnpj({ month, onProgress = () => {} } = {}) {
  if (syncing) throw new Error('A base de CNPJ já está sendo atualizada.');
  month = month || (await latestMonth());
  syncing = { month, pct: 0, message: 'Começando…' };
  const step = (pct, message) => {
    syncing = { month, pct: Math.round(pct), message };
    onProgress(syncing);
  };
  const tmp = `${DB_FILE}.tmp`;
  rmSync(tmp, { force: true });
  const db = new DatabaseSync(tmp);
  try {
    db.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;');
    db.exec(SCHEMA);
    const sizes = await monthSizes(month);
    const wait = (pct) => (message) => step(pct, message);

    step(1, 'Baixando municípios e atividades (CNAE)…');
    const insMun = db.prepare('INSERT OR REPLACE INTO municipios VALUES (?, ?, ?)');
    await zipLines(month, 'Municipios.zip', ([code, name]) => insMun.run(code, name, norm(name)));
    const insCnae = db.prepare('INSERT OR REPLACE INTO cnaes VALUES (?, ?, ?)');
    await zipLines(month, 'Cnaes.zip', ([code, descr]) => insCnae.run(code, descr, norm(descr)));

    // corte: aberturas nos últimos KEEP_DAYS dias (contados do fim do mês da base)
    const [y, m] = month.split('-').map(Number);
    const end = new Date(Date.UTC(y, m, 0));
    const cutoff = new Date(end.getTime() - KEEP_DAYS * 864e5).toISOString().slice(0, 10).replace(/-/g, '');

    const insEmp = db.prepare(
      `INSERT OR REPLACE INTO empresas (cnpj, basico, fantasia, cnae, cnae2, opened, uf, mun, bairro, endereco, cep, tel1, tel2, email)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    let kept = 0;
    let newest = '';
    for (const [n, i] of PARTS.entries()) {
      const pct = 3 + (n / PARTS.length) * 75;
      step(pct, `Baixando e lendo estabelecimentos (parte ${n + 1} de ${PARTS.length}, ${Math.round((sizes[`Estabelecimentos${i}.zip`] || 0) / 1e6)} MB)… ${kept.toLocaleString('pt-BR')} empresas novas até agora`);
      const file = `Estabelecimentos${i}.zip`;
      db.exec('BEGIN');
      await zipLines(month, file, (c) => {
        // 5 situação (02 = ativa) · 10 início de atividade (AAAAMMDD)
        if (c[5] !== '02' || !(c[10] >= cutoff) || c[8]) return; // c[8] = cidade no exterior
        const tel1 = phoneOf(c[21], c[22]);
        const tel2 = phoneOf(c[23], c[24]);
        const email = (c[27] || '').trim().toLowerCase();
        if (!tel1 && !tel2 && !email) return; // sem contato não serve
        const endereco = [[c[13], c[14]].filter(Boolean).join(' '), c[15], c[16]].filter(Boolean).join(', ');
        insEmp.run(`${c[0]}${c[1]}${c[2]}`, c[0], c[4], c[11], c[12], fmtDate(c[10]), c[19], c[20], c[17], endereco, c[18], tel1, tel2, email);
        kept += 1;
        if (c[10] > newest) newest = c[10];
      }, { size: sizes[file], onWait: wait(pct) });
      db.exec('COMMIT');
    }

    // razão social e natureza jurídica (Empresas*.zip), só das empresas que ficaram
    const basicos = new Set(db.prepare('SELECT DISTINCT basico FROM empresas').all().map((r) => r.basico));
    const updEmp = db.prepare('UPDATE empresas SET razao = ?, natureza = ? WHERE basico = ?');
    for (const [n, i] of PARTS.entries()) {
      step(78 + (n / PARTS.length) * 20, `Baixando razão social (parte ${n + 1} de ${PARTS.length})…`);
      db.exec('BEGIN');
      await zipLines(month, `Empresas${i}.zip`, (c) => {
        if (basicos.has(c[0])) updEmp.run(c[1], c[2], c[0]);
      }, { size: sizes[`Empresas${i}.zip`], onWait: wait(78 + (n / PARTS.length) * 20) });
      db.exec('COMMIT');
    }

    step(99, 'Organizando…');
    const meta = db.prepare('INSERT OR REPLACE INTO meta VALUES (?, ?)');
    meta.run('month', month);
    meta.run('count', String(kept));
    meta.run('newest', fmtDate(newest));
    meta.run('synced_at', new Date().toISOString());
    db.close();
    renameSync(tmp, DB_FILE);
    syncing = null;
    return { month, count: kept, newest: fmtDate(newest), sizeMb: Math.round(statSync(DB_FILE).size / 1e6) };
  } catch (error) {
    try {
      db.close();
    } catch {}
    rmSync(tmp, { force: true });
    syncing = null;
    throw error;
  }
}

/* ---------------- Consulta (coleta "Empresas novas") ---------------- */

/** "São José dos Campos - SP" -> { mun: [códigos], uf }. Só "SP" = estado inteiro. */
function resolveLocation(db, location) {
  const raw = String(location || '').trim();
  if (!raw) return { uf: '', mun: [] };
  const ufMatch = raw.match(/(?:^|[\s,/-])([A-Za-z]{2})\s*$/);
  const uf = ufMatch ? ufMatch[1].toUpperCase() : '';
  const city = norm(ufMatch ? raw.slice(0, ufMatch.index) : raw);
  if (!city) return { uf, mun: [] };
  const rows = db.prepare('SELECT code FROM municipios WHERE norm = ?').all(city);
  if (!rows.length) throw new Error(`Não achei a cidade "${location}". Escreva como "Campinas - SP".`);
  return { uf, mun: rows.map((r) => r.code) };
}

const titleCase = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/(^|\s)(\p{L})/gu, (m, a, b) => a + b.toUpperCase())
    .replace(/\b(Da|De|Do|Das|Dos|E)\b/g, (w) => w.toLowerCase())
    .replace(/\b(Ltda|Me|Epp|Eireli|S\/a|Sa)\b/gi, (w) => w.toUpperCase());

/** Nome para o CRM: fantasia > razão social sem o CPF do MEI no final. */
function displayName(r) {
  const razao = String(r.razao || '').replace(/\s+\d{11}$/, '').trim();
  return titleCase(r.fantasia || razao || `CNPJ ${r.cnpj}`);
}

export function searchNewCompanies({ ramo = '', query = '', location = '', days = 90, mei = false, limit = 20, skip = new Set() }) {
  if (!existsSync(DB_FILE)) throw new Error('A base de empresas novas ainda não foi baixada. Clique em "Atualizar base" (leva uns 30 min, uma vez por mês).');
  const db = new DatabaseSync(DB_FILE, { readOnly: true });
  try {
    const where = [];
    const params = [];
    const { uf, mun } = resolveLocation(db, location);
    if (uf) {
      where.push('e.uf = ?');
      params.push(uf);
    }
    if (mun.length) {
      where.push(`e.mun IN (${mun.map(() => '?').join(',')})`);
      params.push(...mun);
    }
    const newest = db.prepare("SELECT value FROM meta WHERE key = 'newest'").get()?.value || new Date().toISOString().slice(0, 10);
    const since = new Date(Date.parse(newest) - Math.max(7, Number(days) || 90) * 864e5).toISOString().slice(0, 10);
    where.push('e.opened >= ?');
    params.push(since);
    if (!mei) where.push("COALESCE(e.natureza, '') <> '2135'"); // 2135 = empresário individual (MEI)
    // só empresas (natureza 2xxx): fora órgão público (1xxx), associação/igreja/ONG (3xxx)
    where.push("COALESCE(e.natureza, '2') LIKE '2%'");

    const prefixes = RAMOS[ramo]?.cnaes || [];
    if (prefixes.length) {
      where.push(`(${prefixes.map(() => 'e.cnae LIKE ?').join(' OR ')})`);
      params.push(...prefixes.map((p) => `${p}%`));
    }
    const q = norm(query);
    if (q) {
      // texto livre: procura na atividade (CNAE) e no nome
      where.push('(c.norm LIKE ? OR e.fantasia LIKE ? OR e.razao LIKE ?)');
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    const rows = db
      .prepare(
        `SELECT e.*, c.descr AS cnae_descr, m.name AS mun_name FROM empresas e
         LEFT JOIN cnaes c ON c.code = e.cnae LEFT JOIN municipios m ON m.code = e.mun
         WHERE ${where.join(' AND ')}
         ORDER BY CASE WHEN e.tel1 LIKE '__9%' OR e.tel2 LIKE '__9%' THEN 0 ELSE 1 END, e.opened DESC
         LIMIT ?`
      )
      .all(...params, limit * 3 + skip.size);
    const total = db.prepare(`SELECT COUNT(*) AS n FROM empresas e LEFT JOIN cnaes c ON c.code = e.cnae WHERE ${where.join(' AND ')}`).get(...params).n;
    const out = [];
    for (const r of rows) {
      if (skip.has(r.cnpj)) continue;
      // celular primeiro (dá para chamar no WhatsApp)
      const mobile = [r.tel1, r.tel2].find((t) => t && t[2] === '9' && t.length === 11);
      const phone = mobile || r.tel1 || r.tel2 || '';
      out.push({
        externalId: `cnpj:${r.cnpj}`,
        name: displayName(r),
        category: r.cnae_descr ? r.cnae_descr.replace(/\s+/g, ' ') : '',
        phone: phone ? `55${phone}` : '',
        email: r.email || '',
        address: [r.endereco, r.bairro, r.mun_name ? `${titleCase(r.mun_name)} - ${r.uf}` : r.uf].filter(Boolean).join(', '),
        city: titleCase(r.mun_name || ''),
        state: r.uf,
        cnpj: r.cnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5'),
        opened: r.opened,
        mei: r.natureza === '2135',
        source: 'cnpj',
      });
      if (out.length >= limit) break;
    }
    return Object.assign(out, { total });
  } finally {
    db.close();
  }
}
