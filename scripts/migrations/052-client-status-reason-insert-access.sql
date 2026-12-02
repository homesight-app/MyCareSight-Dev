-- The runner owns transaction, verification and ledger. Earlier SQL is immutable.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
  IF current_user<>'mycaresight_schema_owner'
    OR pg_has_role('mycaresight_app','mycaresight_schema_owner','MEMBER')
    OR pg_has_role('mycaresight_jobs','mycaresight_schema_owner','MEMBER') THEN
    RAISE EXCEPTION '052 requires isolated schema-owner execution.';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='public.internal_notes'::regclass
    AND relowner=current_user::regrole AND relrowsecurity AND relforcerowsecurity) THEN
    RAISE EXCEPTION '052 requires owned, forced-RLS internal notes.';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.internal_notes'::regclass
    AND attname='is_status_reason' AND atttypid='boolean'::regtype AND attnotnull AND NOT attisdropped)
    OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.internal_notes'::regclass
      AND tgname='retain_client_status_reason' AND tgenabled='O' AND NOT tgisinternal
      AND tgfoid='public.retain_client_status_reason()'::regprocedure) THEN
    RAISE EXCEPTION '052 requires the retained status-note foundation from 048.';
  END IF;
  IF NOT has_column_privilege('mycaresight_app','public.internal_notes','id','SELECT')
    OR EXISTS(SELECT 1 FROM unnest(ARRAY['agency_id','subject_type','subject_id','content','created_by']) col
      WHERE NOT has_column_privilege('mycaresight_app','public.internal_notes',col,'INSERT')) THEN
    RAISE EXCEPTION '052 requires existing scoped internal-note insert/read access.';
  END IF;
END $guard$;

CREATE TEMP TABLE client_status_052_access_baseline ON COMMIT DROP AS SELECT
  has_table_privilege('mycaresight_app','public.internal_notes','INSERT') AS app_table_insert,
  has_column_privilege('mycaresight_app','public.internal_notes','is_status_reason','UPDATE') AS app_marker_update,
  has_column_privilege('mycaresight_jobs','public.internal_notes','is_status_reason','INSERT') AS jobs_marker_insert;

-- Existing RLS still authenticates the creator and authorizes the exact subject.
-- The permanent-note trigger still forbids later edits/deletes of reason notes.
GRANT INSERT(is_status_reason) ON public.internal_notes TO mycaresight_app;
