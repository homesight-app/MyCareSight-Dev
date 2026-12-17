-- The managed runner owns the transaction, verifier and ledger receipt.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
  IF current_user<>'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL
    OR NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='public.agency_key_staff'::regclass
      AND relowner='mycaresight_schema_owner'::regrole)
    OR to_regprocedure('public.skill_actor_is_agency_owner(uuid)') IS NULL
    OR NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='public.agency_personnel_private'::regclass
      AND relrowsecurity AND relforcerowsecurity) THEN
    RAISE EXCEPTION '066 requires the isolated Neon owner and personnel security baseline';
  END IF;
END $guard$;

-- Existing contact DOB, identifier and address columns stay authoritative before
-- provisioning. No profile, account or private-data backfill is created here.
ALTER TABLE public.agency_key_staff
  ADD COLUMN job_title text CHECK(length(job_title)<=200),
  ADD COLUMN department text CHECK(length(department)<=200),
  ADD COLUMN work_location text CHECK(length(work_location)<=200);
GRANT SELECT(job_title,department,work_location),
  INSERT(job_title,department,work_location),UPDATE(job_title,department,work_location)
  ON public.agency_key_staff TO mycaresight_app;

CREATE FUNCTION public.protect_contact_employment_fields() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $body$
BEGIN
  IF public.skill_actor_is_platform_admin() OR public.skill_actor_is_agency_owner(NEW.agency_id) THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.job_title IS NOT NULL OR NEW.department IS NOT NULL OR NEW.work_location IS NOT NULL THEN
      RAISE EXCEPTION 'Contact employment changes require agency administration' USING ERRCODE='42501';
    END IF;
  ELSIF NEW.job_title IS DISTINCT FROM OLD.job_title OR NEW.department IS DISTINCT FROM OLD.department
    OR NEW.work_location IS DISTINCT FROM OLD.work_location THEN
    RAISE EXCEPTION 'Contact employment changes require agency administration' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $body$;
REVOKE ALL ON FUNCTION public.protect_contact_employment_fields() FROM PUBLIC,mycaresight_app,mycaresight_jobs;
CREATE TRIGGER protect_contact_employment_fields_trigger BEFORE INSERT OR UPDATE ON public.agency_key_staff
  FOR EACH ROW EXECUTE FUNCTION public.protect_contact_employment_fields();
COMMENT ON COLUMN public.agency_key_staff.job_title IS 'Person employment before login provisioning; credentialed personnel use agency_personnel_private.';
