-- Managed migration 051. No runtime role becomes an owner or bypasses forced RLS.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
  IF current_user<>'mycaresight_schema_owner'
    OR pg_has_role('mycaresight_app','mycaresight_schema_owner','MEMBER')
    OR pg_has_role('mycaresight_jobs','mycaresight_schema_owner','MEMBER') THEN
    RAISE EXCEPTION '051 requires isolated schema-owner execution.';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mycaresight_jobs' AND rolcanlogin AND NOT rolsuper
    AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication AND NOT rolinherit) THEN
    RAISE EXCEPTION '051 requires the restricted NOINHERIT jobs login.';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='public.patients'::regclass AND relrowsecurity AND relforcerowsecurity) THEN
    RAISE EXCEPTION '051 requires forced RLS on public.patients.';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='public.internal_notes'::regclass AND relrowsecurity AND relforcerowsecurity) THEN
    RAISE EXCEPTION '051 requires forced RLS on public.internal_notes.';
  END IF;
  IF (SELECT count(*) FROM pg_class WHERE oid IN ('public.patients'::regclass,
    'public.internal_notes'::regclass,'public.audit_log'::regclass,'public.user_profiles'::regclass,
    'public.user_agency_roles'::regclass,'public.agencies'::regclass,
    'public.visit_time_entries'::regclass,'public.scheduled_visits'::regclass,
    'public.plan_capabilities'::regclass,'public.capability_catalog'::regclass)
    AND relowner=current_user::regrole)<>10 THEN
    RAISE EXCEPTION '051 requires the owned application baseline.';
  END IF;
END $guard$;

-- Audit RLS differs between approved environment baselines. Preserve its flags
-- exactly; broader audit-table hardening is a separate reviewed migration.
CREATE TEMP TABLE client_status_051_audit_baseline ON COMMIT DROP AS
  SELECT oid AS table_oid,relowner,relrowsecurity,relforcerowsecurity
  FROM pg_class WHERE oid='public.audit_log'::regclass;

-- BEGIN SHARED FIRST SERVICE FUNCTION (also used by synthetic schema fixtures)
CREATE FUNCTION public.client_first_recorded_service_date(p_patient_id uuid,p_agency_id uuid)
RETURNS date LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $first_service$
  SELECT (COALESCE(entry.adjusted_start_time,entry.clock_in_time) AT TIME ZONE visit.visit_timezone)::date
  FROM public.visit_time_entries entry JOIN public.scheduled_visits visit ON visit.id=entry.scheduled_visit_id
    AND visit.agency_id=entry.agency_id AND visit.patient_id=entry.patient_id
  WHERE entry.agency_id=p_agency_id AND entry.patient_id=p_patient_id
    AND COALESCE(entry.adjusted_start_time,entry.clock_in_time) IS NOT NULL
    AND visit.status IN ('in_progress','completed')
  ORDER BY COALESCE(entry.adjusted_start_time,entry.clock_in_time),entry.id LIMIT 1
