SELECT
  current_user='mycaresight_schema_owner' AS isolated_execution_role,
  NOT pg_has_role('mycaresight_app','mycaresight_schema_owner','MEMBER')
    AND NOT pg_has_role('mycaresight_jobs','mycaresight_schema_owner','MEMBER') AS runtime_role_isolation,
  EXISTS(SELECT 1 FROM pg_class WHERE oid='public.internal_notes'::regclass
    AND relowner='mycaresight_schema_owner'::regrole AND relrowsecurity AND relforcerowsecurity) AS note_rls_retained,
  has_column_privilege('mycaresight_app','public.internal_notes','is_status_reason','INSERT') AS reason_marker_insert_allowed,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.internal_notes'::regclass
    AND tgname='retain_client_status_reason' AND tgenabled='O' AND NOT tgisinternal
    AND tgfoid='public.retain_client_status_reason()'::regprocedure) AS reason_history_retained,
  (SELECT has_table_privilege('mycaresight_app','public.internal_notes','INSERT')=app_table_insert
    AND has_column_privilege('mycaresight_app','public.internal_notes','is_status_reason','UPDATE')=app_marker_update
    AND has_column_privilege('mycaresight_jobs','public.internal_notes','is_status_reason','INSERT')=jobs_marker_insert
    FROM pg_temp.client_status_052_access_baseline) AS unrelated_access_preserved;
