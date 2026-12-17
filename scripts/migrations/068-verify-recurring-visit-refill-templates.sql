SELECT
  EXISTS(SELECT 1 FROM pg_class WHERE oid='public.visit_series_refill_templates'::regclass
    AND relrowsecurity AND relforcerowsecurity AND relowner='mycaresight_schema_owner'::regrole) AS secured_templates,
  EXISTS(SELECT 1 FROM pg_index WHERE indexrelid='public.scheduled_visits_series_occurrence_unique'::regclass
    AND indisunique AND indisvalid AND indpred IS NOT NULL) AS unique_occurrence,
  EXISTS(SELECT 1 FROM pg_index WHERE indexrelid='public.scheduled_visits_legacy_series_date_unique'::regclass
    AND indisunique AND indisvalid AND pg_get_expr(indpred,indrelid) LIKE '%series_occurrence_date IS NULL%')
    AND to_regclass('public.scheduled_visits_series_date_unique') IS NULL AS legacy_date_identity,
  EXISTS(SELECT 1 FROM pg_proc WHERE oid='public.refill_visit_occurrence(uuid,uuid,date)'::regprocedure
    AND prosecdef AND proowner='mycaresight_schema_owner'::regrole) AS isolated_processor,
  has_function_privilege('mycaresight_jobs','public.refill_visit_occurrence(uuid,uuid,date)','EXECUTE')
    AND NOT has_function_privilege('mycaresight_app','public.refill_visit_occurrence(uuid,uuid,date)','EXECUTE') AS worker_only,
  NOT EXISTS(SELECT 1 FROM pg_policy WHERE polname IN ('scheduled_visits_job_insert','scheduled_visit_tasks_job_insert')) AS legacy_refill_closed,
  NOT has_column_privilege('mycaresight_jobs','public.visit_series_refill_templates','notes','SELECT') AS discovery_does_not_read_notes,
  has_column_privilege('mycaresight_app','public.scheduled_visits','series_occurrence_date','INSERT')
    AND NOT has_column_privilege('mycaresight_app','public.scheduled_visits','series_occurrence_date','UPDATE') AS immutable_occurrence_date;
