import { randomUUID } from 'node:crypto';
import { db, getSettings, upsertCollectedLeads } from './db.js';
import { ws } from './ws.js';
import { scheduleSync } from './sheets.js';

const jobs = new Map();

/** Marca o lead (pelo domínio) com uma tag, sem duplicar. */
async function addTag(domain, tag) {
  await db.run(
    `UPDATE leads SET tags = (COALESCE(NULLIF(tags, ''), '[]')::jsonb || ?::jsonb)::text
     WHERE workspace_id = ? AND domain = ? AND COALESCE(tags, '') NOT LIKE ?`,
    JSON.stringify([tag]),
    ws(),
    domain,
    `%"${tag}"%`
  );
}
const JOB_TTL = 30 * 60 * 1000;

function cleanup() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (now - job.startedAt > JOB_TTL) jobs.delete(id);
  }
}
setInterval(cleanup, 5 * 60 * 1000).unref();

export async function startCollect({ query, location, limit, provider = 'auto', platforms = [], onlyAds = false, noAds = false, ramo = '', days = 90, mei = false }) {
  const settings = await getSettings();
  const apiKey = settings.google_places_api_key;
  const chosen =
    provider === 'cnpj' ? 'cnpj' : provider === 'ecommerce' ? 'ecommerce' : provider === 'meta' ? 'meta' : provider === 'places' || (provider === 'auto' && apiKey) ? 'places' : 'maps';

  const job = {
    id: randomUUID(),
    status: 'running',
    pct: 2,
    message: 'Iniciando coleta...',
    log: [],
    found: 0,
    created: 0,
    updated: 0,
    provider: chosen,
    query,
    location,
    limit,
    error: null,
    startedAt: Date.now(),
  };
  jobs.set(job.id, job);

  const onProgress = ({ pct, message }) => {
    if (job.status !== 'running') return;
    job.pct = Math.max(job.pct, Math.min(99, Math.round(pct || 0)));
    job.message = message || job.message;
    if (message) job.log.push({ at: new Date().toISOString(), message });
  };

  (async () => {
    try {
      const args = { query, location, limit, onProgress };
      let leads;
      if (chosen === 'cnpj') {
        // empresas recém-abertas (base local da Receita no Mac)
        const skip = new Set(
          (await db.all("SELECT place_key FROM leads WHERE workspace_id = ? AND place_key LIKE 'g:cnpj:%'", ws())).map((r) => r.place_key.slice(7))
        );
        const { searchNewCompanies, RAMOS } = await import('./cnpj.js');
        onProgress({ pct: 20, message: `Procurando empresas abertas nos últimos ${days} dias${ramo && RAMOS[ramo] ? ` · ${RAMOS[ramo].label}` : ''}${location ? ` · ${location}` : ''}…` });
        leads = searchNewCompanies({ ramo, query, location, days, mei, limit, skip });
        onProgress({ pct: 80, message: `${leads.total.toLocaleString('pt-BR')} empresa(s) batem com o filtro. Trazendo ${leads.length} que ainda não estão no CRM.` });
      } else if (chosen === 'meta') {
        // anunciantes ativos na Biblioteca de Anúncios da Meta (Chrome invisível no Mac)
        const knownDomains = new Set(
          (await db.all("SELECT domain FROM leads WHERE workspace_id = ? AND domain IS NOT NULL AND domain <> ''", ws())).map((r) => r.domain)
        );
        const { collectAdLibrary } = await import('./providers/adLibrary.js');
        leads = await collectAdLibrary({ ...args, platforms, knownDomains });
        job.advertisers = leads.advertisers;
      } else if (chosen === 'ecommerce') {
        const knownDomains = new Set(
          (await db.all("SELECT domain FROM leads WHERE workspace_id = ? AND domain IS NOT NULL AND domain <> ''", ws())).map((r) => r.domain)
        );
        const { collectEcommerce } = await import('./providers/ecommerce.js');
        leads = await collectEcommerce({
          ...args,
          platforms,
          onlyAds,
          noAds,
          knownDomains,
          keys: { serper: settings.serper_api_key, brave: settings.brave_api_key },
        });
        job.engine = leads.engine;
        job.searches = leads.searches;
      } else {
        // Provedores carregados só quando usados (o de Maps puxa o Playwright, que só existe no Mac).
        leads =
          chosen === 'places'
            ? await (await import('./providers/placesApi.js')).collectViaPlacesApi({ ...args, apiKey })
            : await (await import('./providers/googleMaps.js')).collectViaGoogleMaps(args);
      }

      job.found = leads.length;
      if (leads.length === 0) {
        job.status = 'done';
        job.pct = 100;
        job.message = 'Nenhum lead novo encontrado.';
        return;
      }

      onProgress({ pct: 94, message: `Salvando ${leads.length} lead(s) no CRM...` });
      const result = await upsertCollectedLeads(leads);
      if (chosen === 'cnpj') {
        for (const l of leads) {
          const opened = l.opened.split('-').reverse().join('/');
          await db.run(
            `UPDATE leads SET cnpj = COALESCE(cnpj, ?),
               tags = CASE WHEN tags LIKE '%empresa nova%' THEN tags ELSE (COALESCE(NULLIF(tags, ''), '[]')::jsonb || ?::jsonb)::text END,
               notes = CASE WHEN COALESCE(notes, '') LIKE '%Aberta em%' THEN notes ELSE TRIM(COALESCE(notes, '') || E'\n' || ?) END
             WHERE workspace_id = ? AND place_key = ?`,
            l.cnpj,
            JSON.stringify(l.mei ? ['empresa nova', 'MEI'] : ['empresa nova']),
            `Aberta em ${opened} (CNPJ ${l.cnpj}).`,
            ws(),
            `g:${l.externalId}`
          );
        }
      }
      if (chosen === 'ecommerce' || chosen === 'meta') {
        // dados extras da loja que o upsert genérico não grava
        for (const l of leads) {
          const domain = new URL(l.website).hostname.replace(/^www\./, '');
          await db.run(
            `UPDATE leads SET instagram = COALESCE(?, instagram), cnpj = COALESCE(?, cnpj), platform = COALESCE(?, platform),
               tags = CASE WHEN tags LIKE '%loja virtual%' THEN tags ELSE (tags::jsonb || '["loja virtual"]'::jsonb)::text END
             WHERE workspace_id = ? AND domain = ?`,
            l.instagram || null,
            l.cnpj || null,
            l.platform || null,
            ws(),
            domain
          );
          if (l.ads?.length) await addTag(domain, 'anuncia');
          if (l.meta) {
            await addTag(domain, 'meta ads');
            const m = l.meta;
            const since = m.since ? new Date(m.since * 1000).toLocaleDateString('pt-BR') : '';
            const line = `Anuncia no Meta${since ? ` desde ${since}` : ''} (${m.adCount} anúncio(s) ativo(s) na busca${m.likes != null ? `, página com ${m.likes.toLocaleString('pt-BR')} curtidas` : ''}). Biblioteca: https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=BR&view_all_page_id=${m.pageId}`;
            await db.run(
              `UPDATE leads SET notes = CASE WHEN COALESCE(notes, '') LIKE '%Anuncia no Meta%' THEN notes ELSE TRIM(COALESCE(notes, '') || E'\n' || ?) END
               WHERE workspace_id = ? AND domain = ?`,
              line,
              ws(),
              domain
            );
          }
        }
      }
      job.created = result.created;
      job.updated = result.updated;
      job.status = 'done';
      job.pct = 100;
      job.message = `Concluído: ${result.created} novo(s), ${result.updated} atualizado(s).`;
      job.log.push({ at: new Date().toISOString(), message: job.message });
      scheduleSync();
      // diagnóstico automático dos sites dos leads novos (um por vez, em segundo plano)
      import('./audit.js')
        .then(async ({ enqueueAudit, leadsToAudit }) => {
          const ids = await leadsToAudit();
          if (ids.length) {
            enqueueAudit(ids);
            job.log.push({ at: new Date().toISOString(), message: `Diagnosticando ${ids.length} site(s) em segundo plano.` });
          }
        })
        .catch(() => {});
      // tráfego e vídeo/design: Instagram dos leads novos (seguidores e posts) pela busca do Google
      import('./instagram.js')
        .then(({ enrichInstagram }) =>
          enrichInstagram({ log: (message) => job.log.push({ at: new Date().toISOString(), message }) })
        )
        .catch((error) => console.error('[instagram]', error.message));
    } catch (error) {
      job.status = 'error';
      job.error = error.message;
      job.message = error.message;
      job.log.push({ at: new Date().toISOString(), message: `Erro: ${error.message}` });
    }
  })();

  return { jobId: job.id, provider: chosen };
}

export function getJob(id) {
  const job = jobs.get(id);
  if (!job) return null;
  return {
    id: job.id,
    status: job.status,
    pct: job.pct,
    message: job.message,
    log: job.log.slice(-40),
    found: job.found,
    created: job.created,
    updated: job.updated,
    provider: job.provider,
    error: job.error,
    query: job.query,
    location: job.location,
    limit: job.limit,
    engine: job.engine,
    searches: job.searches,
  };
}
