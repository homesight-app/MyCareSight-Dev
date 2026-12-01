-- Controlled migration 047: agency outcome codes and labels.
-- Run only with its registered verifier through db:migrations:apply.
-- The runner owns the transaction, exact-target checks, verifier and ledger write.
-- Idempotent for the earlier operator-applied Dev script; no blind ledger adoption.
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = on;

DO $guard$
BEGIN
  IF current_user <> 'mycaresight_schema_owner' THEN
    RAISE EXCEPTION '047 requires the controlled schema-owner execution role.';
  END IF;
  IF pg_has_role('mycaresight_app', 'mycaresight_schema_owner', 'MEMBER')
    OR pg_has_role('mycaresight_jobs', 'mycaresight_schema_owner', 'MEMBER') THEN
    RAISE EXCEPTION '047 requires isolated migration and runtime roles.';
  END IF;
  IF (SELECT count(*) FROM pg_class WHERE oid IN ('public.agency_lead_stages'::regclass,
    'public.leads'::regclass, 'public.audit_log'::regclass)
    AND relowner = 'mycaresight_schema_owner'::regrole) <> 3 THEN
    RAISE EXCEPTION '047 requires schema-owner ownership of its target tables.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public'
    AND policyname IN ('outcomes_047_stage_maintenance','outcomes_047_lead_maintenance','outcomes_047_audit_maintenance')) THEN
    RAISE EXCEPTION '047 found unexpected pre-existing maintenance policies.';
  END IF;
END
$guard$;

-- Narrow owner-only maintenance access, including FORCE RLS tables. The verifier
-- removes these policies before the runner records the ledger row and commits.
-- Runtime roles never gain maintenance access; table RLS stays enabled/forced.
CREATE POLICY outcomes_047_stage_maintenance ON public.agency_lead_stages
  TO mycaresight_schema_owner USING (true) WITH CHECK (true);
CREATE POLICY outcomes_047_lead_maintenance ON public.leads
  TO mycaresight_schema_owner USING (true) WITH CHECK (true);
CREATE POLICY outcomes_047_audit_maintenance ON public.audit_log
  FOR INSERT TO mycaresight_schema_owner WITH CHECK (true);

LOCK TABLE public.agency_lead_stages, public.leads IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.agency_lead_stages
    WHERE (is_won AND is_lost) OR (is_entry AND (is_won OR is_lost))) THEN
    RAISE EXCEPTION 'Outcome migration stopped: ambiguous stage flags require review.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.agency_lead_stages
    WHERE (key IN ('closed_won', 'closed_signed') AND (is_won IS DISTINCT FROM true OR is_lost IS DISTINCT FROM false))
      OR (key IN ('closed_lost', 'closed_not_signed') AND (is_lost IS DISTINCT FROM true OR is_won IS DISTINCT FROM false))) THEN
    RAISE EXCEPTION 'Outcome migration stopped: reserved stage codes have conflicting outcome flags.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.agency_lead_stages
    WHERE (is_won AND key NOT IN ('closed_won', 'closed_signed'))
      OR (is_lost AND key NOT IN ('closed_lost', 'closed_not_signed'))) THEN
    RAISE EXCEPTION 'Outcome migration stopped: nonstandard outcome codes require reviewed mapping.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.agency_lead_stages source
    JOIN public.agency_lead_stages target ON target.agency_id = source.agency_id AND target.id <> source.id
      AND target.key = CASE WHEN source.is_won THEN 'closed_signed' ELSE 'closed_not_signed' END
    WHERE source.is_won OR source.is_lost) THEN
    RAISE EXCEPTION 'Outcome migration stopped: target stage codes conflict with existing stages.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.leads lead
    WHERE lead.lead_type = 'patient'
      AND lead.stage IN ('closed_won', 'closed_lost', 'closed_signed', 'closed_not_signed')
      AND NOT EXISTS (SELECT 1 FROM public.agency_lead_stages stage WHERE stage.agency_id = lead.agency_id
        AND ((lead.stage IN ('closed_won', 'closed_signed') AND stage.is_won AND NOT stage.is_lost)
          OR (lead.stage IN ('closed_lost', 'closed_not_signed') AND stage.is_lost AND NOT stage.is_won)))) THEN
    RAISE EXCEPTION 'Outcome migration stopped: lead outcome mappings require review.';
  END IF;
END $$;

WITH mapping AS MATERIALIZED (
  SELECT id, agency_id, key AS previous_key,
    CASE WHEN is_won THEN 'closed_signed' ELSE 'closed_not_signed' END AS next_key,
    CASE WHEN is_won THEN 'closed_won' ELSE 'closed_lost' END AS legacy_key,
    CASE WHEN is_won THEN 'Closed – Signed' ELSE 'Closed – Not Signed' END AS next_label
  FROM public.agency_lead_stages WHERE is_won OR is_lost
), changed_stages AS (
  UPDATE public.agency_lead_stages stage SET key = mapping.next_key, label = mapping.next_label
  FROM mapping WHERE stage.id = mapping.id
    AND (stage.key IS DISTINCT FROM mapping.next_key OR stage.label IS DISTINCT FROM mapping.next_label)
  RETURNING stage.id, stage.agency_id
), changed_leads AS (
  UPDATE public.leads lead SET stage = mapping.next_key
  FROM mapping WHERE lead.agency_id = mapping.agency_id AND lead.lead_type = 'patient'
    AND lead.stage IN (mapping.previous_key, mapping.legacy_key)
    AND lead.stage IS DISTINCT FROM mapping.next_key
  RETURNING lead.id, lead.agency_id
), audited AS (
  INSERT INTO public.audit_log(agency_id, table_name, record_id, action, performed_by_user_id, details)
  SELECT agency_id, 'agency_lead_stages', id, 'UPDATE', NULL::uuid,
    '{"operation":"rename_agency_lead_outcome_codes"}'::jsonb FROM changed_stages
  UNION ALL
  SELECT agency_id, 'leads', id, 'UPDATE', NULL::uuid,
    '{"operation":"rename_agency_lead_outcome_codes"}'::jsonb FROM changed_leads
  RETURNING 1
)
SELECT (SELECT count(*) FROM changed_stages) AS stages_updated,
  (SELECT count(*) FROM changed_leads) AS leads_updated,
  (SELECT count(*) FROM audited) AS audit_rows;

