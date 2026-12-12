-- Smart Lead Qualification & Scoring migration
-- Safe to run multiple times (idempotent) on both "Visualado" and "public" schemas if present.

DO $$
DECLARE
  target_schema text;
BEGIN
  FOREACH target_schema IN ARRAY ARRAY['Visualado', 'public'] LOOP
    IF EXISTS (
      SELECT 1
      FROM information_schema.tables
      WHERE table_schema = target_schema AND table_name = 'leads'
    ) THEN
      EXECUTE format(
        'ALTER TABLE %I.leads
           ADD COLUMN IF NOT EXISTS location text,
           ADD COLUMN IF NOT EXISTS contact_phone text,
           ADD COLUMN IF NOT EXISTS lead_score integer DEFAULT 0 NOT NULL,
           ADD COLUMN IF NOT EXISTS lead_tier text DEFAULT ''cold''::text NOT NULL,
           ADD COLUMN IF NOT EXISTS ai_summary text,
           ADD COLUMN IF NOT EXISTS is_qualified boolean DEFAULT false NOT NULL,
           ADD COLUMN IF NOT EXISTS qualified_at timestamp with time zone;',
        target_schema
      );

      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint c
        JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = target_schema AND c.conname = 'leads_lead_score_check'
      ) THEN
        EXECUTE format(
          'ALTER TABLE %I.leads ADD CONSTRAINT leads_lead_score_check CHECK (lead_score >= 0 AND lead_score <= 100);',
          target_schema
        );
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint c
        JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = target_schema AND c.conname = 'leads_lead_tier_check'
      ) THEN
        EXECUTE format(
          'ALTER TABLE %I.leads ADD CONSTRAINT leads_lead_tier_check CHECK (lead_tier = ANY (ARRAY[''hot''::text, ''warm''::text, ''cold''::text]));',
          target_schema
        );
      END IF;

      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS idx_leads_score ON %I.leads USING btree (user_id, lead_score DESC);',
        target_schema
      );
    END IF;
  END LOOP;
END $$;
