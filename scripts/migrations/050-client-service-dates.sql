-- Managed migration 050; the runner owns transaction, verifier and ledger.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
  IF current_user<>'mycaresight_schema_owner'
    OR pg_has_role('mycaresight_app','mycaresight_schema_owner','MEMBER')
    OR pg_has_role('mycaresight_jobs','mycaresight_schema_owner','MEMBER') THEN
    RAISE EXCEPTION '050 requires isolated schema-owner execution.';
  END IF;
  IF (SELECT count(*) FROM pg_class WHERE oid IN ('public.patients'::regclass,
      'public.visit_time_entries'::regclass,'public.scheduled_visits'::regclass)
      AND relowner=current_user::regrole AND relrowsecurity AND relforcerowsecurity)<>3 THEN
    RAISE EXCEPTION '050 requires the owned, forced-RLS patient and visit baseline.';
  END IF;
END $guard$;

ALTER TABLE public.patients
  ADD COLUMN initial_assessment_date date,
  ADD COLUMN service_start_date date,
  ADD COLUMN service_end_date date;
COMMENT ON COLUMN public.patients.initial_assessment_date IS 'Optional agency-entered initial assessment date; independent of record creation.';
COMMENT ON COLUMN public.patients.service_start_date IS 'Optional manually recorded first service date. When blank, the application uses the earliest actual recorded visit in its visit time zone.';
COMMENT ON COLUMN public.patients.service_end_date IS 'Most recent service stop date recorded with On Hold/Inactive. Prior stops remain in permanent status notes; reactivation preserves this historical milestone.';
GRANT SELECT(initial_assessment_date,service_start_date,service_end_date),
  UPDATE(initial_assessment_date,service_start_date,service_end_date)
  ON public.patients TO mycaresight_app;
CREATE INDEX visit_time_entries_patient_first_service_idx ON public.visit_time_entries
  (agency_id,patient_id,(COALESCE(adjusted_start_time,clock_in_time)),id)
  WHERE COALESCE(adjusted_start_time,clock_in_time) IS NOT NULL;
-- Unknown historic dates deliberately remain NULL. Creation time is not service evidence.
