const now = () => new Date().toISOString();

const MIGRATIONS = [
  {
    version: 1,
    name: 'autopilot-base',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS companies (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          domain TEXT,
          cnpj TEXT,
          website TEXT,
          phone TEXT,
          email TEXT,
          address TEXT,
          city TEXT,
          state TEXT,
          category TEXT,
          source TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_companies_domain
          ON companies(domain) WHERE domain IS NOT NULL AND domain != '';
        CREATE UNIQUE INDEX IF NOT EXISTS idx_companies_cnpj
          ON companies(cnpj) WHERE cnpj IS NOT NULL AND cnpj != '';

        CREATE TABLE IF NOT EXISTS contacts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
          lead_id INTEGER REFERENCES leads(id) ON DELETE CASCADE,
          name TEXT,
          role TEXT,
          phone TEXT,
          email TEXT,
          whatsapp TEXT,
          instagram TEXT,
          linkedin TEXT,
          is_decision_maker INTEGER NOT NULL DEFAULT 0,
          source TEXT,
          consent_basis TEXT DEFAULT 'legitimo_interesse',
          opt_out_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_phone
          ON contacts(phone) WHERE phone IS NOT NULL AND phone != '';
        CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_email
          ON contacts(email) WHERE email IS NOT NULL AND email != '';
        CREATE INDEX IF NOT EXISTS idx_contacts_lead ON contacts(lead_id);

        CREATE TABLE IF NOT EXISTS icp_profiles (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          config TEXT NOT NULL DEFAULT '{}',
          weights TEXT NOT NULL DEFAULT '{}',
          thresholds TEXT NOT NULL DEFAULT '{}',
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS campaigns (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          niche TEXT,
          city TEXT,
          region TEXT,
          query TEXT,
          location TEXT,
          source_kind TEXT NOT NULL DEFAULT 'google_maps',
          provider TEXT NOT NULL DEFAULT 'auto',
          daily_limit INTEGER NOT NULL DEFAULT 20,
          min_score INTEGER NOT NULL DEFAULT 45,
          sequence_id INTEGER REFERENCES sequences(id) ON DELETE SET NULL,
          status TEXT NOT NULL DEFAULT 'draft',
          schedule_hours TEXT NOT NULL DEFAULT '[6,13]',
          last_run_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_campaigns_status ON campaigns(status);

        CREATE TABLE IF NOT EXISTS sources (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          config TEXT NOT NULL DEFAULT '{}',
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS source_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source_id INTEGER REFERENCES sources(id) ON DELETE SET NULL,
          campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
          kind TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'running',
          found INTEGER NOT NULL DEFAULT 0,
          created INTEGER NOT NULL DEFAULT 0,
          updated INTEGER NOT NULL DEFAULT 0,
          error TEXT,
          started_at TEXT NOT NULL,
          finished_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_source_runs_campaign ON source_runs(campaign_id, started_at);

        CREATE TABLE IF NOT EXISTS enrichment_findings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          label TEXT,
          value_json TEXT NOT NULL DEFAULT '{}',
          evidence TEXT,
          confidence REAL NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_findings_lead ON enrichment_findings(lead_id, kind);

        CREATE TABLE IF NOT EXISTS score_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
          score INTEGER NOT NULL,
          fit INTEGER NOT NULL DEFAULT 0,
          intent INTEGER NOT NULL DEFAULT 0,
          reachability INTEGER NOT NULL DEFAULT 0,
          tier TEXT,
          reasons TEXT NOT NULL DEFAULT '[]',
          weights_version TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_score_events_lead ON score_events(lead_id, created_at);

        CREATE TABLE IF NOT EXISTS sequences (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          description TEXT,
          status TEXT NOT NULL DEFAULT 'active',
          stop_on_reply INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS templates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          channel TEXT NOT NULL,
          subject TEXT,
          body TEXT NOT NULL,
          variant_group TEXT,
          weight INTEGER NOT NULL DEFAULT 1,
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sequence_steps (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          sequence_id INTEGER NOT NULL REFERENCES sequences(id) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          channel TEXT NOT NULL,
          delay_days INTEGER NOT NULL DEFAULT 0,
          delay_hours INTEGER NOT NULL DEFAULT 0,
          template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL,
          condition TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_steps_sequence ON sequence_steps(sequence_id, position);

        CREATE TABLE IF NOT EXISTS experiments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          template_a INTEGER REFERENCES templates(id) ON DELETE SET NULL,
          template_b INTEGER REFERENCES templates(id) ON DELETE SET NULL,
          metric TEXT NOT NULL DEFAULT 'reply',
          status TEXT NOT NULL DEFAULT 'draft',
          results TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS enrollments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
          sequence_id INTEGER NOT NULL REFERENCES sequences(id) ON DELETE CASCADE,
          campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
          current_step INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'active',
          stop_reason TEXT,
          next_run_at TEXT,
          started_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(lead_id, sequence_id)
        );
        CREATE INDEX IF NOT EXISTS idx_enrollments_due ON enrollments(status, next_run_at);

        CREATE TABLE IF NOT EXISTS conversations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
          channel TEXT NOT NULL,
          provider_thread_id TEXT,
          status TEXT NOT NULL DEFAULT 'bot',
          last_message_at TEXT,
          unread INTEGER NOT NULL DEFAULT 0,
          assigned_to TEXT,
          summary TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(lead_id, channel)
        );

        CREATE TABLE IF NOT EXISTS messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
          enrollment_id INTEGER REFERENCES enrollments(id) ON DELETE SET NULL,
          conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
          channel TEXT NOT NULL,
          direction TEXT NOT NULL,
          provider_id TEXT,
          template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL,
          subject TEXT,
          body TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'queued',
          error TEXT,
          idempotency_key TEXT UNIQUE,
          meta TEXT NOT NULL DEFAULT '{}',
          sent_at TEXT,
          received_at TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_messages_lead ON messages(lead_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages(channel, sent_at);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_provider
          ON messages(channel, provider_id) WHERE provider_id IS NOT NULL AND provider_id != '';

        CREATE TABLE IF NOT EXISTS events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          lead_id INTEGER REFERENCES leads(id) ON DELETE CASCADE,
          type TEXT NOT NULL,
          from_stage TEXT,
          to_stage TEXT,
          source TEXT NOT NULL DEFAULT 'system',
          reason TEXT,
          payload TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_events_lead ON events(lead_id, created_at);

        CREATE TABLE IF NOT EXISTS suppression_list (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          value TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL DEFAULT 'contact',
          reason TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS meetings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          lead_id INTEGER REFERENCES leads(id) ON DELETE CASCADE,
          provider TEXT NOT NULL DEFAULT 'manual',
          provider_event_id TEXT,
          title TEXT,
          starts_at TEXT,
          ends_at TEXT,
          status TEXT NOT NULL DEFAULT 'scheduled',
          meeting_url TEXT,
          attendee_email TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(provider, provider_event_id)
        );
        CREATE INDEX IF NOT EXISTS idx_meetings_start ON meetings(starts_at, status);

        CREATE TABLE IF NOT EXISTS jobs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL,
          payload TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'pending',
          priority INTEGER NOT NULL DEFAULT 0,
          run_at TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          max_attempts INTEGER NOT NULL DEFAULT 5,
          locked_at TEXT,
          locked_by TEXT,
          last_error TEXT,
          dedupe_key TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_dedupe
          ON jobs(dedupe_key) WHERE dedupe_key IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_jobs_ready ON jobs(status, run_at, priority);

        CREATE TABLE IF NOT EXISTS runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
          kind TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'running',
          summary TEXT,
          error TEXT,
          started_at TEXT NOT NULL,
          finished_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_runs_kind ON runs(kind, started_at);

        CREATE TABLE IF NOT EXISTS knowledge_base (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          tags TEXT NOT NULL DEFAULT '[]',
          active INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS audit_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          actor TEXT NOT NULL DEFAULT 'system',
          action TEXT NOT NULL,
          entity TEXT,
          entity_id TEXT,
          detail TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 2,
    name: 'lead-autopilot-columns',
    up(db) {
      const columns = db.prepare('PRAGMA table_info(leads)').all().map((column) => column.name);
      const additions = [
        ['company_id', 'INTEGER'],
        ['contact_id', 'INTEGER'],
        ['campaign_id', 'INTEGER'],
        ['stage', "TEXT NOT NULL DEFAULT 'novo'"],
        ['stage_reason', 'TEXT'],
        ['score', 'INTEGER NOT NULL DEFAULT 0'],
        ['tier', 'TEXT'],
        ['score_reasons', "TEXT NOT NULL DEFAULT '[]'"],
        ['scored_at', 'TEXT'],
        ['email', 'TEXT'],
        ['whatsapp', 'TEXT'],
        ['instagram', 'TEXT'],
        ['linkedin', 'TEXT'],
        ['domain', 'TEXT'],
        ['cnpj', 'TEXT'],
        ['platform', 'TEXT'],
        ['website_status', 'TEXT'],
        ['enriched_at', 'TEXT'],
        ['last_outbound_at', 'TEXT'],
        ['last_reply_at', 'TEXT'],
        ['consent_basis', "TEXT DEFAULT 'legitimo_interesse'"],
        ['source_url', 'TEXT'],
        ['city', 'TEXT'],
        ['state', 'TEXT'],
        ['opted_out_at', 'TEXT'],
      ];
      for (const [name, definition] of additions) {
        if (!columns.includes(name)) db.exec(`ALTER TABLE leads ADD COLUMN ${name} ${definition}`);
      }
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_leads_stage ON leads(stage);
        CREATE INDEX IF NOT EXISTS idx_leads_score ON leads(score);
        CREATE INDEX IF NOT EXISTS idx_leads_email ON leads(email);
        CREATE INDEX IF NOT EXISTS idx_leads_domain ON leads(domain);
        CREATE INDEX IF NOT EXISTS idx_leads_campaign ON leads(campaign_id);
      `);
    },
  },
  {
    version: 3,
    name: 'autopilot-seed',
    up(db) {
      const stamp = now();
      const icpCount = db.prepare('SELECT COUNT(*) AS n FROM icp_profiles').get().n;
      if (!icpCount) {
        db.prepare(
          `INSERT INTO icp_profiles (name, config, weights, thresholds, active, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?)`
        ).run(
          'ICP padrão',
          JSON.stringify({ niches: [], cities: [], platforms: [], keywords: [] }),
          JSON.stringify({ fit: 40, intent: 40, reachability: 20 }),
          JSON.stringify({ a: 70, b: 45 }),
          stamp,
          stamp
        );
      }

      const sourceRows = [
        ['google_maps', 'Google Maps (scraping)'],
        ['google_places', 'Google Places API'],
        ['csv', 'Importação CSV'],
        ['manual', 'Manual'],
      ];
      for (const [kind, name] of sourceRows) {
        db.prepare('INSERT OR IGNORE INTO sources (kind, name, config, enabled, created_at) VALUES (?, ?, ?, 1, ?)').run(
          kind,
          name,
          '{}',
          stamp
        );
      }

      const sequenceCount = db.prepare('SELECT COUNT(*) AS n FROM sequences').get().n;
      if (sequenceCount) return;

      const sequence = db
        .prepare(
          `INSERT INTO sequences (name, description, status, stop_on_reply, created_at, updated_at)
           VALUES (?, ?, 'active', 1, ?, ?)`
        )
        .run(
          'Cadência padrão',
          'WhatsApp → e-mail → WhatsApp → e-mail → última tentativa. Para em qualquer resposta, opt-out ou reunião.',
          stamp,
          stamp
        );
      const sequenceId = Number(sequence.lastInsertRowid);

      const templates = [
        {
          name: 'WhatsApp · primeiro contato',
          channel: 'whatsapp',
          subject: '',
          body:
            'Oi, {{primeiro_nome}}! Vi que a {{empresa}} atua com {{categoria}} em {{cidade}}. {{achado}} Isso costuma custar vendas. Faz sentido eu te mostrar como resolver em 10 min?',
        },
        {
          name: 'E-mail · diagnóstico',
          channel: 'email',
          subject: 'Uma ideia rápida para a {{empresa}}',
          body:
            'Oi, {{primeiro_nome}},\n\nEstava olhando a {{empresa}} e notei que {{achado}}\n\nIsso normalmente significa {{dor}}.\n\nNós ajudamos empresas de {{categoria}} com {{oferta}}. {{prova_social}}\n\nSe fizer sentido, posso te mostrar em 15 min o que eu faria nos próximos 30 dias. É só responder este e-mail ou escolher um horário: {{link_agenda}}\n\n{{assinatura}}\n\nSe não quiser receber mais mensagens, responda "sair".',
        },
        {
          name: 'WhatsApp · prova social',
          channel: 'whatsapp',
          subject: '',
          body:
            '{{primeiro_nome}}, só voltando aqui. {{prova_social}} Consegui separar 15 min para te mostrar o diagnóstico da {{empresa}}. Quer que eu mande o link?',
        },
        {
          name: 'E-mail · agenda',
          channel: 'email',
          subject: 'Horários para conversar sobre a {{empresa}}',
          body:
            'Oi, {{primeiro_nome}},\n\nDeixo aberto aqui: se quiser ver na prática o que eu mudaria na {{empresa}}, escolhe um horário que fique melhor para você: {{link_agenda}}\n\nSe preferir, responde com dois horários e eu confirmo.\n\n{{assinatura}}\n\nSe não quiser receber mais mensagens, responda "sair".',
        },
        {
          name: 'WhatsApp · última tentativa',
          channel: 'whatsapp',
          subject: '',
          body:
            '{{primeiro_nome}}, última mensagem: se não fizer sentido agora, me diz que eu não volto. Se fizer, escolhe um horário aqui: {{link_agenda}}',
        },
      ];

      const templateIds = [];
      for (const template of templates) {
        const info = db
          .prepare(
            `INSERT INTO templates (name, channel, subject, body, variant_group, weight, active, created_at, updated_at)
             VALUES (?, ?, ?, ?, NULL, 1, 1, ?, ?)`
          )
          .run(template.name, template.channel, template.subject || null, template.body, stamp, stamp);
        templateIds.push(Number(info.lastInsertRowid));
      }

      const steps = [
        { channel: 'whatsapp', days: 0, hours: 0, template: templateIds[0] },
        { channel: 'email', days: 2, hours: 0, template: templateIds[1] },
        { channel: 'whatsapp', days: 5, hours: 0, template: templateIds[2] },
        { channel: 'email', days: 9, hours: 0, template: templateIds[3] },
        { channel: 'whatsapp', days: 12, hours: 0, template: templateIds[4] },
      ];
      steps.forEach((step, index) => {
        db.prepare(
          `INSERT INTO sequence_steps (sequence_id, position, channel, delay_days, delay_hours, template_id, condition, created_at)
           VALUES (?, ?, ?, ?, ?, ?, '{}', ?)`
        ).run(sequenceId, index + 1, step.channel, step.days, step.hours, step.template, stamp);
      });

      const campaignCount = db.prepare('SELECT COUNT(*) AS n FROM campaigns').get().n;
      if (!campaignCount) {
        db.prepare(
          `INSERT INTO campaigns
             (name, niche, city, region, query, location, source_kind, provider, daily_limit, min_score, sequence_id, status, schedule_hours, created_at, updated_at)
           VALUES (?, '', '', '', '', '', 'google_maps', 'auto', 20, 45, ?, 'draft', '[6,13]', ?, ?)`
        ).run('Primeira campanha', sequenceId, stamp, stamp);
      }

      const knowledge = [
        ['services', 'O que vendemos', 'Descreva aqui os serviços da agência: tráfego pago, Shopify/CRO, landing pages e e-mail marketing.', '[]'],
        ['pricing', 'Faixa de preço', 'A definir no assistente de configuração. A IA só responde faixa de preço se este campo estiver preenchido.', '[]'],
        ['cases', 'Cases e provas', 'Cole aqui 2 ou 3 resultados reais com número, prazo e segmento. Nunca invente resultados.', '[]'],
        ['faq', 'Perguntas frequentes', 'Perguntas e respostas que a IA pode usar sem escalar para humano.', '[]'],
        ['tone', 'Tom de voz', 'Tom humano, direto, sem promessa de resultado, sem palavras como "garantido" ou "dobrar vendas".', '[]'],
      ];
      for (const [key, title, content, tags] of knowledge) {
        db.prepare(
          'INSERT OR IGNORE INTO knowledge_base (key, title, content, tags, active, updated_at) VALUES (?, ?, ?, ?, 0, ?)'
        ).run(key, title, content, tags, stamp);
      }
    },
  },
];

export function pendingMigrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
  const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((row) => row.version));
  return MIGRATIONS.filter((migration) => !applied.has(migration.version));
}

export function runMigrations(db) {
  const pending = pendingMigrations(db);
  for (const migration of pending) {
    db.exec('BEGIN IMMEDIATE');
    try {
      migration.up(db);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        migration.version,
        migration.name,
        now()
      );
      db.exec('COMMIT');
      console.log(`[db] migração ${migration.version} aplicada: ${migration.name}`);
    } catch (error) {
      db.exec('ROLLBACK');
      throw new Error(`Falha na migração ${migration.version} (${migration.name}): ${error.message}`);
    }
  }
  return pending.length;
}

export function schemaVersion(db) {
  return db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').get().v;
}
