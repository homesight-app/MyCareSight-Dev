-- Aggregate verification runs within the migration transaction, including FORCE RLS.
DO $guard$
BEGIN
  IF current_user <> 'mycaresight_schema_owner'
    OR (SELECT count(*) FROM pg_policies WHERE schemaname='public'
      AND policyname IN ('clients_048_patient_maintenance','clients_048_audit_maintenance')) <> 2 THEN
    RAISE EXCEPTION '048 verification requires its controlled transaction.';
  END IF;
END
$guard$;
CREATE TEMP TABLE clients_048_verification ON COMMIT DROP AS
SELECT
  (SELECT count(*) FROM public.patients WHERE status IS NULL
    OR status NOT IN ('in_progress','active','on_hold','inactive')) AS invalid_client_statuses,
  EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.patients'::regclass
    AND conname='patients_status_check' AND convalidated
    AND pg_get_constraintdef(oid) LIKE '%in_progress%' AND pg_get_constraintdef(oid) LIKE '%on_hold%'
    AND pg_get_constraintdef(oid) NOT LIKE '%pending%') AS lifecycle_constraint_valid,
  EXISTS (SELECT 1 FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum
    WHERE d.adrelid='public.patients'::regclass AND a.attname='status'
    AND a.attnotnull AND pg_get_expr(d.adbin,d.adrelid) IN ('''in_progress''::text','''in_progress''::character varying')) AS creation_default_valid,
  EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='public.internal_notes'::regclass
    AND attname='is_status_reason' AND atttypid='boolean'::regtype AND attnotnull) AS reason_marker_valid,
  EXISTS (SELECT 1 FROM pg_index WHERE indrelid='public.patients'::regclass
    AND indexrelid='public.patients_lifecycle_listing'::regclass AND indisvalid AND indisready
    AND indnkeyatts=4) AS lifecycle_listing_index_valid,
  EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.internal_notes'::regclass
    AND conname='internal_notes_status_reason_subject_check' AND convalidated) AS reason_scope_valid,
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.internal_notes'::regclass
    AND tgname='retain_client_status_reason' AND tgenabled='O' AND NOT tgisinternal
    AND tgfoid='public.retain_client_status_reason()'::regprocedure) AS history_retention_enabled;

DROP POLICY clients_048_patient_maintenance ON public.patients;
DROP POLICY clients_048_audit_maintenance ON public.audit_log;
SELECT verification.*,
  NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public'
    AND policyname IN ('clients_048_patient_maintenance','clients_048_audit_maintenance')) AS maintenance_policies_removed,
  NOT pg_has_role('mycaresight_app','mycaresight_schema_owner','MEMBER')
    AND NOT pg_has_role('mycaresight_jobs','mycaresight_schema_owner','MEMBER') AS runtime_role_isolation_ok
FROM pg_temp.clients_048_verification verification;
