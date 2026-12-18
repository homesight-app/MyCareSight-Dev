SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '90s';
SET LOCAL search_path = pg_catalog, public;
DO $guard$
BEGIN
  IF current_user <> 'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL THEN
    RAISE EXCEPTION '072 requires the isolated Neon schema owner';
  END IF;
END $guard$;

-- Recurrence identity survives rescheduling. Task eligibility uses the actual
-- calendar date and preserves the legacy task-slot normalization used by the UI.
-- A refresh can exclude its eligible group so it can allocate each due slot once.
CREATE FUNCTION public.resolve_recurring_care_tasks(
  target_agency uuid, target_patient uuid, service text, occurrence date,
  visit_start time, visit_end time, end_offset integer, local_zone text, exclude_visit uuid, exclude_group uuid[]
) RETURNS text[]
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
  WITH plan AS (
    SELECT p.*, CASE WHEN service='skilled' THEN p.task_id::text ELSE p.legacy_task_code END AS code,
      CASE WHEN p.schedule_type='specific_times' THEN CASE
        WHEN nullif(p.slot_morning,'') IS NOT NULL THEN 'morning'
        WHEN nullif(p.slot_afternoon,'') IS NOT NULL THEN 'afternoon'
        WHEN nullif(p.slot_evening,'') IS NOT NULL THEN 'evening'
        WHEN nullif(p.slot_night,'') IS NOT NULL THEN 'night' ELSE 'any' END
      WHEN p.schedule_type='as_needed' THEN 'as_needed' ELSE 'any' END AS legacy_slot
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
      occurrence_no AS task_ordinal,greatest(1,least(4,coalesce(p.times_per_day,1))) AS frequency,p.legacy_slot
    FROM plan p CROSS JOIN LATERAL generate_series(1,greatest(1,least(4,coalesce(p.times_per_day,1)))) occurrence_no
    WHERE p.schedule_type='always' AND p.code IS NOT NULL AND btrim(p.code)<>''
    UNION
    SELECT DISTINCT p.code,p.display_order,s.slot,s.ordinal,1,1,p.legacy_slot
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
      AND NOT (v.id=ANY(coalesce(exclude_group,ARRAY[]::uuid[])))
      AND v.visit_date BETWEEN occurrence-1 AND occurrence+1
      AND coalesce(v.status,'scheduled') NOT IN ('cancelled','voided')
      AND ((v.visit_date+coalesce(v.scheduled_start_time,'00:00'::time)) AT TIME ZONE 'UTC' AT TIME ZONE local_zone)::date=occurrence
  ), remaining AS (
    SELECT d.*,
      CASE WHEN d.slot='any' AND d.frequency>1 THEN 'any::'||d.code||'::'||d.frequency||'::'||d.task_ordinal
        ELSE d.slot||'::'||d.code END AS token
    FROM due d
    WHERE NOT EXISTS (
      SELECT 1 FROM assigned a
      WHERE ((a.token=d.code OR a.token='skilled::'||d.code) AND d.slot=d.legacy_slot)
        OR (split_part(a.token,'::',2)=d.code AND split_part(a.token,'::',1)=d.slot
          AND (d.slot<>'any' OR split_part(a.token,'::',4)=''
            OR split_part(a.token,'::',4)=d.task_ordinal::text))
    )
  )
  SELECT coalesce(array_agg(token ORDER BY display_order,code,slot_order,task_ordinal),ARRAY[]::text[])
  FROM remaining
$body$;
REVOKE ALL ON FUNCTION public.resolve_recurring_care_tasks(uuid,uuid,text,date,time,time,integer,text,uuid,uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_recurring_care_tasks(uuid,uuid,text,date,time,time,integer,text,uuid,uuid[]) TO mycaresight_app;

-- Existing interactive and worker callers keep the original signature.
CREATE OR REPLACE FUNCTION public.resolve_recurring_care_tasks(
  target_agency uuid, target_patient uuid, service text, occurrence date,
  visit_start time, visit_end time, end_offset integer, local_zone text, exclude_visit uuid
) RETURNS text[] LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
  SELECT public.resolve_recurring_care_tasks(target_agency,target_patient,service,occurrence,
    visit_start,visit_end,end_offset,local_zone,exclude_visit,ARRAY[]::uuid[])
$body$;
