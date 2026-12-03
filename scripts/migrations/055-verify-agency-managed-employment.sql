SELECT current_user='mycaresight_schema_owner' AS isolated_owner,
  (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='public.agency_personnel_private'::regclass) AS forced_rls,
  (SELECT count(*)=4 FROM information_schema.columns WHERE table_schema='public' AND table_name='agency_personnel_private'
    AND column_name IN ('job_title','department','work_location','employment_reviewed_at')) AS employment_columns,
  has_column_privilege('mycaresight_app','public.agency_personnel_private','job_title','INSERT')
    AND has_column_privilege('mycaresight_app','public.agency_personnel_private','employment_reviewed_at','UPDATE') AS runtime_columns,
  NOT has_table_privilege('mycaresight_app','public.agency_personnel_private','DELETE') AS no_runtime_delete,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.agency_personnel_private'::regclass AND tgname='protect_personnel_sensitive_fields_trigger' AND tgenabled='O') AS sensitive_guard_retained,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.agency_personnel_private'::regclass AND tgname='protect_personnel_employment_fields_trigger' AND tgenabled='O') AS employment_guard,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.user_profiles'::regclass AND tgname='user_profiles_protect_employment' AND tgenabled='O') AS legacy_guard,
  NOT has_function_privilege('public','public.protect_personnel_employment_fields()','EXECUTE')
    AND NOT has_function_privilege('mycaresight_app','public.protect_personnel_employment_fields()','EXECUTE') AS trigger_only_execution;
