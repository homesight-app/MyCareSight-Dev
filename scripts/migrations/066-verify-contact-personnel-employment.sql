SELECT current_user='mycaresight_schema_owner' AS isolated_owner,
  (SELECT relowner='mycaresight_schema_owner'::regrole FROM pg_class WHERE oid='public.agency_key_staff'::regclass) AS contact_owned,
  (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='public.agency_personnel_private'::regclass) AS private_rls_retained,
  (SELECT count(*)=3 FROM information_schema.columns WHERE table_schema='public' AND table_name='agency_key_staff'
    AND column_name IN ('job_title','department','work_location') AND data_type='text' AND character_maximum_length IS NULL) AS employment_columns,
  has_column_privilege('mycaresight_app','public.agency_key_staff','job_title','SELECT')
    AND has_column_privilege('mycaresight_app','public.agency_key_staff','department','INSERT')
    AND has_column_privilege('mycaresight_app','public.agency_key_staff','work_location','UPDATE') AS runtime_columns,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.agency_key_staff'::regclass
    AND tgname='protect_contact_employment_fields_trigger' AND tgenabled='O') AS employment_guard,
  NOT has_function_privilege('public','public.protect_contact_employment_fields()','EXECUTE')
    AND NOT has_function_privilege('mycaresight_app','public.protect_contact_employment_fields()','EXECUTE') AS trigger_only_execution;
