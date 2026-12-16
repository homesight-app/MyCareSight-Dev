SELECT
  EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('public.agency_person_account_email_lookup') AND indisvalid) AS account_email_index,
  EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('public.agency_person_active_email_unique') AND indisunique AND indisvalid) AS contact_email_unique,
  EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('public.agency_person_active_account_unique') AND indisunique AND indisvalid) AS linked_contact_unique,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.agency_key_staff'::regclass AND tgname='agency_person_contact_email_guard' AND tgenabled='O') AS contact_guard,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.user_profiles'::regclass AND tgname='agency_person_account_email_guard' AND tgenabled='O') AS account_guard,
  EXISTS(SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('public.guard_agency_person_email()') AND NOT prosecdef
    AND proowner='mycaresight_schema_owner'::regrole AND proconfig @> ARRAY['search_path=pg_catalog, public']) AS invoker_guard,
  NOT has_function_privilege('public','public.guard_agency_person_email()','EXECUTE') AS trigger_only,
  NOT EXISTS(SELECT 1 FROM public.agency_key_staff WHERE status='active' AND nullif(btrim(email),'') IS NOT NULL
    GROUP BY agency_id,lower(btrim(email)) HAVING count(*)>1) AS no_active_duplicate_emails;
