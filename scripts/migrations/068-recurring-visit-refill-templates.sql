SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '90s';
SET LOCAL search_path = pg_catalog, public;

DO $guard$
BEGIN
  IF current_user <> 'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL THEN
    RAISE EXCEPTION '068 requires the isolated Neon schema owner';
  END IF;
END $guard$;

ALTER TABLE public.scheduled_visits ADD COLUMN series_occurrence_date date,
  ADD CONSTRAINT scheduled_visit_occurrence_has_series CHECK (series_occurrence_date IS NULL OR visit_series_id IS NOT NULL);
CREATE UNIQUE INDEX scheduled_visits_series_occurrence_unique ON public.scheduled_visits(visit_series_id,series_occurrence_date)
  WHERE series_occurrence_date IS NOT NULL;
-- Earlier visits retain their original stored-date identity. Planned visits
-- can share a UTC date when their nominal recurrence dates are different.
DROP INDEX IF EXISTS public.scheduled_visits_series_date_unique;
CREATE UNIQUE INDEX scheduled_visits_legacy_series_date_unique ON public.scheduled_visits(visit_series_id,visit_date)
  WHERE visit_series_id IS NOT NULL AND series_occurrence_date IS NULL;
GRANT INSERT (series_occurrence_date) ON public.scheduled_visits TO mycaresight_app;
GRANT UPDATE (patient_address_id) ON public.scheduled_visits TO mycaresight_app;
GRANT SELECT (series_occurrence_date) ON public.scheduled_visits TO mycaresight_jobs;

CREATE TABLE public.visit_series_refill_templates (
  agency_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  series_id uuid NOT NULL,
  effective_from date NOT NULL,
  weekday smallint NOT NULL DEFAULT -1 CHECK (weekday BETWEEN -1 AND 6),
  start_time time NOT NULL,
  end_time time NOT NULL,
  end_day_offset integer NOT NULL CHECK (end_day_offset BETWEEN 0 AND 7),
  storage_timezone text NOT NULL,
  visit_timezone text,
  patient_address_id uuid,
  caregiver_member_id uuid,
  description text,
  notes text,
  visit_type text,
  mileage_miles numeric,
  task_codes text[] NOT NULL CHECK (cardinality(task_codes) <= 100),
  PRIMARY KEY (series_id,effective_from,weekday),
  FOREIGN KEY (agency_id,patient_id,series_id) REFERENCES public.visit_series(agency_id,patient_id,id) ON DELETE CASCADE,
  FOREIGN KEY (agency_id,patient_id,patient_address_id) REFERENCES public.patient_addresses(agency_id,patient_id,id),
  FOREIGN KEY (agency_id,caregiver_member_id) REFERENCES public.caregiver_members(agency_id,id),
  CHECK (end_day_offset > 0 OR end_time > start_time)
);

ALTER TABLE public.visit_series_refill_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.visit_series_refill_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY series_refill_manager ON public.visit_series_refill_templates TO mycaresight_app
  USING (public.visit_financial_manager_can_read(agency_id)) WITH CHECK (public.visit_financial_manager_can_read(agency_id));
GRANT SELECT,INSERT,UPDATE,DELETE ON public.visit_series_refill_templates TO mycaresight_app;
CREATE POLICY series_refill_discovery ON public.visit_series_refill_templates FOR SELECT TO mycaresight_jobs USING (true);
GRANT SELECT (series_id,effective_from,weekday,storage_timezone,visit_timezone,start_time) ON public.visit_series_refill_templates TO mycaresight_jobs;

ALTER TABLE public.visit_series ADD COLUMN refill_review_date date,
  ADD COLUMN refill_review_code text CHECK (refill_review_code IN (
    'CLIENT_UNAVAILABLE','CONTRACT_UNAVAILABLE','CAREGIVER_UNAVAILABLE','PATIENT_TIME_OVERLAP',
    'CAREGIVER_TIME_OVERLAP','WEEKLY_LIMIT_EXCEEDED','INVALID_LOCAL_TIME'
  ));

