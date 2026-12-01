-- Managed migration 048. The controlled runner owns transaction, verifier and ledger.
-- Deploy with client-lifecycle code in a write-paused window; do not edit migration 044.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = on;

DO $guard$
BEGIN
  IF current_user <> 'mycaresight_schema_owner'
    OR pg_has_role('mycaresight_app','mycaresight_schema_owner','MEMBER')
    OR pg_has_role('mycaresight_jobs','mycaresight_schema_owner','MEMBER') THEN
    RAISE EXCEPTION '048 requires isolated schema-owner execution.';
  END IF;
  IF (SELECT count(*) FROM pg_class WHERE oid IN ('public.patients'::regclass,
    'public.internal_notes'::regclass,'public.audit_log'::regclass)
    AND relowner='mycaresight_schema_owner'::regrole) <> 3 THEN
    RAISE EXCEPTION '048 requires ownership of its target tables.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public'
    AND policyname IN ('clients_048_patient_maintenance','clients_048_audit_maintenance')) THEN
    RAISE EXCEPTION '048 found unexpected maintenance policies.';
  END IF;
END
$guard$;

CREATE POLICY clients_048_patient_maintenance ON public.patients
  TO mycaresight_schema_owner USING (true) WITH CHECK (true);
CREATE POLICY clients_048_audit_maintenance ON public.audit_log
  FOR INSERT TO mycaresight_schema_owner WITH CHECK (true);
LOCK TABLE public.patients IN SHARE ROW EXCLUSIVE MODE;

DO $preflight$
BEGIN
  IF EXISTS (SELECT 1 FROM public.patients WHERE status IS NULL
    OR status NOT IN ('pending','in_progress','active','on_hold','inactive')) THEN
    RAISE EXCEPTION '048 found unsupported client statuses; review is required.';
  END IF;
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid='public.patients'::regclass
    AND contype='c' AND conkey=ARRAY[(SELECT attnum FROM pg_attribute
      WHERE attrelid='public.patients'::regclass AND attname='status')]::smallint[]) <> 1
    OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.patients'::regclass
      AND conname='patients_status_check' AND contype='c' AND convalidated
      AND pg_get_constraintdef(oid) LIKE '%active%' AND pg_get_constraintdef(oid) LIKE '%inactive%') THEN
    RAISE EXCEPTION '048 requires the verified client status baseline.';
  END IF;
END
$preflight$;

ALTER TABLE public.patients DROP CONSTRAINT patients_status_check;
WITH changed AS (
  UPDATE public.patients SET status='in_progress' WHERE status='pending' RETURNING id,agency_id
)
INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
  SELECT agency_id,'patients',id,'UPDATE',NULL::uuid,
    '{"operation":"migrate_client_intake_status","old_status":"pending","new_status":"in_progress"}'::jsonb FROM changed;
ALTER TABLE public.patients ALTER COLUMN status SET DEFAULT 'in_progress';
ALTER TABLE public.patients ALTER COLUMN status SET NOT NULL;
ALTER TABLE public.patients ADD CONSTRAINT patients_status_check
  CHECK (status IN ('in_progress','active','on_hold','inactive')) NOT VALID;
ALTER TABLE public.patients VALIDATE CONSTRAINT patients_status_check;
-- Supports agency/status filters and their stable created-at/id listing order.
CREATE INDEX patients_lifecycle_listing ON public.patients(agency_id,status,created_at DESC,id);
COMMENT ON COLUMN public.patients.status IS
  'Client lifecycle: in_progress, active, on_hold, inactive. New clients start in_progress.';

-- Existing notes are ordinary notes. No historical reason is invented or backfilled.
ALTER TABLE public.internal_notes ADD COLUMN is_status_reason boolean NOT NULL DEFAULT false;
ALTER TABLE public.internal_notes ADD CONSTRAINT internal_notes_status_reason_subject_check
  CHECK (NOT is_status_reason OR subject_type IS NOT DISTINCT FROM 'patient');
CREATE FUNCTION public.retain_client_status_reason() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $function$
BEGIN
  IF OLD.is_status_reason THEN
    RAISE EXCEPTION 'Client status reason notes are retained as history.' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$function$;
CREATE TRIGGER retain_client_status_reason BEFORE UPDATE OR DELETE ON public.internal_notes
  FOR EACH ROW EXECUTE FUNCTION public.retain_client_status_reason();
