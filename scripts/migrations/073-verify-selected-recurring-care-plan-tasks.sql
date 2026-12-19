SELECT
  EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.visit_series'::regclass AND attname='selected_care_plan_tasks' AND NOT attisdropped) AS selection_column,
  EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.visit_series'::regclass AND conname='visit_series_task_assignment_mode_check' AND convalidated AND pg_get_constraintdef(oid) LIKE '%selected_care_plan_tasks%') AS selection_constraint,
  has_column_privilege('mycaresight_app','public.visit_series','selected_care_plan_tasks','SELECT') AND
    has_column_privilege('mycaresight_app','public.visit_series','selected_care_plan_tasks','UPDATE') AS manager_access,
  has_function_privilege('mycaresight_app','public.restrict_recurring_care_tasks(text[],text[])','EXECUTE') AND
    NOT has_function_privilege('mycaresight_jobs','public.restrict_recurring_care_tasks(text[],text[])','EXECUTE') AS scoped_resolver,
  (SELECT prosecdef AND prosrc LIKE '%series.selected_care_plan_tasks%' FROM pg_proc WHERE oid='public.refill_visit_occurrence(uuid,uuid,date)'::regprocedure) AS refill_uses_selection;