$first_service$;
REVOKE ALL ON FUNCTION public.client_first_recorded_service_date(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.client_first_recorded_service_date(uuid,uuid) TO mycaresight_app;
-- END SHARED FIRST SERVICE FUNCTION

CREATE TABLE public.patient_status_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  requested_by uuid NOT NULL REFERENCES public.user_profiles(id),
  request_id uuid NOT NULL UNIQUE,
  expected_status text NOT NULL CHECK(expected_status IN ('in_progress','active','on_hold','inactive')),
  expected_end_date date,
  target_status text NOT NULL CHECK(target_status IN ('on_hold','inactive')),
  end_date date NOT NULL,
  time_zone text NOT NULL,
  effective_at timestamptz GENERATED ALWAYS AS (end_date::timestamp AT TIME ZONE time_zone) STORED,
  reason_note_id uuid NOT NULL REFERENCES public.internal_notes(id),
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','applied','cancelled','blocked','stale')),
  result_code text CHECK(result_code IN ('REQUESTER_UNAUTHORIZED','CAPABILITY_UNAVAILABLE','CLIENT_CHANGED','START_AFTER_END')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz
);
CREATE UNIQUE INDEX patient_status_one_open_schedule ON public.patient_status_schedules(agency_id,patient_id)
  WHERE state IN ('pending','blocked','stale');
CREATE INDEX patient_status_due_schedule ON public.patient_status_schedules(effective_at,id) WHERE state='pending';
ALTER TABLE public.patient_status_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patient_status_schedules FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.patient_status_schedules FROM PUBLIC,mycaresight_app,mycaresight_jobs;
GRANT SELECT ON public.patient_status_schedules TO mycaresight_app;
GRANT INSERT(agency_id,patient_id,requested_by,request_id,expected_status,expected_end_date,target_status,end_date,time_zone,reason_note_id)
  ON public.patient_status_schedules TO mycaresight_app;
GRANT UPDATE(state,finished_at) ON public.patient_status_schedules TO mycaresight_app;
CREATE POLICY client_schedule_app_read ON public.patient_status_schedules FOR SELECT TO mycaresight_app
  USING(public.skill_actor_can_manage_agency(agency_id));
CREATE POLICY client_schedule_app_insert ON public.patient_status_schedules FOR INSERT TO mycaresight_app
  WITH CHECK(public.skill_actor_can_manage_agency(agency_id) AND state='pending'
    AND requested_by=nullif(current_setting('app.current_user_id',true),'')::uuid
    AND effective_at>clock_timestamp()
    AND EXISTS(SELECT 1 FROM public.patients p WHERE p.id=patient_id AND p.agency_id=patient_status_schedules.agency_id)
    AND EXISTS(SELECT 1 FROM public.internal_notes n WHERE n.id=reason_note_id AND n.agency_id=patient_status_schedules.agency_id
      AND n.subject_type='patient' AND n.subject_id=patient_id AND n.is_status_reason));
CREATE POLICY client_schedule_app_cancel ON public.patient_status_schedules FOR UPDATE TO mycaresight_app
  USING(public.skill_actor_can_manage_agency(agency_id) AND state IN ('pending','blocked','stale'))
  WITH CHECK(public.skill_actor_can_manage_agency(agency_id) AND state='cancelled' AND finished_at IS NOT NULL);

CREATE TABLE public.client_status_worker_health(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),last_seen_at timestamptz NOT NULL);
ALTER TABLE public.client_status_worker_health ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_status_worker_health FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_status_worker_health FROM PUBLIC,mycaresight_app,mycaresight_jobs;
GRANT SELECT ON public.client_status_worker_health TO mycaresight_app;
CREATE POLICY client_status_health_read ON public.client_status_worker_health FOR SELECT TO mycaresight_app USING(true);

-- Only a jobs-authenticated, fixed-body SECURITY DEFINER function can use these
-- owner policies. SET ROLE by a migrator does not change session_user to jobs.
CREATE POLICY client_schedule_worker_owner ON public.patient_status_schedules TO mycaresight_schema_owner
  USING(session_user='mycaresight_jobs') WITH CHECK(session_user='mycaresight_jobs');
CREATE POLICY client_status_health_owner ON public.client_status_worker_health TO mycaresight_schema_owner
  USING(session_user='mycaresight_jobs') WITH CHECK(session_user='mycaresight_jobs');
CREATE POLICY client_status_due_patient_read ON public.patients FOR SELECT TO mycaresight_schema_owner
  USING(session_user='mycaresight_jobs' AND EXISTS(SELECT 1 FROM public.patient_status_schedules s
    WHERE s.patient_id=patients.id AND s.agency_id=patients.agency_id AND s.state='pending' AND s.effective_at<=clock_timestamp()));
CREATE POLICY client_status_due_patient_update ON public.patients FOR UPDATE TO mycaresight_schema_owner
  USING(session_user='mycaresight_jobs' AND EXISTS(SELECT 1 FROM public.patient_status_schedules s
    WHERE s.patient_id=patients.id AND s.agency_id=patients.agency_id AND s.state='pending' AND s.effective_at<=clock_timestamp()))
  WITH CHECK(session_user='mycaresight_jobs' AND EXISTS(SELECT 1 FROM public.patient_status_schedules s
    WHERE s.id=nullif(current_setting('app.client_status_schedule_id',true),'')::uuid
      AND s.patient_id=patients.id AND s.agency_id=patients.agency_id AND s.state='pending'
      AND s.target_status=patients.status AND s.end_date IS NOT DISTINCT FROM patients.service_end_date));
CREATE POLICY client_status_requester_read ON public.user_profiles FOR SELECT TO mycaresight_schema_owner
  USING(session_user='mycaresight_jobs' AND id=nullif(current_setting('app.current_user_id',true),'')::uuid);
