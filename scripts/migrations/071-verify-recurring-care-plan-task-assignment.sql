SELECT
  EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='public.visit_series'::regclass
    AND attname='task_assignment_mode' AND attnotnull AND NOT attisdropped) AS series_mode,
  EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='public.scheduled_visits'::regclass
    AND attname='care_plan_managed_tasks' AND attnotnull AND NOT attisdropped) AS occurrence_mode,
  EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='scheduled_visit_tasks'
    AND policyname='recurring_plan_refill_task_read' AND cmd='SELECT') AS scoped_worker_read,
  EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='visit_series'
    AND policyname='recurring_plan_manager_mode' AND cmd='UPDATE') AS scoped_mode_write,
  to_regclass('public.scheduled_visits_agency_patient_date_idx') IS NOT NULL AS client_date_index,
  has_function_privilege('mycaresight_app','public.resolve_recurring_care_tasks(uuid,uuid,text,date,time,time,integer,text,uuid)','EXECUTE')
    AND NOT has_function_privilege('mycaresight_jobs','public.resolve_recurring_care_tasks(uuid,uuid,text,date,time,time,integer,text,uuid)','EXECUTE')
    AS manager_invoker_access,
  (SELECT NOT prosecdef FROM pg_proc WHERE oid='public.resolve_recurring_care_tasks(uuid,uuid,text,date,time,time,integer,text,uuid)'::regprocedure)
    AS resolver_invoker,
  (SELECT prosecdef AND prosrc LIKE '%resolve_recurring_care_tasks%' FROM pg_proc
    WHERE oid='public.refill_visit_occurrence(uuid,uuid,date)'::regprocedure) AS refill_uses_resolver;