CREATE FUNCTION public.refill_series_occurs_on(kind text, days integer[], monthly jsonb,
  starts date, ends date, occurrence date) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog,public AS $body$
  SELECT occurrence >= starts AND (ends IS NULL OR occurrence <= ends) AND CASE lower(kind)
    WHEN 'daily' THEN true
    WHEN 'weekly' THEN extract(dow FROM occurrence)::integer = ANY(coalesce(days,ARRAY[]::integer[]))
    WHEN 'monthly' THEN EXISTS (
      SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(monthly) = 'array' THEN monthly ELSE '[]'::jsonb END) rule
      WHERE rule->>'weekday' = extract(dow FROM occurrence)::integer::text
        AND (rule->>'ordinal' = '0'
          OR (rule->>'ordinal' IN ('1','2','3','4') AND rule->>'ordinal' = ((extract(day FROM occurrence)::integer - 1) / 7 + 1)::text)
          OR (rule->>'ordinal' = '5' AND extract(month FROM occurrence + 7) <> extract(month FROM occurrence)))
    )
    ELSE false END
$body$;
REVOKE ALL ON FUNCTION public.refill_series_occurs_on(text,integer[],jsonb,date,date,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.refill_series_occurs_on(text,integer[],jsonb,date,date,date) TO mycaresight_jobs;
GRANT SELECT (repeat_monthly_rules) ON public.visit_series TO mycaresight_jobs;

-- Limit the definer to the series, client and caregiver resolved for one refill.
CREATE POLICY refill_series_owner_read ON public.visit_series FOR SELECT TO mycaresight_schema_owner
  USING (session_user = 'mycaresight_jobs' AND id::text = current_setting('app.refill_series',true));
CREATE POLICY refill_series_owner_update ON public.visit_series FOR UPDATE TO mycaresight_schema_owner
  USING (session_user = 'mycaresight_jobs' AND id::text = current_setting('app.refill_series',true))
  WITH CHECK (session_user = 'mycaresight_jobs' AND id::text = current_setting('app.refill_series',true));
CREATE POLICY refill_template_owner_read ON public.visit_series_refill_templates FOR SELECT TO mycaresight_schema_owner
  USING (session_user = 'mycaresight_jobs' AND series_id::text = current_setting('app.refill_series',true));
CREATE POLICY refill_patient_owner_read ON public.patients FOR SELECT TO mycaresight_schema_owner
  USING (session_user = 'mycaresight_jobs' AND id::text = current_setting('app.refill_patient',true));
CREATE POLICY refill_patient_owner_lock ON public.patients FOR UPDATE TO mycaresight_schema_owner
  USING (session_user = 'mycaresight_jobs' AND id::text = current_setting('app.refill_patient',true)) WITH CHECK (false);
CREATE POLICY refill_contract_owner_read ON public.patient_service_contracts FOR SELECT TO mycaresight_schema_owner
  USING (session_user = 'mycaresight_jobs' AND patient_id::text = current_setting('app.refill_patient',true));
CREATE POLICY refill_visit_owner_read ON public.scheduled_visits FOR SELECT TO mycaresight_schema_owner
  USING (session_user = 'mycaresight_jobs' AND agency_id::text = current_setting('app.refill_agency',true)
    AND (patient_id::text = current_setting('app.refill_patient',true)
      OR caregiver_member_id::text = current_setting('app.refill_caregiver',true)));
CREATE POLICY refill_visit_owner_insert ON public.scheduled_visits FOR INSERT TO mycaresight_schema_owner
  WITH CHECK (session_user = 'mycaresight_jobs' AND visit_series_id::text = current_setting('app.refill_series',true)
    AND patient_id::text = current_setting('app.refill_patient',true) AND agency_id::text = current_setting('app.refill_agency',true));
CREATE POLICY refill_task_owner_insert ON public.scheduled_visit_tasks FOR INSERT TO mycaresight_schema_owner
  WITH CHECK (session_user = 'mycaresight_jobs' AND scheduled_visit_id::text = current_setting('app.refill_visit',true)
    AND agency_id::text = current_setting('app.refill_agency',true));
CREATE POLICY refill_caregiver_owner_lock ON public.caregiver_members FOR UPDATE TO mycaresight_schema_owner
  USING (session_user = 'mycaresight_jobs' AND id::text = current_setting('app.refill_caregiver',true)) WITH CHECK (false);

CREATE FUNCTION public.refill_visit_occurrence(target_agency uuid, target_series uuid, occurrence date)
RETURNS TABLE(visit_id uuid, review_code text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,public AS $body$
DECLARE
  series public.visit_series%ROWTYPE;
  plan public.visit_series_refill_templates%ROWTYPE;
  client_status text;
  local_today date := (now() AT TIME ZONE 'America/Los_Angeles')::date;
  week_start date := date_trunc('week',occurrence::timestamp)::date;
  starts_at timestamp;
  ends_at timestamp;
  planned_minutes numeric;
  overall_minutes numeric;
  contract_minutes numeric;
  overall_limit numeric;
  contract_limit numeric;
  inserted_id uuid;
  blocked text;
BEGIN
  IF session_user <> 'mycaresight_jobs' THEN RAISE insufficient_privilege; END IF;
  IF occurrence < local_today OR occurrence > local_today + 20 THEN
    RETURN QUERY SELECT NULL::uuid,'OUTSIDE_WINDOW'::text; RETURN;
  END IF;
  PERFORM set_config('app.refill_series',target_series::text,true);
  SELECT * INTO series FROM public.visit_series s WHERE s.id=target_series AND s.agency_id=target_agency;
  IF NOT FOUND THEN RETURN QUERY SELECT NULL::uuid,'SERIES_UNAVAILABLE'::text; RETURN; END IF;
  PERFORM set_config('app.refill_patient',series.patient_id::text,true),set_config('app.refill_agency',series.agency_id::text,true);
  PERFORM set_config('app.refill_caregiver','',true);

  -- Same client lock as interactive scheduling and contract edits, before the series and caregiver locks.
  SELECT p.status INTO client_status FROM public.patients p WHERE p.id=series.patient_id AND p.agency_id=series.agency_id FOR UPDATE;
  SELECT * INTO series FROM public.visit_series s WHERE s.id=target_series AND s.agency_id=target_agency FOR UPDATE;
  IF NOT FOUND OR series.status <> 'active' OR NOT coalesce(public.refill_series_occurs_on(series.repeat_frequency,
    series.days_of_week::integer[],series.repeat_monthly_rules,series.repeat_start,series.repeat_end,occurrence),false) THEN
    RETURN QUERY SELECT NULL::uuid,'SERIES_UNAVAILABLE'::text; RETURN;
  END IF;
  SELECT * INTO plan FROM public.visit_series_refill_templates t WHERE t.series_id=series.id
    AND t.effective_from<=occurrence AND t.weekday IN (-1,extract(dow FROM occurrence)::integer)
    ORDER BY t.effective_from DESC,t.weekday DESC LIMIT 1;
  IF NOT FOUND THEN RETURN QUERY SELECT NULL::uuid,'TEMPLATE_REQUIRED'::text; RETURN; END IF;
  starts_at := ((occurrence+plan.start_time) AT TIME ZONE plan.storage_timezone) AT TIME ZONE 'UTC';
  ends_at := ((occurrence+plan.end_day_offset+plan.end_time) AT TIME ZONE plan.storage_timezone) AT TIME ZONE 'UTC';
  IF ((occurrence+plan.start_time) AT TIME ZONE plan.visit_timezone) <= now() THEN
    RETURN QUERY SELECT NULL::uuid,'PAST_OCCURRENCE'::text; RETURN;
  END IF;
  IF EXISTS(SELECT 1 FROM public.scheduled_visits v WHERE v.visit_series_id=series.id
    AND (v.series_occurrence_date=occurrence OR (v.series_occurrence_date IS NULL AND v.visit_date=starts_at::date))) THEN
    RETURN QUERY SELECT NULL::uuid,'ALREADY_SCHEDULED'::text; RETURN;
  END IF;

  IF client_status IS DISTINCT FROM 'active' THEN blocked := 'CLIENT_UNAVAILABLE'; END IF;
  IF blocked IS NULL THEN
    SELECT c.weekly_hours_limit INTO contract_limit FROM public.patient_service_contracts c
    WHERE c.id=series.contract_id AND c.agency_id=series.agency_id AND c.patient_id=series.patient_id
      AND c.contract_type<>'weekly_hours' AND c.status<>'inactive' AND c.service_type=series.service_type
      AND occurrence BETWEEN c.effective_date AND coalesce(c.end_date,'infinity'::date);
    IF NOT FOUND THEN blocked := 'CONTRACT_UNAVAILABLE'; END IF;
  END IF;
  IF blocked IS NULL AND plan.caregiver_member_id IS NOT NULL THEN
    PERFORM set_config('app.refill_caregiver',plan.caregiver_member_id::text,true);
    PERFORM 1 FROM public.caregiver_members c WHERE c.id=plan.caregiver_member_id
      AND c.agency_id=series.agency_id AND c.status='active' FOR UPDATE;
    IF NOT FOUND THEN blocked := 'CAREGIVER_UNAVAILABLE'; END IF;
  END IF;
  IF blocked IS NULL AND (ends_at <= starts_at OR
      ((occurrence+plan.start_time) AT TIME ZONE plan.visit_timezone AT TIME ZONE plan.visit_timezone) <> occurrence+plan.start_time OR
      ((occurrence+plan.end_day_offset+plan.end_time) AT TIME ZONE plan.visit_timezone AT TIME ZONE plan.visit_timezone)
        <> occurrence+plan.end_day_offset+plan.end_time) THEN
    blocked := 'INVALID_LOCAL_TIME';
  END IF;

  IF blocked IS NULL THEN
    SELECT CASE WHEN bool_or(v.patient_id=series.patient_id) THEN 'PATIENT_TIME_OVERLAP'
                WHEN count(*)>0 THEN 'CAREGIVER_TIME_OVERLAP' END INTO blocked
    FROM public.scheduled_visits v WHERE v.agency_id=series.agency_id
      AND (v.patient_id=series.patient_id OR v.caregiver_member_id=plan.caregiver_member_id)
      AND v.visit_date BETWEEN starts_at::date-8 AND ends_at::date
      AND v.status NOT IN ('cancelled','missed','voided')
      AND v.visit_date+v.scheduled_start_time < ends_at
      AND greatest(v.visit_date,coalesce(v.scheduled_end_date,v.visit_date))+v.scheduled_end_time
        + CASE WHEN coalesce(v.scheduled_end_date,v.visit_date)<=v.visit_date AND v.scheduled_end_time<v.scheduled_start_time
          THEN interval '1 day' ELSE interval '0 days' END > starts_at;
  END IF;

  IF blocked IS NULL THEN
    SELECT c.weekly_hours_limit INTO overall_limit FROM public.patient_service_contracts c
    WHERE c.agency_id=series.agency_id AND c.patient_id=series.patient_id AND c.contract_type='weekly_hours'
      AND c.weekly_hours_limit IS NOT NULL AND week_start BETWEEN c.effective_date AND coalesce(c.end_date,'infinity'::date)
    ORDER BY effective_date DESC,id DESC LIMIT 1;
    IF overall_limit IS NOT NULL OR contract_limit IS NOT NULL THEN
      SELECT coalesce(sum(minutes),0),coalesce(sum(minutes) FILTER (WHERE v.contract_id=series.contract_id),0)
        INTO overall_minutes,contract_minutes
      FROM public.scheduled_visits v
      CROSS JOIN LATERAL (
        SELECT ((v.visit_date+v.scheduled_start_time) AT TIME ZONE 'UTC' AT TIME ZONE plan.storage_timezone) local_start,
               ((v.visit_date+v.scheduled_end_time) AT TIME ZONE 'UTC' AT TIME ZONE plan.storage_timezone)::time local_end
      ) timing
      CROSS JOIN LATERAL (
        SELECT greatest(0,extract(epoch FROM (local_end-local_start::time))/60 +
          1440 * CASE WHEN v.scheduled_end_date>local_start::date THEN v.scheduled_end_date-local_start::date
                      WHEN local_end<local_start::time THEN 1 ELSE 0 END) minutes
      ) hours
      WHERE v.agency_id=series.agency_id AND v.patient_id=series.patient_id
        AND v.visit_date BETWEEN week_start-1 AND week_start+7
        AND local_start::date BETWEEN week_start AND week_start+6
        AND v.status NOT IN ('cancelled','missed','voided') AND v.scheduled_end_time IS NOT NULL;
      planned_minutes := extract(epoch FROM (plan.end_time-plan.start_time))/60 + 1440*plan.end_day_offset;
      IF overall_minutes+planned_minutes>overall_limit*60 OR contract_minutes+planned_minutes>contract_limit*60 THEN
        blocked := 'WEEKLY_LIMIT_EXCEEDED';
      END IF;
    END IF;
  END IF;

  IF blocked IS NOT NULL THEN
    UPDATE public.visit_series SET refill_review_date=occurrence,refill_review_code=blocked
    WHERE id=series.id AND (refill_review_date IS NULL OR refill_review_date<local_today OR occurrence<=refill_review_date);
    RETURN QUERY SELECT NULL::uuid,blocked; RETURN;
  END IF;

  INSERT INTO public.scheduled_visits(agency_id,patient_id,visit_series_id,series_occurrence_date,visit_date,
    scheduled_start_time,scheduled_end_time,scheduled_end_date,caregiver_member_id,contract_id,service_type,
    patient_address_id,visit_timezone,description,notes,visit_type,mileage_miles,status,is_recurring)
  VALUES(series.agency_id,series.patient_id,series.id,occurrence,starts_at::date,starts_at::time,ends_at::time,
    CASE WHEN ends_at::date<>starts_at::date THEN ends_at::date END,plan.caregiver_member_id,series.contract_id,
    series.service_type,plan.patient_address_id,plan.visit_timezone,plan.description,plan.notes,plan.visit_type,
    plan.mileage_miles,'scheduled',true) ON CONFLICT DO NOTHING RETURNING id INTO inserted_id;
  IF inserted_id IS NULL THEN RETURN QUERY SELECT NULL::uuid,'ALREADY_SCHEDULED'::text; RETURN; END IF;
  PERFORM set_config('app.refill_visit',inserted_id::text,true);
  INSERT INTO public.scheduled_visit_tasks(agency_id,scheduled_visit_id,legacy_task_code,sort_order)
    SELECT series.agency_id,inserted_id,task.code,(task.position-1)::integer
    FROM unnest(plan.task_codes) WITH ORDINALITY task(code,position);
  UPDATE public.visit_series SET refill_review_date=NULL,refill_review_code=NULL
    WHERE id=series.id AND refill_review_date=occurrence;
  INSERT INTO public.audit_log(agency_id,table_name,record_id,action,details)
    VALUES(series.agency_id,'scheduled_visits',inserted_id,'INSERT',jsonb_build_object('operation','recurring_refill','series_id',series.id));
  RETURN QUERY SELECT inserted_id,NULL::text;
END $body$;
REVOKE ALL ON FUNCTION public.refill_visit_occurrence(uuid,uuid,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.refill_visit_occurrence(uuid,uuid,date) TO mycaresight_jobs;

-- Old executables must not materialize visits from historical occurrence data.
DROP POLICY IF EXISTS scheduled_visits_job_insert ON public.scheduled_visits;
DROP POLICY IF EXISTS scheduled_visit_tasks_job_insert ON public.scheduled_visit_tasks;
