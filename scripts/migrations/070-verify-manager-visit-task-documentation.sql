SELECT
  (SELECT relrowsecurity AND relforcerowsecurity
     AND relowner='mycaresight_schema_owner'::regrole
   FROM pg_class WHERE oid='public.visit_task_documentation'::regclass) AS protected_storage,
  (SELECT count(*)=2 FROM pg_policies WHERE schemaname='public' AND tablename='visit_task_documentation'
   AND policyname IN ('visit_task_documentation_manager_read','visit_task_documentation_manager_append')) AS scoped_notes,
  EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='scheduled_visit_tasks'
   AND policyname='scheduled_visit_tasks_manager_complete' AND cmd='UPDATE') AS scoped_completion,
  has_table_privilege('mycaresight_app','public.visit_task_documentation','SELECT')
    AND has_column_privilege('mycaresight_app','public.visit_task_documentation','note','INSERT')
    AND NOT has_column_privilege('mycaresight_app','public.visit_task_documentation','recorded_by_user_id','INSERT')
    AND NOT has_column_privilege('mycaresight_app','public.visit_task_documentation','recorded_by_role','INSERT')
    AND NOT has_any_column_privilege('mycaresight_app','public.visit_task_documentation','UPDATE')
    AND NOT has_table_privilege('mycaresight_app','public.visit_task_documentation','DELETE,TRUNCATE') AS append_only,
  NOT has_column_privilege('mycaresight_app','public.scheduled_visit_tasks','notes','UPDATE') AS protected_instructions,
  EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.visit_task_documentation'::regclass
    AND confrelid='public.scheduled_visit_tasks'::regclass AND confdeltype='r' AND convalidated) AS retained_evidence,
  to_regclass('public.visit_task_documentation_notes_idx') IS NOT NULL
    AND to_regclass('public.visit_task_documentation_completion_idx') IS NOT NULL AS indexed_reads;
