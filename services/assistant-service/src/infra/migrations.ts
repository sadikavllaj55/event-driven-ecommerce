import type pg from 'pg';

export const EMBEDDING_DIMENSIONS = 1024;

interface Migration {
  id: string;
  sql: string;
}

/** Append-only: never edit an applied migration; add a new one. */
const MIGRATIONS: Migration[] = [
  {
    id: '001_knowledge_base',
    sql: `
      CREATE EXTENSION IF NOT EXISTS vector;
      CREATE TABLE IF NOT EXISTS kb_documents (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        slug        text NOT NULL UNIQUE,
        source      text NOT NULL,
        title       text NOT NULL,
        lang        text NOT NULL,
        audience    text NOT NULL CHECK (audience IN ('all', 'buyer', 'seller')),
        url         text,
        version     integer NOT NULL DEFAULT 1,
        checksum    text NOT NULL,
        updated_at  date NOT NULL,
        ingested_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS kb_chunks (
        id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        document_id     uuid NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
        position        integer NOT NULL,
        heading         text NOT NULL,
        content         text NOT NULL,
        context_prefix  text NOT NULL DEFAULT '',
        embedding       vector(${EMBEDDING_DIMENSIONS}) NOT NULL,
        embedding_model text NOT NULL,
        fts_config      regconfig NOT NULL DEFAULT 'english',
        tsv tsvector GENERATED ALWAYS AS (
          setweight(to_tsvector(fts_config, heading), 'A') || setweight(to_tsvector(fts_config, content), 'B')
        ) STORED,
        metadata        jsonb NOT NULL DEFAULT '{}',
        UNIQUE (document_id, position)
      );
      CREATE INDEX IF NOT EXISTS kb_chunks_embedding_hnsw ON kb_chunks USING hnsw (embedding vector_cosine_ops);
      CREATE INDEX IF NOT EXISTS kb_chunks_tsv_gin ON kb_chunks USING gin (tsv);`,
  },
  {
    id: '002_event_infrastructure',
    sql: `
      -- Consumer idempotency: an event's effects and its key commit in the same transaction.
      CREATE TABLE IF NOT EXISTS assistant_processed_events (
        event_key    text PRIMARY KEY,
        routing_key  text NOT NULL,
        processed_at timestamptz NOT NULL DEFAULT now()
      );
      -- Transactional outbox for events this service publishes.
      CREATE TABLE IF NOT EXISTS assistant_outbox (
        id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        routing_key     text NOT NULL,
        payload         jsonb NOT NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        attempts        integer NOT NULL DEFAULT 0,
        next_attempt_at timestamptz NOT NULL DEFAULT now(),
        last_error      text,
        published_at    timestamptz
      );
      CREATE INDEX IF NOT EXISTS assistant_outbox_pending ON assistant_outbox (next_attempt_at) WHERE published_at IS NULL;

      -- Order saga read model (order.created + stock.* + payment.*).
      CREATE TABLE IF NOT EXISTS assistant_order_projection (
        order_id    uuid PRIMARY KEY,
        buyer_id    uuid,
        status      text NOT NULL,
        total_cents integer,
        items       jsonb NOT NULL DEFAULT '[]',
        reason      text,
        created_at  timestamptz,
        updated_at  timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS assistant_order_projection_buyer ON assistant_order_projection (buyer_id, created_at DESC);

      -- Proactive assistant messages (e.g. payment failed → offer help).
      CREATE TABLE IF NOT EXISTS assistant_notifications (
        id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id    uuid NOT NULL,
        type       text NOT NULL,
        order_id   uuid,
        data       jsonb NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now(),
        read_at    timestamptz,
        UNIQUE (type, order_id)
      );
      CREATE INDEX IF NOT EXISTS assistant_notifications_user ON assistant_notifications (user_id, created_at DESC);

      -- Semantic product index (kept fresh by product.* events + periodic reconciliation).
      CREATE TABLE IF NOT EXISTS product_embeddings (
        product_id      uuid PRIMARY KEY,
        embedding       vector(${EMBEDDING_DIMENSIONS}) NOT NULL,
        embedding_model text NOT NULL,
        content_hash    text NOT NULL,
        price_cents     integer NOT NULL,
        gender          text,
        condition       text,
        brand           text,
        category_names  text[] NOT NULL DEFAULT '{}',
        doc             jsonb NOT NULL,
        updated_at      timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS product_embeddings_hnsw ON product_embeddings USING hnsw (embedding vector_cosine_ops);`,
  },
  {
    id: '003_conversations_and_memory',
    sql: `
      CREATE TABLE IF NOT EXISTS assistant_conversations (
        id            uuid PRIMARY KEY,
        user_id       uuid NOT NULL,
        title         text NOT NULL DEFAULT '',
        summary       text NOT NULL DEFAULT '',
        -- Messages with seq <= summary_upto are represented by \`summary\` in the prompt.
        summary_upto  integer NOT NULL DEFAULT 0,
        message_count integer NOT NULL DEFAULT 0,
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS assistant_conversations_user ON assistant_conversations (user_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS assistant_messages (
        id              uuid PRIMARY KEY,
        conversation_id uuid NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
        seq             integer NOT NULL,
        role            text NOT NULL CHECK (role IN ('user', 'assistant')),
        content         text NOT NULL,          -- PII-redacted (ADR 0005)
        intent          text,
        finish_reason   text,
        tool_calls      jsonb NOT NULL DEFAULT '[]',
        citations       jsonb NOT NULL DEFAULT '[]',
        cards           jsonb NOT NULL DEFAULT '[]',
        models          text[] NOT NULL DEFAULT '{}',
        prompt_version  text,
        latency_ms      integer,
        tokens_in       integer,
        tokens_out      integer,
        created_at      timestamptz NOT NULL DEFAULT now(),
        UNIQUE (conversation_id, seq)
      );

      -- Feedback outlives its message (analytics); the user link is removed after 90 days (ADR 0005).
      CREATE TABLE IF NOT EXISTS assistant_feedback (
        message_id     uuid PRIMARY KEY,
        user_id        uuid,
        rating         smallint NOT NULL CHECK (rating IN (-1, 1)),
        comment        text,
        intent         text,
        models         text[] NOT NULL DEFAULT '{}',
        prompt_version text,
        created_at     timestamptz NOT NULL DEFAULT now(),
        updated_at     timestamptz NOT NULL DEFAULT now()
      );

      -- Opt-in long-term memory: structured preference facts per user.
      CREATE TABLE IF NOT EXISTS assistant_memory_settings (
        user_id    uuid PRIMARY KEY,
        enabled    boolean NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS assistant_user_memory (
        user_id           uuid NOT NULL,
        key               text NOT NULL,
        value             text NOT NULL,
        source_message_id uuid,
        updated_at        timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, key)
      );`,
  },
  {
    id: '004_tool_audit',
    sql: `
      CREATE TABLE IF NOT EXISTS assistant_tool_audit (
        id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id         uuid NOT NULL,
        conversation_id uuid NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
        message_id      uuid NOT NULL REFERENCES assistant_messages(id) ON DELETE CASCADE,
        call_index      integer NOT NULL,
        tool_name       text NOT NULL,
        arguments       jsonb NOT NULL DEFAULT '{}',
        succeeded       boolean NOT NULL,
        duration_ms     integer NOT NULL CHECK (duration_ms >= 0),
        created_at      timestamptz NOT NULL DEFAULT now(),
        UNIQUE (message_id, call_index)
      );
      CREATE INDEX IF NOT EXISTS assistant_tool_audit_user ON assistant_tool_audit (user_id, created_at DESC);`,
  },
  {
    id: '005_support_tickets',
    sql: `
      CREATE TABLE IF NOT EXISTS support_tickets (
        id               uuid PRIMARY KEY,
        user_id          uuid NOT NULL,
        conversation_id  uuid NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
        reason           text NOT NULL,
        intent           text,
        language         text NOT NULL,
        transcript       jsonb NOT NULL,
        summary          text,
        sentiment        text CHECK (sentiment IN ('positive', 'neutral', 'negative')),
        analysis_status  text NOT NULL CHECK (analysis_status IN ('ready', 'failed')),
        status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'claimed', 'resolved')),
        assigned_to      uuid,
        resolved_at      timestamptz,
        created_at       timestamptz NOT NULL DEFAULT now(),
        updated_at       timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS support_tickets_status_updated ON support_tickets (status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS support_tickets_user_created ON support_tickets (user_id, created_at DESC);`,
  },
  {
    id: '006_admin_assistant_management',
    sql: `
      ALTER TABLE kb_documents ADD COLUMN IF NOT EXISTS markdown text NOT NULL DEFAULT '';
      ALTER TABLE kb_documents ADD COLUMN IF NOT EXISTS managed boolean NOT NULL DEFAULT false;
      ALTER TABLE kb_documents ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true;

      CREATE TABLE IF NOT EXISTS assistant_prompt_variants (
        id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name            text NOT NULL,
        version         integer NOT NULL CHECK (version > 0),
        instructions    text NOT NULL,
        traffic_percent integer NOT NULL DEFAULT 0 CHECK (traffic_percent BETWEEN 0 AND 100),
        created_at      timestamptz NOT NULL DEFAULT now(),
        UNIQUE (name, version)
      );
      CREATE INDEX IF NOT EXISTS assistant_prompt_variants_traffic ON assistant_prompt_variants (traffic_percent DESC) WHERE traffic_percent > 0;
      CREATE INDEX IF NOT EXISTS assistant_messages_prompt_version ON assistant_messages (prompt_version) INCLUDE (finish_reason) WHERE role = 'assistant';
      INSERT INTO assistant_prompt_variants (name, version, instructions, traffic_percent)
      VALUES ('baseline', 1, '', 100)
      ON CONFLICT (name, version) DO NOTHING;`,
  },
  {
    id: '007_langfuse_trace_link',
    sql: 'ALTER TABLE assistant_messages ADD COLUMN IF NOT EXISTS trace_id text;',
  },
  {
    id: '008_online_evaluations',
    sql: `
      CREATE TABLE IF NOT EXISTS assistant_online_evaluations (
        message_id      uuid PRIMARY KEY REFERENCES assistant_messages(id) ON DELETE CASCADE,
        sampled_at      timestamptz NOT NULL DEFAULT now(),
        scored_at       timestamptz,
        intent          text,
        language        text NOT NULL,
        prompt_version  text,
        judge_model     text,
        status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'scored', 'failed')),
        attempts        smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        lease_until     timestamptz,
        answer_relevancy real CHECK (answer_relevancy IS NULL OR answer_relevancy BETWEEN 0 AND 1),
        tone            real CHECK (tone IS NULL OR tone BETWEEN 0 AND 1),
        language_match  boolean
      );
      CREATE INDEX IF NOT EXISTS assistant_online_evaluations_status
        ON assistant_online_evaluations (sampled_at) WHERE status IN ('pending', 'processing');
      CREATE INDEX IF NOT EXISTS assistant_online_evaluations_scored
        ON assistant_online_evaluations (scored_at DESC) WHERE status = 'scored';`,
  },
];

/** Applies pending migrations in order, serialized across replicas with an advisory lock. */
export async function runMigrations(pool: pg.Pool): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('assistant-service:migrations'))");
    await client.query('CREATE TABLE IF NOT EXISTS assistant_schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await client.query<{ id: string }>('SELECT id FROM assistant_schema_migrations')).rows.map((r) => r.id));
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      await client.query(m.sql);
      await client.query('INSERT INTO assistant_schema_migrations (id) VALUES ($1)', [m.id]);
      applied.push(m.id);
    }
    await client.query('COMMIT');
    return applied;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
