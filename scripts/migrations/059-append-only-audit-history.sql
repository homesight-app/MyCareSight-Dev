-- Restrict runtime mutation without changing audit INSERT/SELECT or tenant policies.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, public;

DO $guard$
DECLARE runtime_role text;
BEGIN
  IF current_user <> 'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL
    OR (SELECT relowner <> current_user::regrole FROM pg_class WHERE oid = 'public.audit_log'::regclass) THEN
    RAISE EXCEPTION '059 requires the isolated owner of public.audit_log';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mycaresight_app') THEN
    RAISE EXCEPTION '059 requires the application runtime role';
  END IF;
  FOREACH runtime_role IN ARRAY ARRAY['mycaresight_app', 'mycaresight_jobs'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = runtime_role) THEN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = runtime_role
        AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolreplication))
        OR pg_has_role(runtime_role, current_user, 'MEMBER') THEN
        RAISE EXCEPTION '059 requires isolated restricted runtime roles';
      END IF;
    END IF;
  END LOOP;
  IF NOT has_table_privilege('mycaresight_app', 'public.audit_log', 'SELECT')
    OR NOT has_table_privilege('mycaresight_app', 'public.audit_log', 'INSERT') THEN
    RAISE EXCEPTION '059 requires existing audit read and insert grants';
  END IF;
END;
$guard$;

CREATE FUNCTION public.reject_audit_history_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $function$
BEGIN
  RAISE EXCEPTION 'Audit history is append-only' USING ERRCODE = '55000';
END;
$function$;
REVOKE ALL ON FUNCTION public.reject_audit_history_mutation() FROM PUBLIC, mycaresight_app;
CREATE TRIGGER audit_history_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_audit_history_mutation();
ALTER TABLE public.audit_log ENABLE ALWAYS TRIGGER audit_history_append_only;

DO $revoke$
DECLARE runtime_role text; column_list text;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO column_list
    FROM pg_attribute WHERE attrelid = 'public.audit_log'::regclass AND attnum > 0 AND NOT attisdropped;
  REVOKE UPDATE, DELETE, TRUNCATE, TRIGGER ON TABLE public.audit_log FROM PUBLIC;
  EXECUTE format('REVOKE UPDATE (%s) ON TABLE public.audit_log FROM PUBLIC', column_list);
  FOREACH runtime_role IN ARRAY ARRAY['mycaresight_app', 'mycaresight_jobs'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = runtime_role) THEN
      EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE, TRIGGER ON TABLE public.audit_log FROM %I', runtime_role);
      EXECUTE format('REVOKE UPDATE (%s) ON TABLE public.audit_log FROM %I', column_list, runtime_role);
      EXECUTE format('REVOKE ALL ON FUNCTION public.reject_audit_history_mutation() FROM %I', runtime_role);
      -- Do not silently miss privileges inherited from an unexpected role.
      IF has_any_column_privilege(runtime_role, 'public.audit_log', 'UPDATE')
        OR has_table_privilege(runtime_role, 'public.audit_log', 'DELETE,TRUNCATE,TRIGGER')
        OR has_function_privilege(runtime_role, 'public.reject_audit_history_mutation()', 'EXECUTE') THEN
        RAISE EXCEPTION '059 could not isolate runtime audit privileges; inspect inherited grants';
      END IF;
    END IF;
  END LOOP;
END;
$revoke$;
