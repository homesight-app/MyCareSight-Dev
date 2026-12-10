SELECT
  current_user = 'mycaresight_schema_owner' AS isolated_owner,
  EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.auth_sessions'::regclass
    AND attname = 'idle_expires_at' AND atttypid = 'timestamptz'::regtype
    AND attnotnull AND atthasdef AND NOT attisdropped) AS persisted_idle_deadline,
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.auth_sessions'::regclass
    AND tgname = 'auth_session_idle_deadline' AND tgenabled = 'O'
    AND tgfoid = 'public.guard_session_idle_deadline()'::regprocedure
    AND NOT tgisinternal) AS compatibility_guard,
  NOT EXISTS (SELECT 1 FROM public.auth_sessions
    WHERE idle_expires_at IS NULL OR idle_expires_at > expires_at) AS bounded_deadlines,
  NOT has_function_privilege('mycaresight_app',
    'public.guard_session_idle_deadline()', 'EXECUTE') AS trigger_only_execution,
  (SELECT NOT prosecdef AND proconfig @> ARRAY['search_path=pg_catalog, public']
    FROM pg_proc WHERE oid = 'public.guard_session_idle_deadline()'::regprocedure) AS invoker_guard;
