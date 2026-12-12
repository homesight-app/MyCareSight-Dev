-- Add defense in depth without replacing server-side capability/record checks.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$ BEGIN
  IF current_user<>'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL
    OR to_regprocedure('public.skill_actor_can_manage_agency(uuid)') IS NULL
    OR to_regprocedure('public.scheduling_caregiver_can_read(uuid,uuid)') IS NULL
    OR to_regprocedure('public.plan_actor_is_platform_staff()') IS NULL
    OR to_regprocedure('public.skill_actor_is_caregiver(uuid,uuid)') IS NULL
    OR to_regprocedure('public.skill_actor_is_active()') IS NULL THEN
    RAISE EXCEPTION '062 requires the isolated Neon owner and existing actor authorization helpers';
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('mycaresight_app','mycaresight_jobs')
    AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolreplication))
    OR pg_has_role('mycaresight_app','mycaresight_schema_owner','MEMBER')
    OR pg_has_role('mycaresight_jobs','mycaresight_schema_owner','MEMBER') THEN
    RAISE EXCEPTION '062 requires isolated runtime roles';
  END IF;
  IF EXISTS(SELECT 1 FROM pg_policy WHERE polrelid IN ('public.patient_addresses'::regclass,
    'public.patients_representatives'::regclass,'public.patient_care_plan_tasks'::regclass,
    'public.caregiver_members'::regclass,'public.audit_log'::regclass)) THEN
    RAISE EXCEPTION '062 found unexpected existing child/audit policies; inspect before applying';
  END IF;
END $guard$;

