SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '90s';
SET LOCAL search_path = pg_catalog, public;
DO $guard$
BEGIN
  IF current_user <> 'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL THEN
    RAISE EXCEPTION '073 requires the isolated Neon schema owner';
  END IF;
END $guard$;

ALTER TABLE public.visit_series ADD COLUMN selected_care_plan_tasks text[];
ALTER TABLE public.visit_series DROP CONSTRAINT visit_series_task_assignment_mode_check;
ALTER TABLE public.visit_series ADD CONSTRAINT visit_series_task_assignment_mode_check CHECK (
  task_assignment_mode IN ('fixed','care_plan','selected_care_plan') AND
  CASE WHEN task_assignment_mode='selected_care_plan' THEN
    selected_care_plan_tasks IS NOT NULL AND cardinality(selected_care_plan_tasks) BETWEEN 1 AND 100
  ELSE selected_care_plan_tasks IS NULL END
);
GRANT INSERT (selected_care_plan_tasks), UPDATE (selected_care_plan_tasks), SELECT (selected_care_plan_tasks)
  ON public.visit_series TO mycaresight_app;

-- The selection stores task identities, not individual slots. Every occurrence
-- still resolves the current care plan before restricting to those identities.
CREATE FUNCTION public.restrict_recurring_care_tasks(codes text[], selected_codes text[]) RETURNS text[]
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
  SELECT coalesce(array_agg(code ORDER BY ordinal),ARRAY[]::text[])
  FROM unnest(codes) WITH ORDINALITY AS task(code,ordinal)
  WHERE selected_codes IS NULL OR split_part(code,'::',2)=ANY(selected_codes)
$body$;
REVOKE ALL ON FUNCTION public.restrict_recurring_care_tasks(text[],text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.restrict_recurring_care_tasks(text[],text[]) TO mycaresight_app;

CREATE OR REPLACE FUNCTION public.refill_visit_occurrence(target_agency uuid, target_series uuid, occurrence date)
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
  resolved_codes text[];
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

  IF blocked IS NULL THEN
    resolved_codes := CASE WHEN series.task_assignment_mode IN ('care_plan','selected_care_plan') THEN
      public.restrict_recurring_care_tasks(public.resolve_recurring_care_tasks(series.agency_id,series.patient_id,series.service_type,occurrence,
        plan.start_time,plan.end_time,plan.end_day_offset,plan.storage_timezone,NULL),series.selected_care_plan_tasks)
      ELSE plan.task_codes END;
    IF cardinality(resolved_codes)>100 THEN blocked := 'TASK_LIMIT_EXCEEDED'; END IF;
  END IF;
  IF blocked IS NOT NULL THEN
    UPDATE public.visit_series SET refill_review_date=occurrence,refill_review_code=blocked
    WHERE id=series.id AND (refill_review_date IS NULL OR refill_review_date<local_today OR occurrence<=refill_review_date);
    RETURN QUERY SELECT NULL::uuid,blocked; RETURN;
  END IF;

  INSERT INTO public.scheduled_visits(agency_id,patient_id,visit_series_id,series_occurrence_date,visit_date,
    scheduled_start_time,scheduled_end_time,scheduled_end_date,caregiver_member_id,contract_id,service_type,
    patient_address_id,visit_timezone,description,notes,visit_type,mileage_miles,status,is_recurring,care_plan_managed_tasks)
  VALUES(series.agency_id,series.patient_id,series.id,occurrence,starts_at::date,starts_at::time,ends_at::time,
    CASE WHEN ends_at::date<>starts_at::date THEN ends_at::date END,plan.caregiver_member_id,series.contract_id,
    series.service_type,plan.patient_address_id,plan.visit_timezone,plan.description,plan.notes,plan.visit_type,
    plan.mileage_miles,'scheduled',true,series.task_assignment_mode IN ('care_plan','selected_care_plan')) ON CONFLICT DO NOTHING RETURNING id INTO inserted_id;
  IF inserted_id IS NULL THEN RETURN QUERY SELECT NULL::uuid,'ALREADY_SCHEDULED'::text; RETURN; END IF;
  PERFORM set_config('app.refill_visit',inserted_id::text,true);
  INSERT INTO public.scheduled_visit_tasks(agency_id,scheduled_visit_id,legacy_task_code,sort_order)
    SELECT series.agency_id,inserted_id,task.code,(task.position-1)::integer
    FROM unnest(resolved_codes) WITH ORDINALITY task(code,position);
  UPDATE public.visit_series SET refill_review_date=NULL,refill_review_code=NULL
    WHERE id=series.id AND refill_review_date=occurrence;
  INSERT INTO public.audit_log(agency_id,table_name,record_id,action,details)
    VALUES(series.agency_id,'scheduled_visits',inserted_id,'INSERT',jsonb_build_object('operation','recurring_refill','series_id',series.id));
  RETURN QUERY SELECT inserted_id,NULL::text;
END $body$;
