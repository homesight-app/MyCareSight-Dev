-- UAT-only, one-time repair before 060. The normal runner owns the transaction,
-- target verification, advisory lock and ledger receipt. Never enable for production.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$ BEGIN
  IF current_user<>'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL THEN
    RAISE EXCEPTION '059a requires the isolated Neon schema owner';
  END IF;
  LOCK TABLE public.scheduled_visits,public.scheduled_visit_tasks,public.agencies,
    public.visit_time_entries,public.visit_approvals,public.visit_financials,
    public.visit_corrections,public.internal_notes,public.audit_log IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS(SELECT 1 FROM pg_policy WHERE polname IN
      ('uat_orphan_repair_read','uat_orphan_repair_delete','uat_orphan_repair_audit')) THEN
    RAISE EXCEPTION '059a refuses pre-existing repair policies';
  END IF;
  IF EXISTS(SELECT 1 FROM public.schema_migrations WHERE migration_id IN ('060','061','062','063'))
    OR EXISTS(SELECT 1 FROM pg_constraint WHERE connamespace='public'::regnamespace AND left(conname,11)='foundation_')
    OR EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND left(relname,11)='foundation_')
    OR EXISTS(SELECT 1 FROM pg_policy WHERE polrelid IN (SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace)
      AND (left(polname,11)='foundation_' OR left(polname,5)='care_'))
    OR EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN
      ('protect_care_evidence','protect_executed_visit_deletion','protect_completed_visit_task','care_actor_can_read_client')) THEN
    RAISE EXCEPTION '059a expects the reviewed pre-foundation UAT schema; inspect partial changes before retrying';
  END IF;
  IF EXISTS(SELECT 1 FROM pg_constraint WHERE contype='f' AND confrelid='public.scheduled_visit_tasks'::regclass) THEN
    RAISE EXCEPTION '059a refuses unexpected task dependents; no cascading cleanup is permitted';
  END IF;
END $guard$;
-- Transaction-local owner visibility only; never disable RLS or grant app access.
DO $scope$ DECLARE relation regclass; BEGIN
  FOR relation IN SELECT c.oid::regclass FROM pg_class c WHERE c.oid IN (
    'public.scheduled_visits'::regclass,'public.scheduled_visit_tasks'::regclass,'public.agencies'::regclass,
    'public.visit_time_entries'::regclass,'public.visit_approvals'::regclass,'public.visit_financials'::regclass,
    'public.visit_corrections'::regclass,'public.internal_notes'::regclass,'public.audit_log'::regclass) LOOP
    IF (SELECT relowner<>current_user::regrole FROM pg_class WHERE oid=relation) THEN
      RAISE EXCEPTION '059a requires ownership of each repair/evidence relation';
    END IF;
    IF (SELECT relrowsecurity FROM pg_class WHERE oid=relation) THEN
      IF EXISTS(SELECT 1 FROM pg_policy WHERE polrelid=relation AND NOT polpermissive) THEN
        RAISE EXCEPTION '059a cannot establish complete evidence visibility under unexpected restrictive policies';
      END IF;
      EXECUTE format('CREATE POLICY uat_orphan_repair_read ON %s FOR SELECT TO mycaresight_schema_owner USING(true)',relation);
    END IF;
  END LOOP;
  IF (SELECT relrowsecurity FROM pg_class WHERE oid='public.scheduled_visit_tasks'::regclass) THEN
    CREATE POLICY uat_orphan_repair_delete ON public.scheduled_visit_tasks FOR DELETE TO mycaresight_schema_owner USING(true);
  END IF;
  IF (SELECT relrowsecurity FROM pg_class WHERE oid='public.audit_log'::regclass) THEN
    CREATE POLICY uat_orphan_repair_audit ON public.audit_log FOR INSERT TO mycaresight_schema_owner WITH CHECK(true);
  END IF;
