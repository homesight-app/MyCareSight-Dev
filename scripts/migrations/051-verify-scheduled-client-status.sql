SELECT
  current_user='mycaresight_schema_owner' AS isolated_execution_role,
  NOT pg_has_role('mycaresight_app','mycaresight_schema_owner','MEMBER')
    AND NOT pg_has_role('mycaresight_jobs','mycaresight_schema_owner','MEMBER') AS runtime_role_isolation,
  EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mycaresight_jobs' AND rolcanlogin AND NOT rolsuper
    AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication AND NOT rolinherit) AS restricted_jobs_login,
  (SELECT count(*)=2 FROM pg_class WHERE oid IN ('public.patients'::regclass,'public.internal_notes'::regclass)
    AND relrowsecurity AND relforcerowsecurity) AS patient_note_forced_rls_retained,
  EXISTS(SELECT 1 FROM pg_class audit JOIN pg_temp.client_status_051_audit_baseline baseline ON baseline.table_oid=audit.oid
    WHERE audit.oid='public.audit_log'::regclass AND audit.relowner=baseline.relowner
      AND audit.relrowsecurity=baseline.relrowsecurity AND audit.relforcerowsecurity=baseline.relforcerowsecurity) AS audit_security_baseline_preserved,
  (SELECT count(*)=2 FROM pg_class WHERE oid IN ('public.patient_status_schedules'::regclass,'public.client_status_worker_health'::regclass)
    AND relowner='mycaresight_schema_owner'::regrole AND relrowsecurity AND relforcerowsecurity) AS new_tables_forced_rls,
  (SELECT prosecdef AND proowner='mycaresight_schema_owner'::regrole
    AND EXISTS(SELECT 1 FROM unnest(proconfig) setting WHERE setting LIKE 'search_path=pg_catalog,%public%')
    FROM pg_proc WHERE oid='public.apply_due_client_status_schedules(integer)'::regprocedure) AS bounded_definer_owned,
  has_function_privilege('mycaresight_jobs','public.apply_due_client_status_schedules(integer)','EXECUTE')
    AND NOT has_function_privilege('mycaresight_app','public.apply_due_client_status_schedules(integer)','EXECUTE')
    AND NOT EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) acl
      WHERE p.oid='public.apply_due_client_status_schedules(integer)'::regprocedure AND acl.grantee=0 AND acl.privilege_type='EXECUTE') AS worker_execute_only,
  NOT has_table_privilege('mycaresight_jobs','public.patient_status_schedules','SELECT,INSERT,UPDATE,DELETE')
    AND NOT has_table_privilege('mycaresight_jobs','public.client_status_worker_health','SELECT,INSERT,UPDATE,DELETE')
    AND NOT has_column_privilege('mycaresight_jobs','public.patients','status','UPDATE')
    AND NOT has_column_privilege('mycaresight_jobs','public.patients','service_end_date','UPDATE') AS no_direct_job_mutation_grants,
  has_table_privilege('mycaresight_app','public.patient_status_schedules','SELECT')
    AND NOT has_table_privilege('mycaresight_app','public.patient_status_schedules','UPDATE,DELETE')
    AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['agency_id','patient_id','requested_by','expected_status','expected_end_date',
      'target_status','end_date','time_zone','reason_note_id','effective_at']) col
      WHERE has_column_privilege('mycaresight_app','public.patient_status_schedules',col,'UPDATE')) AS app_schedule_fields_immutable,
  has_table_privilege('mycaresight_app','public.client_status_worker_health','SELECT')
    AND NOT has_table_privilege('mycaresight_app','public.client_status_worker_health','INSERT,UPDATE,DELETE') AS health_read_only,
  (SELECT NOT prosecdef FROM pg_proc WHERE oid='public.client_first_recorded_service_date(uuid,uuid)'::regprocedure)
    AND has_function_privilege('mycaresight_app','public.client_first_recorded_service_date(uuid,uuid)','EXECUTE') AS first_service_invoker,
  (SELECT count(*)=17 FROM pg_policies WHERE schemaname='public' AND policyname IN (
    'client_schedule_app_read','client_schedule_app_insert','client_schedule_app_cancel','client_schedule_worker_owner',
    'client_status_health_read','client_status_health_owner','client_status_due_patient_read','client_status_due_patient_update',
    'client_status_requester_read','client_status_membership_read','client_status_agency_read','client_status_plan_read',
    'client_status_catalog_read','client_status_visit_read','client_status_time_read','client_status_note_owner','client_status_audit_owner')) AS explicit_worker_policies_present,
  EXISTS(SELECT 1 FROM pg_index WHERE indexrelid='public.patient_status_one_open_schedule'::regclass AND indisunique AND indisvalid AND indpred IS NOT NULL)
    AND EXISTS(SELECT 1 FROM pg_index WHERE indexrelid='public.patient_status_due_schedule'::regclass AND indisvalid AND indpred IS NOT NULL) AS schedule_indexes_valid;
