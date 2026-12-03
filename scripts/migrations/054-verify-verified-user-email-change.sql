SELECT current_user='mycaresight_schema_owner' AS isolated_execution_role,
  EXISTS(SELECT 1 FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner
    WHERE c.oid='public.user_email_change_requests'::regclass AND r.rolname='mycaresight_schema_owner') AS storage_owned,
  has_table_privilege('mycaresight_app','public.user_email_change_requests','SELECT')
    AND has_table_privilege('mycaresight_app','public.user_email_change_requests','INSERT') AS runtime_access,
  has_column_privilege('mycaresight_app','public.user_email_change_requests','used_at','UPDATE') AS consume_access,
  NOT has_table_privilege('mycaresight_app','public.user_email_change_requests','UPDATE,DELETE')
    AND NOT has_column_privilege('mycaresight_app','public.user_email_change_requests','requested_email','UPDATE') AS immutable_request,
  NOT has_table_privilege('public','public.user_email_change_requests','SELECT,INSERT,UPDATE,DELETE')
    AND NOT has_table_privilege('mycaresight_jobs','public.user_email_change_requests','SELECT,INSERT,UPDATE,DELETE') AS storage_private,
  EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.auth_rate_limit_events'::regclass
    AND conname='auth_rate_limit_events_scope_check' AND pg_get_constraintdef(oid) LIKE '%email_change_confirm%') AS rate_limit_scopes,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.user_profiles'::regclass
    AND tgname='user_profiles_cancel_email_changes' AND NOT tgisinternal AND tgenabled='O')
    AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.user_agency_roles'::regclass
    AND tgname='memberships_cancel_email_changes' AND NOT tgisinternal AND tgenabled='O') AS stale_requests_cancelled,
  NOT has_function_privilege('public','public.cancel_email_changes_after_security_change()','EXECUTE')
    AND NOT has_function_privilege('mycaresight_app','public.cancel_email_changes_after_security_change()','EXECUTE') AS trigger_only_execution,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.user_profiles'::regclass
    AND tgname='user_profiles_revoke_auth_sessions' AND NOT tgisinternal AND tgenabled='O') AS session_revocation_retained;