END $scope$;
DO $repair$ DECLARE candidates integer; missing_visits integer; audited integer; BEGIN
  IF EXISTS(SELECT 1 FROM public.scheduled_visit_tasks t JOIN public.scheduled_visits v ON v.id=t.scheduled_visit_id
      WHERE t.agency_id IS NOT NULL AND t.agency_id IS DISTINCT FROM v.agency_id) THEN
    RAISE EXCEPTION '059a refuses agency-mismatched tasks; no ownership reassignment is permitted';
  END IF;
  CREATE TEMP TABLE uat_orphan_task_candidates ON COMMIT DROP AS
    SELECT t.id,t.agency_id,t.scheduled_visit_id FROM public.scheduled_visit_tasks t
    WHERE t.scheduled_visit_id IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM public.scheduled_visits v WHERE v.id=t.scheduled_visit_id);
  SELECT count(*),count(DISTINCT scheduled_visit_id) INTO candidates,missing_visits FROM pg_temp.uat_orphan_task_candidates;
  -- Upper bounds are the operator-reviewed UAT inventory, not an unbounded purge.
  IF candidates>15 OR missing_visits>5 OR EXISTS(SELECT 1 FROM pg_temp.uat_orphan_task_candidates c
      WHERE c.agency_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.agencies a WHERE a.id=c.agency_id)) THEN
    RAISE EXCEPTION '059a orphan inventory exceeds the reviewed scope or has unknown agency ownership';
  END IF;
  IF EXISTS(SELECT 1 FROM public.scheduled_visit_tasks t JOIN pg_temp.uat_orphan_task_candidates c ON c.id=t.id
      WHERE t.completed_at IS NOT NULL OR nullif(btrim(t.notes),'') IS NOT NULL)
    OR EXISTS(SELECT 1 FROM public.visit_time_entries e JOIN pg_temp.uat_orphan_task_candidates c ON c.scheduled_visit_id=e.scheduled_visit_id)
    OR EXISTS(SELECT 1 FROM public.visit_approvals e JOIN pg_temp.uat_orphan_task_candidates c ON c.scheduled_visit_id=e.scheduled_visit_id)
    OR EXISTS(SELECT 1 FROM public.visit_financials e JOIN pg_temp.uat_orphan_task_candidates c ON c.scheduled_visit_id=e.scheduled_visit_id)
    OR EXISTS(SELECT 1 FROM public.visit_corrections e JOIN pg_temp.uat_orphan_task_candidates c ON c.scheduled_visit_id=e.scheduled_visit_id)
    OR EXISTS(SELECT 1 FROM public.internal_notes n WHERE n.subject_id IN (
      SELECT scheduled_visit_id FROM pg_temp.uat_orphan_task_candidates UNION SELECT id FROM pg_temp.uat_orphan_task_candidates)) THEN
    RAISE EXCEPTION '059a found completion, notes or related evidence; no cleanup is permitted';
  END IF;
  WITH removed AS (
    DELETE FROM public.scheduled_visit_tasks t USING pg_temp.uat_orphan_task_candidates c
    WHERE t.id=c.id AND t.agency_id=c.agency_id AND t.scheduled_visit_id=c.scheduled_visit_id
    RETURNING t.id,t.agency_id,t.scheduled_visit_id
  ) INSERT INTO public.audit_log(id,agency_id,table_name,record_id,action,performed_by_user_id,details,created_at)
    SELECT gen_random_uuid(),agency_id,'scheduled_visit_tasks',id,'DELETE',NULL,
      jsonb_build_object('operation','uat_unused_orphan_visit_task_repair','migration_id','059a',
        'database_session_role',session_user,'database_execution_role',current_user,
        'reason_code','unused_unexecuted_orphan','missing_visit_id',scheduled_visit_id),clock_timestamp() FROM removed;
  GET DIAGNOSTICS audited = ROW_COUNT;
  IF audited<>candidates OR EXISTS(SELECT 1 FROM public.scheduled_visit_tasks t
      WHERE t.scheduled_visit_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.scheduled_visits v WHERE v.id=t.scheduled_visit_id)) THEN
    RAISE EXCEPTION '059a deletion/audit verification failed; roll back the entire migration batch';
  END IF;
END $repair$;
DO $remove_scope$ DECLARE relation regclass; BEGIN
  FOR relation IN SELECT polrelid::regclass FROM pg_policy WHERE polname='uat_orphan_repair_read' LOOP
    EXECUTE format('DROP POLICY uat_orphan_repair_read ON %s',relation);
  END LOOP;
  DROP POLICY IF EXISTS uat_orphan_repair_delete ON public.scheduled_visit_tasks;
  DROP POLICY IF EXISTS uat_orphan_repair_audit ON public.audit_log;
END $remove_scope$;
