-- Managed transaction, verifier and ledger are owned by the migration runner.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
  IF current_user<>'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL
    OR NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='public.agency_personnel_private'::regclass AND relrowsecurity AND relforcerowsecurity)
    OR to_regprocedure('public.skill_actor_is_agency_owner(uuid)') IS NULL THEN
    RAISE EXCEPTION '055 requires the isolated Neon owner and forced-RLS personnel baseline';
  END IF;
END $guard$;
ALTER TABLE public.agency_personnel_private
  ADD COLUMN job_title text CHECK(length(job_title)<=200),
  ADD COLUMN department text CHECK(length(department)<=200),
  ADD COLUMN work_location text CHECK(length(work_location)<=200),
  ADD COLUMN employment_reviewed_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_agency_key_staff_user_profile_id ON public.agency_key_staff(user_profile_id) WHERE user_profile_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_care_coordinators_user_id ON public.care_coordinators(user_id);
GRANT INSERT(job_title,department,work_location,employment_reviewed_at),
  UPDATE(job_title,department,work_location,employment_reviewed_at)
  ON public.agency_personnel_private TO mycaresight_app;

-- Legacy global employment fields are retained as review evidence, not another
-- writable personnel source. No dates or existing employment values are inferred.
CREATE FUNCTION public.protect_legacy_profile_employment() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $body$
BEGIN
  IF NEW.job_title IS DISTINCT FROM OLD.job_title OR NEW.department IS DISTINCT FROM OLD.department
    OR NEW.work_location IS DISTINCT FROM OLD.work_location OR NEW.start_date IS DISTINCT FROM OLD.start_date THEN
    RAISE EXCEPTION 'Employment changes require the agency personnel editor' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $body$;
REVOKE ALL ON FUNCTION public.protect_legacy_profile_employment() FROM PUBLIC,mycaresight_app,mycaresight_jobs;
CREATE TRIGGER user_profiles_protect_employment BEFORE UPDATE OF job_title,department,work_location,start_date
  ON public.user_profiles FOR EACH ROW EXECUTE FUNCTION public.protect_legacy_profile_employment();

CREATE FUNCTION public.protect_personnel_employment_fields() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $body$
BEGIN
  IF public.skill_actor_is_platform_admin() OR public.skill_actor_is_agency_owner(NEW.agency_id) THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.hire_date IS NOT NULL OR NEW.job_title IS NOT NULL OR NEW.department IS NOT NULL
      OR NEW.work_location IS NOT NULL OR NEW.employment_reviewed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Only an agency owner or platform administrator may set employment information' USING ERRCODE='42501';
    END IF;
  ELSIF NEW.hire_date IS DISTINCT FROM OLD.hire_date OR NEW.job_title IS DISTINCT FROM OLD.job_title
    OR NEW.department IS DISTINCT FROM OLD.department OR NEW.work_location IS DISTINCT FROM OLD.work_location
    OR NEW.employment_reviewed_at IS DISTINCT FROM OLD.employment_reviewed_at THEN
    RAISE EXCEPTION 'Only an agency owner or platform administrator may change employment information' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $body$;
REVOKE ALL ON FUNCTION public.protect_personnel_employment_fields() FROM PUBLIC,mycaresight_app,mycaresight_jobs;
CREATE TRIGGER protect_personnel_employment_fields_trigger BEFORE INSERT OR UPDATE ON public.agency_personnel_private
  FOR EACH ROW EXECUTE FUNCTION public.protect_personnel_employment_fields();
