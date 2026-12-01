-- Verifies migration 047 and closes its transaction-local maintenance window.
-- Only aggregate counters are held in this temporary, on-commit-drop relation.
DO $guard$
BEGIN
  IF current_user <> 'mycaresight_schema_owner'
    OR (SELECT count(*) FROM pg_policies WHERE schemaname='public'
      AND policyname IN ('outcomes_047_stage_maintenance','outcomes_047_lead_maintenance','outcomes_047_audit_maintenance')) <> 3 THEN
    RAISE EXCEPTION '047 verification requires the matching controlled migration transaction.';
  END IF;
END
$guard$;
CREATE TEMP TABLE outcomes_047_verification ON COMMIT DROP AS
SELECT count(*) FILTER (WHERE is_won AND NOT is_lost) AS signed_stages_visible,
  count(*) FILTER (WHERE is_lost AND NOT is_won) AS not_signed_stages_visible,
  count(*) FILTER (WHERE (is_won AND (key IS DISTINCT FROM 'closed_signed' OR label IS DISTINCT FROM 'Closed – Signed'))
    OR (is_lost AND (key IS DISTINCT FROM 'closed_not_signed' OR label IS DISTINCT FROM 'Closed – Not Signed'))) AS stages_needing_update,
  count(*) FILTER (WHERE (is_won AND is_lost) OR (is_entry AND (is_won OR is_lost))) AS ambiguous_stages,
  (SELECT count(*) FROM public.leads WHERE lead_type = 'patient' AND stage IN ('closed_won', 'closed_lost')) AS legacy_lead_codes,
  (SELECT count(*) FROM public.leads lead WHERE lead.lead_type = 'patient' AND lead.stage IN ('closed_signed', 'closed_not_signed')
    AND NOT EXISTS (SELECT 1 FROM public.agency_lead_stages stage WHERE stage.agency_id = lead.agency_id AND stage.key = lead.stage
      AND ((lead.stage = 'closed_signed' AND stage.is_won AND NOT stage.is_lost)
        OR (lead.stage = 'closed_not_signed' AND stage.is_lost AND NOT stage.is_won)))) AS unmapped_outcome_leads
FROM public.agency_lead_stages;

DROP POLICY outcomes_047_stage_maintenance ON public.agency_lead_stages;
DROP POLICY outcomes_047_lead_maintenance ON public.leads;
DROP POLICY outcomes_047_audit_maintenance ON public.audit_log;

SELECT verification.*,
  current_user = 'mycaresight_schema_owner' AS execution_role_ok,
  NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public'
    AND policyname IN ('outcomes_047_stage_maintenance','outcomes_047_lead_maintenance','outcomes_047_audit_maintenance')) AS maintenance_policies_removed,
  NOT pg_has_role('mycaresight_app','mycaresight_schema_owner','MEMBER')
    AND NOT pg_has_role('mycaresight_jobs','mycaresight_schema_owner','MEMBER') AS runtime_role_isolation_ok
FROM pg_temp.outcomes_047_verification verification;
