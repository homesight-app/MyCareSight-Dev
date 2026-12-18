SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '90s';
SET LOCAL search_path = pg_catalog, public;

DO $guard$
BEGIN
  IF current_user <> 'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL THEN
    RAISE EXCEPTION '071 requires the isolated Neon schema owner';
  END IF;
END $guard$;

ALTER TABLE public.visit_series ADD COLUMN task_assignment_mode text NOT NULL DEFAULT 'fixed'
  CHECK (task_assignment_mode IN ('fixed','care_plan'));
ALTER TABLE public.scheduled_visits ADD COLUMN care_plan_managed_tasks boolean NOT NULL DEFAULT false;
ALTER TABLE public.visit_series DROP CONSTRAINT visit_series_refill_review_code_check;
ALTER TABLE public.visit_series ADD CONSTRAINT visit_series_refill_review_code_check CHECK (refill_review_code IN (
  'CLIENT_UNAVAILABLE','CONTRACT_UNAVAILABLE','CAREGIVER_UNAVAILABLE','PATIENT_TIME_OVERLAP',
  'CAREGIVER_TIME_OVERLAP','WEEKLY_LIMIT_EXCEEDED','INVALID_LOCAL_TIME','TASK_LIMIT_EXCEEDED'
));
GRANT INSERT (task_assignment_mode), UPDATE (task_assignment_mode), SELECT (task_assignment_mode)
  ON public.visit_series TO mycaresight_app;
GRANT INSERT (care_plan_managed_tasks), UPDATE (care_plan_managed_tasks), SELECT (care_plan_managed_tasks)
  ON public.scheduled_visits TO mycaresight_app;
CREATE POLICY recurring_plan_manager_mode ON public.visit_series FOR UPDATE TO mycaresight_app
  USING (public.visit_financial_manager_can_read(agency_id) AND status='active')
  WITH CHECK (public.visit_financial_manager_can_read(agency_id) AND status='active');

CREATE INDEX scheduled_visits_agency_patient_date_idx
  ON public.scheduled_visits(agency_id,patient_id,visit_date);

-- Only the refill definer for the current client may inspect existing task assignments.
CREATE POLICY recurring_plan_refill_task_read ON public.scheduled_visit_tasks
  FOR SELECT TO mycaresight_schema_owner USING (
    session_user='mycaresight_jobs' AND agency_id::text=current_setting('app.refill_agency',true)
    AND EXISTS (SELECT 1 FROM public.scheduled_visits v WHERE v.id=scheduled_visit_id
      AND v.agency_id=scheduled_visit_tasks.agency_id AND v.patient_id::text=current_setting('app.refill_patient',true))
  );

-- Mirror the existing visit task preselection: day 1=Monday, required windows
-- overlap half-open visit intervals, and as-needed work is selected manually.
-- Care-plan instructions and per-visit execution evidence are distinct fields.
CREATE FUNCTION public.resolve_recurring_care_tasks(
  target_agency uuid, target_patient uuid, service text, occurrence date,
  visit_start time, visit_end time, end_offset integer, local_zone text, exclude_visit uuid
) RETURNS text[]
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
  WITH plan AS (
    SELECT p.*, CASE WHEN service='skilled' THEN p.task_id::text ELSE p.legacy_task_code END AS code
    FROM public.patient_care_plan_tasks p
    WHERE p.agency_id=target_agency AND p.patient_id=target_patient AND p.service_type=service
      AND p.day_of_week=extract(isodow FROM occurrence)::integer
  ), slots(slot,ordinal,window_start,window_end) AS (
    VALUES ('morning',1,300,660),('afternoon',2,660,1020),('evening',3,1020,1380),
           ('night',4,0,300),('night',4,1380,1440)
  ), visit_minutes AS (
    SELECT extract(epoch FROM visit_start)/60 AS first_minute,
      extract(epoch FROM visit_end)/60 + 1440*greatest(end_offset, CASE WHEN visit_end<visit_start THEN 1 ELSE 0 END) AS last_minute
  ), due AS (
    SELECT p.code,p.display_order,'any'::text AS slot,0 AS slot_order,
      occurrence_no AS task_ordinal,greatest(1,least(4,coalesce(p.times_per_day,1))) AS frequency
    FROM plan p CROSS JOIN LATERAL generate_series(1,greatest(1,least(4,coalesce(p.times_per_day,1)))) occurrence_no
    WHERE p.schedule_type='always' AND p.code IS NOT NULL AND btrim(p.code)<>''
    UNION
    SELECT p.code,p.display_order,s.slot,s.ordinal,1,1
    FROM plan p CROSS JOIN slots s CROSS JOIN visit_minutes m
    WHERE p.schedule_type='specific_times' AND p.code IS NOT NULL AND btrim(p.code)<>''
      AND CASE s.slot WHEN 'morning' THEN p.slot_morning WHEN 'afternoon' THEN p.slot_afternoon
        WHEN 'evening' THEN p.slot_evening ELSE p.slot_night END='always'
      AND ( (m.first_minute<s.window_end AND m.last_minute>s.window_start)
        OR (m.last_minute>1440 AND m.last_minute-1440>s.window_start) )
  ), assigned AS (
    SELECT coalesce(nullif(btrim(t.legacy_task_code),''),t.task_id::text) AS token
    FROM public.scheduled_visits v JOIN public.scheduled_visit_tasks t
      ON t.scheduled_visit_id=v.id AND t.agency_id=v.agency_id
    WHERE v.agency_id=target_agency AND v.patient_id=target_patient AND v.id IS DISTINCT FROM exclude_visit
      AND v.visit_date BETWEEN occurrence-1 AND occurrence+1
      AND coalesce(v.status,'scheduled') NOT IN ('cancelled','voided')
      AND coalesce(v.series_occurrence_date,
        ((v.visit_date+coalesce(v.scheduled_start_time,'00:00'::time)) AT TIME ZONE 'UTC' AT TIME ZONE local_zone)::date)=occurrence
  ), remaining AS (
    SELECT d.*,
      CASE WHEN d.slot='any' AND d.frequency>1 THEN 'any::'||d.code||'::'||d.frequency||'::'||d.task_ordinal
        ELSE d.slot||'::'||d.code END AS token
    FROM due d
    WHERE NOT EXISTS (
      SELECT 1 FROM assigned a
      WHERE a.token=d.code OR a.token='skilled::'||d.code
        OR (split_part(a.token,'::',2)=d.code AND split_part(a.token,'::',1)=d.slot
          AND (d.slot<>'any' OR split_part(a.token,'::',4)=''
            OR split_part(a.token,'::',4)=d.task_ordinal::text))
    )
  )
  SELECT coalesce(array_agg(token ORDER BY display_order,code,slot_order,task_ordinal),ARRAY[]::text[])
  FROM remaining
$body$;
REVOKE ALL ON FUNCTION public.resolve_recurring_care_tasks(uuid,uuid,text,date,time,time,integer,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_recurring_care_tasks(uuid,uuid,text,date,time,time,integer,text,uuid) TO mycaresight_app;


-- Retain all existing refill integrity checks; derive task codes for automatic series.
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
    resolved_codes := CASE WHEN series.task_assignment_mode='care_plan' THEN
      public.resolve_recurring_care_tasks(series.agency_id,series.patient_id,series.service_type,occurrence,
        plan.start_time,plan.end_time,plan.end_day_offset,plan.storage_timezone,NULL)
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
    plan.mileage_miles,'scheduled',true,series.task_assignment_mode='care_plan') ON CONFLICT DO NOTHING RETURNING id INTO inserted_id;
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
