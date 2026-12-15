SELECT
  EXISTS(SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('public.change_person_credential(uuid,uuid,uuid,uuid,text,text,text,text)')
    AND NOT prosecdef AND proowner='mycaresight_schema_owner'::regrole
    AND proconfig @> ARRAY['search_path=pg_catalog, public']) AS isolated_invoker,
  NOT has_function_privilege('public','public.change_person_credential(uuid,uuid,uuid,uuid,text,text,text,text)','EXECUTE') AS private_execution,
  has_function_privilege('mycaresight_app','public.change_person_credential(uuid,uuid,uuid,uuid,text,text,text,text)','EXECUTE') AS runtime_execution,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.user_profiles'::regclass
    AND tgname='user_profiles_revoke_auth_sessions' AND tgenabled='O') AS session_guard_retained,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.agency_admins'::regclass
    AND tgname='agency_admins_sync_role' AND tgenabled='O') AS administrator_sync_retained,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.care_coordinators'::regclass
    AND tgname='care_coordinators_sync_role' AND tgenabled='O') AS coordinator_sync_retained;