CREATE POLICY client_status_membership_read ON public.user_agency_roles FOR SELECT TO mycaresight_schema_owner
  USING(session_user='mycaresight_jobs' AND user_id=nullif(current_setting('app.current_user_id',true),'')::uuid
    AND agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid);
CREATE POLICY client_status_agency_read ON public.agencies FOR SELECT TO mycaresight_schema_owner
  USING(session_user='mycaresight_jobs' AND id=nullif(current_setting('app.current_agency_id',true),'')::uuid);
CREATE POLICY client_status_plan_read ON public.plan_capabilities FOR SELECT TO mycaresight_schema_owner
  USING(session_user='mycaresight_jobs' AND capability_key='client_management'
    AND EXISTS(SELECT 1 FROM public.agencies a WHERE a.id=nullif(current_setting('app.current_agency_id',true),'')::uuid AND a.plan_id=plan_capabilities.plan_id));
CREATE POLICY client_status_catalog_read ON public.capability_catalog FOR SELECT TO mycaresight_schema_owner
  USING(session_user='mycaresight_jobs' AND key='client_management');
CREATE POLICY client_status_visit_read ON public.scheduled_visits FOR SELECT TO mycaresight_schema_owner
  USING(session_user='mycaresight_jobs' AND agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid
    AND patient_id=nullif(current_setting('app.client_status_patient_id',true),'')::uuid);
CREATE POLICY client_status_time_read ON public.visit_time_entries FOR SELECT TO mycaresight_schema_owner
  USING(session_user='mycaresight_jobs' AND agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid
    AND patient_id=nullif(current_setting('app.client_status_patient_id',true),'')::uuid);
CREATE POLICY client_status_note_owner ON public.internal_notes TO mycaresight_schema_owner
  USING(session_user='mycaresight_jobs' AND is_status_reason AND subject_type='patient'
    AND agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid
    AND subject_id=nullif(current_setting('app.client_status_patient_id',true),'')::uuid)
  WITH CHECK(session_user='mycaresight_jobs' AND is_status_reason AND subject_type='patient'
    AND agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid
    AND subject_id=nullif(current_setting('app.client_status_patient_id',true),'')::uuid
    AND created_by=nullif(current_setting('app.current_user_id',true),'')::uuid);
CREATE POLICY client_status_audit_owner ON public.audit_log FOR INSERT TO mycaresight_schema_owner
  WITH CHECK(session_user='mycaresight_jobs' AND agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid
    AND performed_by_user_id=nullif(current_setting('app.current_user_id',true),'')::uuid
    AND table_name IN ('patients','internal_notes') AND action IN ('UPDATE','INSERT')
    AND details->>'operation' IN ('apply_scheduled_client_status','apply_scheduled_client_status_note')
    AND details->>'schedule_id'=current_setting('app.client_status_schedule_id',true));

