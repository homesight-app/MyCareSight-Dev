SELECT
  current_user='mycaresight_schema_owner' AS isolated_execution_role,
  NOT pg_has_role('mycaresight_app','mycaresight_schema_owner','MEMBER')
    AND NOT pg_has_role('mycaresight_jobs','mycaresight_schema_owner','MEMBER') AS runtime_role_isolation,
  (SELECT NOT prosecdef AND proowner='mycaresight_schema_owner'::regrole
    AND position('scheduled processing is retired' in prosrc)>0
    FROM pg_proc WHERE oid='public.apply_due_client_status_schedules(integer)'::regprocedure) AS processor_retired,
  NOT has_function_privilege('mycaresight_jobs','public.apply_due_client_status_schedules(integer)','EXECUTE')
    AND NOT has_function_privilege('mycaresight_app','public.apply_due_client_status_schedules(integer)','EXECUTE')
    AND NOT EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) acl
      WHERE p.oid='public.apply_due_client_status_schedules(integer)'::regprocedure AND acl.grantee=0 AND acl.privilege_type='EXECUTE') AS processing_access_revoked,
  NOT has_table_privilege('mycaresight_app','public.patient_status_schedules','INSERT')
    AND NOT has_any_column_privilege('mycaresight_app','public.patient_status_schedules','INSERT') AS plan_creation_retired,
  NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND policyname IN (
    'client_schedule_worker_owner','client_status_health_owner','client_status_due_patient_read','client_status_due_patient_update',
    'client_status_requester_read','client_status_membership_read','client_status_agency_read','client_status_plan_read',
    'client_status_catalog_read','client_status_visit_read','client_status_time_read','client_status_note_owner','client_status_audit_owner')) AS worker_owner_policies_retired,
  EXISTS(SELECT 1 FROM pg_class WHERE oid='public.patient_status_schedules'::regclass
    AND relowner='mycaresight_schema_owner'::regrole AND relrowsecurity AND relforcerowsecurity) AS retained_plans_protected,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.internal_notes'::regclass
    AND tgname='retain_client_status_reason' AND tgenabled='O' AND NOT tgisinternal) AS reason_history_retained,
  has_function_privilege('mycaresight_app','public.client_first_recorded_service_date(uuid,uuid)','EXECUTE') AS first_service_lookup_retained;
