-- Managed transaction and ledger are owned by the migration runner.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$ BEGIN
  IF current_user<>'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='foundation_entry_visit'
      AND conrelid='public.visit_time_entries'::regclass AND convalidated) THEN
    RAISE EXCEPTION '061 requires the isolated Neon owner and validated 060';
  END IF;
END $guard$;

-- Transaction-local owner visibility for native FK validation under forced RLS.
DO $validation_scope$ DECLARE relation regclass; BEGIN
  FOR relation IN SELECT c.oid::regclass FROM pg_class c WHERE c.oid IN (
    'public.patients'::regclass,'public.scheduled_visits'::regclass,'public.visit_time_entries'::regclass,
    'public.visit_approvals'::regclass,'public.visit_financials'::regclass,'public.visit_corrections'::regclass,
    'public.internal_notes'::regclass,'public.patient_service_contracts'::regclass,
    'public.caregiver_members'::regclass,'public.agencies'::regclass,'public.user_profiles'::regclass,
    'public.billing_codes'::regclass) AND c.relrowsecurity LOOP
    EXECUTE format('CREATE POLICY foundation_validation_owner ON %s FOR SELECT TO mycaresight_schema_owner USING(true)',relation);
  END LOOP;
END $validation_scope$;

-- Retain the existing column targets and constraint names; change only destructive
-- DELETE actions on execution/approval/financial evidence. No historical row changes.
DO $retention$
DECLARE fk record;
BEGIN
  FOR fk IN SELECT c.conrelid::regclass AS relation,c.conname,pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c WHERE c.contype='f' AND c.confdeltype IN ('c','n')
    AND c.conrelid IN ('public.visit_time_entries'::regclass,'public.visit_approvals'::regclass,
      'public.visit_financials'::regclass,'public.visit_corrections'::regclass)
    ORDER BY c.conrelid,c.conname
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',fk.relation,fk.conname);
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s NOT VALID',fk.relation,fk.conname,
      regexp_replace(fk.definition,'ON DELETE (CASCADE|SET NULL)','ON DELETE RESTRICT'));
    EXECUTE format('ALTER TABLE %s VALIDATE CONSTRAINT %I',fk.relation,fk.conname);
  END LOOP;
END $retention$;

-- A real FK also serializes a note insert against deletion of its visit. Other
-- polymorphic note subjects are unchanged. Validation halts on orphan visit notes.
ALTER TABLE public.internal_notes ADD COLUMN care_visit_id uuid
  GENERATED ALWAYS AS (CASE WHEN subject_type='visit' THEN subject_id ELSE NULL END) STORED;
ALTER TABLE public.internal_notes ADD CONSTRAINT foundation_note_visit
  FOREIGN KEY(agency_id,care_visit_id) REFERENCES public.scheduled_visits(agency_id,id) NOT VALID;
ALTER TABLE public.internal_notes VALIDATE CONSTRAINT foundation_note_visit;

DO $validation_scope$ DECLARE relation regclass; BEGIN
  FOR relation IN SELECT c.oid::regclass FROM pg_class c WHERE c.oid IN (
    'public.patients'::regclass,'public.scheduled_visits'::regclass,'public.visit_time_entries'::regclass,
    'public.visit_approvals'::regclass,'public.visit_financials'::regclass,'public.visit_corrections'::regclass,
    'public.internal_notes'::regclass,'public.patient_service_contracts'::regclass,
    'public.caregiver_members'::regclass,'public.agencies'::regclass,'public.user_profiles'::regclass,
    'public.billing_codes'::regclass) AND c.relrowsecurity LOOP
    EXECUTE format('DROP POLICY foundation_validation_owner ON %s',relation);
  END LOOP;
END $validation_scope$;

CREATE FUNCTION public.protect_care_evidence() RETURNS trigger LANGUAGE plpgsql
SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
BEGIN
  RAISE EXCEPTION 'Care execution and financial evidence must be retained; use the audited correction or void workflow'
    USING ERRCODE='55000';
END $body$;
REVOKE ALL ON FUNCTION public.protect_care_evidence() FROM PUBLIC,mycaresight_app,mycaresight_jobs;
DO $triggers$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['visit_time_entries','visit_approvals','visit_financials','visit_corrections'] LOOP
    EXECUTE format('CREATE TRIGGER care_evidence_delete_guard BEFORE DELETE ON public.%I
      FOR EACH ROW EXECUTE FUNCTION public.protect_care_evidence()',relation);
    EXECUTE format('ALTER TABLE public.%I ENABLE ALWAYS TRIGGER care_evidence_delete_guard',relation);
    EXECUTE format('CREATE TRIGGER care_evidence_truncate_guard BEFORE TRUNCATE ON public.%I
      FOR EACH STATEMENT EXECUTE FUNCTION public.protect_care_evidence()',relation);
    EXECUTE format('ALTER TABLE public.%I ENABLE ALWAYS TRIGGER care_evidence_truncate_guard',relation);
  END LOOP;
END $triggers$;

CREATE FUNCTION public.protect_executed_visit_deletion() RETURNS trigger LANGUAGE plpgsql
SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
BEGIN
  IF OLD.status IN ('in_progress','completed','missed','voided') THEN
    RAISE EXCEPTION 'Historical visits must be retained; use the audited correction or void workflow' USING ERRCODE='55000';
  END IF;
  RETURN OLD;
END $body$;
CREATE FUNCTION public.protect_completed_visit_task() RETURNS trigger LANGUAGE plpgsql
SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
BEGIN
  IF OLD.completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Completed visit tasks must be retained' USING ERRCODE='55000';
  END IF;
  RETURN OLD;
END $body$;
REVOKE ALL ON FUNCTION public.protect_executed_visit_deletion(),public.protect_completed_visit_task()
  FROM PUBLIC,mycaresight_app,mycaresight_jobs;
CREATE TRIGGER executed_visit_delete_guard BEFORE DELETE ON public.scheduled_visits
  FOR EACH ROW EXECUTE FUNCTION public.protect_executed_visit_deletion();
ALTER TABLE public.scheduled_visits ENABLE ALWAYS TRIGGER executed_visit_delete_guard;
CREATE TRIGGER completed_visit_task_delete_guard BEFORE DELETE ON public.scheduled_visit_tasks
  FOR EACH ROW EXECUTE FUNCTION public.protect_completed_visit_task();
ALTER TABLE public.scheduled_visit_tasks ENABLE ALWAYS TRIGGER completed_visit_task_delete_guard;

-- TRUNCATE does not run row guards. Block it on visits/tasks and revoke it from
-- runtimes; owner-originated SQL receives the same retention guard.
CREATE TRIGGER care_evidence_truncate_guard BEFORE TRUNCATE ON public.scheduled_visits
  FOR EACH STATEMENT EXECUTE FUNCTION public.protect_care_evidence();
ALTER TABLE public.scheduled_visits ENABLE ALWAYS TRIGGER care_evidence_truncate_guard;
CREATE TRIGGER care_evidence_truncate_guard BEFORE TRUNCATE ON public.scheduled_visit_tasks
  FOR EACH STATEMENT EXECUTE FUNCTION public.protect_care_evidence();
ALTER TABLE public.scheduled_visit_tasks ENABLE ALWAYS TRIGGER care_evidence_truncate_guard;
REVOKE TRUNCATE ON public.scheduled_visits,public.scheduled_visit_tasks,public.visit_time_entries,
  public.visit_approvals,public.visit_financials,public.visit_corrections FROM PUBLIC,mycaresight_app,mycaresight_jobs;
