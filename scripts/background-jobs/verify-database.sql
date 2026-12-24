-- Run in the intended Neon Staging or Production database as an authorized
-- schema/ledger reader. This returns only identity, catalog and aggregate evidence.
BEGIN READ ONLY;

WITH job_role AS (
  SELECT oid, rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
    AND NOT rolinherit AND NOT rolbypassrls
    AND NOT EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid) AS restricted
  FROM pg_roles r WHERE rolname='mycaresight_jobs'
), control_tables AS (
  SELECT to_regclass('public.' || name) AS relation
  FROM unnest(ARRAY['background_job_runs','background_job_items','background_job_outbox']) AS names(name)
), receipt_state AS (
  SELECT count(*)=4 AS receipts_present FROM public.schema_migrations
  WHERE migration_id IN ('068','071','072','073') AND NOT is_baseline
), role_checks AS (
  SELECT coalesce((SELECT restricted FROM job_role),false) AS restricted_job_role,
    coalesce((SELECT bool_and(relation IS NOT NULL AND relrowsecurity AND relforcerowsecurity
      AND has_table_privilege(job_role.oid,relation,'SELECT')
      AND has_table_privilege(job_role.oid,relation,'INSERT')
      AND has_table_privilege(job_role.oid,relation,'UPDATE')
      AND NOT has_table_privilege(job_role.oid,relation,'DELETE'))
      FROM job_role CROSS JOIN control_tables LEFT JOIN pg_class ON pg_class.oid=relation),false) AS secured_job_tables,
    coalesce((SELECT has_function_privilege(oid,to_regprocedure('public.sync_scheduled_visit_statuses(uuid,uuid,uuid[])'),'EXECUTE')
      AND has_function_privilege(oid,to_regprocedure('public.refill_visit_occurrence(uuid,uuid,date)'),'EXECUTE')
      AND has_function_privilege(oid,to_regprocedure('public.refill_series_occurs_on(text,integer[],jsonb,date,date,date)'),'EXECUTE')
      AND has_column_privilege(oid,to_regclass('public.visit_series_refill_templates'),'start_time','SELECT')
      AND NOT has_column_privilege(oid,to_regclass('public.visit_series_refill_templates'),'notes','SELECT')
      AND NOT has_table_privilege(oid,to_regclass('public.scheduled_visits'),'INSERT')
      AND NOT has_table_privilege(oid,to_regclass('public.scheduled_visits'),'DELETE') FROM job_role),false) AS restricted_worker_access
)
SELECT current_database() AS database_name, current_setting('neon.branch_id',true) AS connected_branch_id,
  receipt_state.receipts_present AS recurring_migrations_recorded,
  role_checks.*,
  coalesce((SELECT prosecdef AND prosrc LIKE '%series.selected_care_plan_tasks%' FROM pg_proc
    WHERE oid=to_regprocedure('public.refill_visit_occurrence(uuid,uuid,date)')),false) AS selected_task_refill_available
FROM receipt_state CROSS JOIN role_checks;

COMMIT;