-- INVOKER deliberately respects visit RLS; caregiver access requires a real
-- assigned visit and an active current account/membership, not a client role hint.
CREATE FUNCTION public.care_actor_can_read_client(target_agency uuid,target_patient uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
  SELECT public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(target_agency)
    OR EXISTS(SELECT 1 FROM public.scheduled_visits v WHERE v.agency_id=target_agency
      AND v.patient_id=target_patient AND public.scheduling_caregiver_can_read(v.agency_id,v.caregiver_member_id))
$body$;
REVOKE ALL ON FUNCTION public.care_actor_can_read_client(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.care_actor_can_read_client(uuid,uuid) TO mycaresight_app,mycaresight_schema_owner;

ALTER TABLE public.patient_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patient_addresses FORCE ROW LEVEL SECURITY;
CREATE POLICY care_addresses_owner ON public.patient_addresses TO mycaresight_schema_owner USING(true) WITH CHECK(true);
CREATE POLICY care_addresses_read ON public.patient_addresses FOR SELECT TO mycaresight_app
  USING(public.care_actor_can_read_client(agency_id,patient_id));
CREATE POLICY care_addresses_manage ON public.patient_addresses FOR ALL TO mycaresight_app
  USING(public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(agency_id))
  WITH CHECK(public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(agency_id));

ALTER TABLE public.patients_representatives ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patients_representatives FORCE ROW LEVEL SECURITY;
CREATE POLICY care_representatives_owner ON public.patients_representatives TO mycaresight_schema_owner USING(true) WITH CHECK(true);
CREATE POLICY care_representatives_read ON public.patients_representatives FOR SELECT TO mycaresight_app
  USING(EXISTS(SELECT 1 FROM public.patients p WHERE p.id=patient_id AND public.care_actor_can_read_client(p.agency_id,p.id)));
CREATE POLICY care_representatives_manage ON public.patients_representatives FOR ALL TO mycaresight_app
  USING(EXISTS(SELECT 1 FROM public.patients p WHERE p.id=patient_id
    AND (public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(p.agency_id))))
  WITH CHECK(EXISTS(SELECT 1 FROM public.patients p WHERE p.id=patient_id
    AND (public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(p.agency_id))));

ALTER TABLE public.patient_care_plan_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patient_care_plan_tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY care_plan_owner ON public.patient_care_plan_tasks TO mycaresight_schema_owner USING(true) WITH CHECK(true);
CREATE POLICY care_plan_read ON public.patient_care_plan_tasks FOR SELECT TO mycaresight_app
  USING(public.care_actor_can_read_client(agency_id,patient_id));
CREATE POLICY care_plan_manage ON public.patient_care_plan_tasks FOR ALL TO mycaresight_app
  USING(public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(agency_id))
  WITH CHECK(public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(agency_id));

-- The existing SECURITY DEFINER self helper reads this table as its isolated
-- owner. The owner policy prevents RLS recursion without granting owner to app.
ALTER TABLE public.caregiver_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.caregiver_members FORCE ROW LEVEL SECURITY;
CREATE POLICY care_members_owner ON public.caregiver_members TO mycaresight_schema_owner USING(true) WITH CHECK(true);
CREATE POLICY care_members_read ON public.caregiver_members FOR SELECT TO mycaresight_app
  USING(public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(agency_id)
    OR public.skill_actor_is_caregiver(agency_id,id));
CREATE POLICY care_members_manage ON public.caregiver_members FOR ALL TO mycaresight_app
  USING(public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(agency_id))
  WITH CHECK(public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(agency_id));
CREATE POLICY care_members_self_update ON public.caregiver_members FOR UPDATE TO mycaresight_app
  USING(public.skill_actor_is_caregiver(agency_id,id))
  WITH CHECK(user_id=NULLIF(current_setting('app.current_user_id',true),'')::uuid
    AND public.skill_actor_is_caregiver(agency_id,id));
CREATE POLICY care_members_worker_read ON public.caregiver_members FOR SELECT TO mycaresight_jobs
  USING(current_user='mycaresight_jobs');

-- Home-address editing and the existing canonical account-contact synchronizer
-- remain available. Contact mirrors must match user_profiles; status/employment,
-- credentials and documents retain their dedicated authorized writers.
CREATE FUNCTION public.protect_caregiver_self_update() RETURNS trigger LANGUAGE plpgsql
SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
DECLARE profile record;
BEGIN
  IF current_user='mycaresight_app'
    AND NOT (public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(OLD.agency_id)) THEN
    SELECT full_name,phone,email INTO profile FROM public.user_profiles WHERE id=OLD.user_id AND is_active=true;
    IF NOT FOUND OR (to_jsonb(NEW)-ARRAY['address','state','zip_code','updated_at','first_name','last_name','phone','email'])
        IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['address','state','zip_code','updated_at','first_name','last_name','phone','email'])
      OR (NEW.first_name IS DISTINCT FROM OLD.first_name AND NEW.first_name IS DISTINCT FROM split_part(profile.full_name,' ',1))
      OR (NEW.last_name IS DISTINCT FROM OLD.last_name AND NEW.last_name IS DISTINCT FROM
        CASE WHEN strpos(profile.full_name,' ')>0 THEN btrim(substr(profile.full_name,strpos(profile.full_name,' ')+1)) ELSE 'Unknown' END)
      OR (NEW.phone IS DISTINCT FROM OLD.phone AND NEW.phone IS DISTINCT FROM profile.phone)
      OR (NEW.email IS DISTINCT FROM OLD.email AND NEW.email IS DISTINCT FROM profile.email) THEN
      RAISE EXCEPTION 'Use the authorized account or personnel editor for this change' USING ERRCODE='42501';
    END IF;
  END IF;
  RETURN NEW;
END $body$;
REVOKE ALL ON FUNCTION public.protect_caregiver_self_update() FROM PUBLIC,mycaresight_app,mycaresight_jobs;
CREATE TRIGGER care_members_self_fields BEFORE UPDATE ON public.caregiver_members
  FOR EACH ROW EXECUTE FUNCTION public.protect_caregiver_self_update();

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY care_audit_owner_read ON public.audit_log FOR SELECT TO mycaresight_schema_owner USING(true);
CREATE POLICY care_audit_owner_insert ON public.audit_log FOR INSERT TO mycaresight_schema_owner WITH CHECK(true);
CREATE POLICY care_audit_read ON public.audit_log FOR SELECT TO mycaresight_app
  USING(public.plan_actor_is_platform_staff()
    OR (agency_id IS NOT NULL AND public.skill_actor_can_manage_agency(agency_id))
    OR (agency_id IS NULL AND performed_by_user_id=NULLIF(current_setting('app.current_user_id',true),'')::uuid
      AND public.skill_actor_is_active()));
-- Auth and durable workers also append audit events outside a portal actor
-- context. Preserve those existing INSERT grants/semantics; no UPDATE/DELETE.
CREATE POLICY care_audit_append ON public.audit_log FOR INSERT TO mycaresight_app,mycaresight_jobs WITH CHECK(true);

REVOKE ALL ON public.patient_addresses,public.patients_representatives,public.patient_care_plan_tasks,
  public.caregiver_members,public.audit_log FROM PUBLIC;
REVOKE TRUNCATE,TRIGGER ON public.patient_addresses,public.patients_representatives,
  public.patient_care_plan_tasks,public.caregiver_members FROM mycaresight_app,mycaresight_jobs;
