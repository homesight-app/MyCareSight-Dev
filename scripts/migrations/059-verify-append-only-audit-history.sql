SELECT
  current_user = 'mycaresight_schema_owner'
    AND (SELECT relowner = current_user::regrole FROM pg_class WHERE oid = 'public.audit_log'::regclass) AS isolated_owner,
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.audit_log'::regclass
    AND tgname = 'audit_history_append_only' AND tgenabled = 'A' AND tgtype = 58
    AND tgfoid = 'public.reject_audit_history_mutation()'::regprocedure AND NOT tgisinternal) AS immutable_history_guard,
  (SELECT NOT prosecdef AND proconfig @> ARRAY['search_path=pg_catalog, public']
    FROM pg_proc WHERE oid = 'public.reject_audit_history_mutation()'::regprocedure) AS invoker_guard,
  has_table_privilege('mycaresight_app', 'public.audit_log', 'SELECT')
    AND has_table_privilege('mycaresight_app', 'public.audit_log', 'INSERT') AS application_reads_and_inserts_retained,
  NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('mycaresight_app', 'mycaresight_jobs') AND (
    rolsuper OR rolbypassrls OR rolcreaterole OR rolreplication
    OR pg_has_role(rolname, 'mycaresight_schema_owner', 'MEMBER')
    OR has_any_column_privilege(rolname, 'public.audit_log', 'UPDATE')
    OR has_table_privilege(rolname, 'public.audit_log', 'DELETE,TRUNCATE,TRIGGER')
  )) AS restricted_runtime_roles,
  NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('mycaresight_app', 'mycaresight_jobs')
    AND has_function_privilege(rolname, 'public.reject_audit_history_mutation()', 'EXECUTE')) AS trigger_only_execution;
