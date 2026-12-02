SELECT
  current_user='mycaresight_schema_owner' AS isolated_execution_role,
  NOT pg_has_role('mycaresight_app','mycaresight_schema_owner','MEMBER')
    AND NOT pg_has_role('mycaresight_jobs','mycaresight_schema_owner','MEMBER') AS runtime_role_isolation,
  (SELECT count(*)=3 FROM information_schema.columns WHERE table_schema='public' AND table_name='patients'
    AND column_name IN ('initial_assessment_date','service_start_date','service_end_date')
    AND data_type='date' AND is_nullable='YES' AND column_default IS NULL) AS optional_date_columns_valid,
  (SELECT bool_and(has_column_privilege('mycaresight_app','public.patients',col,'SELECT')
    AND has_column_privilege('mycaresight_app','public.patients',col,'UPDATE'))
    FROM unnest(ARRAY['initial_assessment_date','service_start_date','service_end_date']) col) AS date_access_granted,
  (SELECT count(*)=3 FROM pg_class WHERE oid IN ('public.patients'::regclass,
    'public.visit_time_entries'::regclass,'public.scheduled_visits'::regclass)
    AND relowner='mycaresight_schema_owner'::regrole AND relrowsecurity AND relforcerowsecurity) AS forced_rls_retained,
  EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('public.visit_time_entries_patient_first_service_idx')
    AND indrelid='public.visit_time_entries'::regclass AND indisvalid AND indisready AND indpred IS NOT NULL
    AND pg_get_indexdef(indexrelid) LIKE '%agency_id, patient_id%'
    AND pg_get_indexdef(indexrelid) LIKE '%COALESCE(adjusted_start_time, clock_in_time)%') AS first_service_lookup_index_valid;
