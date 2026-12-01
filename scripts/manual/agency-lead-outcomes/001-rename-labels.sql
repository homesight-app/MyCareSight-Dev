-- Operator-only code/label migration. Run in each intended Neon database using
-- an existing authorized maintenance role, BEFORE deploying the new stage codes.
-- No permanent schema/permissions/policies change. No record contents are emitted.
-- Keep lead/stage writes paused until migration, verification and deployment finish.
BEGIN;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';
-- This does NOT bypass RLS. PostgreSQL fails if a policy would filter rows,
-- preventing an apparently successful migration with hidden, unmigrated leads.
SET LOCAL row_security = off;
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

COMMIT;
