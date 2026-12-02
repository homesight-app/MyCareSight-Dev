-- Retire automatic status processing without deleting plans or their history.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
  IF current_user<>'mycaresight_schema_owner'
    OR pg_has_role('mycaresight_app','mycaresight_schema_owner','MEMBER')
    OR pg_has_role('mycaresight_jobs','mycaresight_schema_owner','MEMBER') THEN
    RAISE EXCEPTION '053 requires isolated schema-owner execution.';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='public.patient_status_schedules'::regclass
    AND relowner=current_user::regrole AND relrowsecurity AND relforcerowsecurity)
    OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid='public.apply_due_client_status_schedules(integer)'::regprocedure
      AND proowner=current_user::regrole) THEN
    RAISE EXCEPTION '053 requires the owned scheduled-status foundation.';
  END IF;
END $guard$;

-- Drain transactions already reading/applying plans. Retiring the worker's
-- owner policies also blocks an older function body that began before this
-- migration but had not yet acquired plan-table locks.
-- Match the old processor's health-then-plan access order to avoid lock inversion.
LOCK TABLE public.client_status_worker_health,public.patient_status_schedules IN ACCESS EXCLUSIVE MODE;
DROP POLICY IF EXISTS client_schedule_worker_owner ON public.patient_status_schedules;
DROP POLICY IF EXISTS client_status_health_owner ON public.client_status_worker_health;
DROP POLICY IF EXISTS client_status_due_patient_read ON public.patients;
DROP POLICY IF EXISTS client_status_due_patient_update ON public.patients;
DROP POLICY IF EXISTS client_status_requester_read ON public.user_profiles;
DROP POLICY IF EXISTS client_status_membership_read ON public.user_agency_roles;
DROP POLICY IF EXISTS client_status_agency_read ON public.agencies;
DROP POLICY IF EXISTS client_status_plan_read ON public.plan_capabilities;
DROP POLICY IF EXISTS client_status_catalog_read ON public.capability_catalog;
DROP POLICY IF EXISTS client_status_visit_read ON public.scheduled_visits;
DROP POLICY IF EXISTS client_status_time_read ON public.visit_time_entries;
DROP POLICY IF EXISTS client_status_note_owner ON public.internal_notes;
DROP POLICY IF EXISTS client_status_audit_owner ON public.audit_log;

-- Older app/worker releases cannot create/apply plans after this commits.
-- Existing SELECT/cancel permissions, immutable notes and saved rows are retained.
REVOKE INSERT ON public.patient_status_schedules FROM mycaresight_app;
REVOKE INSERT(id,agency_id,patient_id,requested_by,request_id,expected_status,expected_end_date,
  target_status,end_date,time_zone,effective_at,reason_note_id,state,result_code,created_at,finished_at)
  ON public.patient_status_schedules FROM mycaresight_app;
CREATE OR REPLACE FUNCTION public.apply_due_client_status_schedules(p_limit integer DEFAULT 100)
RETURNS TABLE(examined_count integer,applied_count integer,skipped_count integer)
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $retired$
BEGIN
  RAISE EXCEPTION 'Client statuses are manual; scheduled processing is retired.' USING ERRCODE='0A000';
END $retired$;
REVOKE ALL ON FUNCTION public.apply_due_client_status_schedules(integer) FROM PUBLIC,mycaresight_app,mycaresight_jobs;