CREATE FUNCTION public.apply_due_client_status_schedules(p_limit integer DEFAULT 100)
RETURNS TABLE(examined_count integer,applied_count integer,skipped_count integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $apply$
DECLARE
  item record; plan public.patient_status_schedules%ROWTYPE; valid_actor boolean; entitled boolean;
  start_date date; note_id uuid; previous_context text[];
BEGIN
  IF session_user<>'mycaresight_jobs' OR current_user<>'mycaresight_schema_owner' OR p_limit IS NULL OR p_limit<1 OR p_limit>100 THEN
    RAISE EXCEPTION 'Scheduled status processing requires the restricted jobs login and bounded batch.' USING ERRCODE='42501';
  END IF;
  previous_context:=ARRAY[current_setting('app.current_user_id',true),current_setting('app.current_agency_id',true),
    current_setting('app.client_status_schedule_id',true),current_setting('app.client_status_patient_id',true)];
  examined_count:=0; applied_count:=0; skipped_count:=0;
  INSERT INTO public.client_status_worker_health(singleton,last_seen_at) VALUES(true,clock_timestamp())
    ON CONFLICT(singleton) DO UPDATE SET last_seen_at=EXCLUDED.last_seen_at;
  -- All application paths lock the patient before its schedule; the worker does too.
  FOR item IN SELECT p.id,p.agency_id,p.status,p.service_end_date,p.service_start_date,s.id AS schedule_id
    FROM public.patients p JOIN public.patient_status_schedules s ON s.patient_id=p.id AND s.agency_id=p.agency_id
    WHERE s.state='pending' AND s.effective_at<=clock_timestamp()
    ORDER BY s.effective_at,s.id LIMIT p_limit FOR UPDATE OF p SKIP LOCKED
  LOOP
    SELECT * INTO plan FROM public.patient_status_schedules WHERE id=item.schedule_id FOR UPDATE;
    IF plan.state<>'pending' OR plan.effective_at>clock_timestamp() THEN CONTINUE; END IF;
    examined_count:=examined_count+1;
    PERFORM set_config('app.current_user_id',plan.requested_by::text,true),set_config('app.current_agency_id',plan.agency_id::text,true),
      set_config('app.client_status_schedule_id',plan.id::text,true),set_config('app.client_status_patient_id',plan.patient_id::text,true);
    SELECT EXISTS(SELECT 1 FROM public.user_profiles actor JOIN public.user_agency_roles membership
      ON membership.user_id=actor.id AND membership.agency_id=actor.agency_id AND membership.role=actor.role AND membership.status='active'
      WHERE actor.id=plan.requested_by AND actor.agency_id=plan.agency_id AND actor.is_active AND actor.role IN ('company_owner','care_coordinator')) INTO valid_actor;
    SELECT EXISTS(SELECT 1 FROM public.agencies a JOIN public.plan_capabilities cap ON cap.plan_id=a.plan_id
      JOIN public.capability_catalog catalog ON catalog.key=cap.capability_key AND catalog.is_active
      WHERE a.id=plan.agency_id AND cap.capability_key='client_management') INTO entitled;
    IF NOT valid_actor OR NOT entitled THEN
      UPDATE public.patient_status_schedules SET state='blocked',finished_at=clock_timestamp(),
        result_code=CASE WHEN NOT valid_actor THEN 'REQUESTER_UNAUTHORIZED' ELSE 'CAPABILITY_UNAVAILABLE' END WHERE id=plan.id;
      skipped_count:=skipped_count+1; CONTINUE;
    END IF;
    IF item.status IS DISTINCT FROM plan.expected_status OR item.service_end_date IS DISTINCT FROM plan.expected_end_date THEN
      UPDATE public.patient_status_schedules SET state='stale',finished_at=clock_timestamp(),result_code='CLIENT_CHANGED' WHERE id=plan.id;
      skipped_count:=skipped_count+1; CONTINUE;
    END IF;
    start_date:=COALESCE(item.service_start_date,public.client_first_recorded_service_date(plan.patient_id,plan.agency_id));
    IF start_date IS NOT NULL AND plan.end_date<start_date THEN
      UPDATE public.patient_status_schedules SET state='blocked',finished_at=clock_timestamp(),result_code='START_AFTER_END' WHERE id=plan.id;
      skipped_count:=skipped_count+1; CONTINUE;
    END IF;
    INSERT INTO public.internal_notes(agency_id,subject_type,subject_id,content,created_by,is_status_reason)
      VALUES(plan.agency_id,'patient',plan.patient_id,
        'Scheduled client status change applied: '||plan.target_status||'. Service End Date: '||plan.end_date::text||'. Original reason note: '||plan.reason_note_id::text||'.',
        plan.requested_by,true) RETURNING id INTO note_id;
    UPDATE public.patients SET status=plan.target_status,service_end_date=plan.end_date,updated_at=clock_timestamp()
      WHERE id=plan.patient_id AND agency_id=plan.agency_id;
    INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details) VALUES
      (plan.agency_id,'internal_notes',note_id,'INSERT',plan.requested_by,jsonb_build_object('operation','apply_scheduled_client_status_note','schedule_id',plan.id)),
      (plan.agency_id,'patients',plan.patient_id,'UPDATE',plan.requested_by,jsonb_build_object('operation','apply_scheduled_client_status','schedule_id',plan.id));
    UPDATE public.patient_status_schedules SET state='applied',finished_at=clock_timestamp() WHERE id=plan.id;
    applied_count:=applied_count+1;
  END LOOP;
  PERFORM set_config('app.current_user_id',COALESCE(previous_context[1],''),true),set_config('app.current_agency_id',COALESCE(previous_context[2],''),true),
    set_config('app.client_status_schedule_id',COALESCE(previous_context[3],''),true),set_config('app.client_status_patient_id',COALESCE(previous_context[4],''),true);
  RETURN NEXT;
END $apply$;
REVOKE ALL ON FUNCTION public.apply_due_client_status_schedules(integer) FROM PUBLIC,mycaresight_app;
GRANT EXECUTE ON FUNCTION public.apply_due_client_status_schedules(integer) TO mycaresight_jobs;
