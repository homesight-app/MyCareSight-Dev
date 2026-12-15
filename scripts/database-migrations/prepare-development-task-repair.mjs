// Offline preparation only. Never loads environment settings or opens a database.
import { randomUUID } from 'node:crypto'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const developmentBranch = 'br-orange-king-ak6x0qwa'
const reservedBranches = new Set([
  developmentBranch, 'br-nameless-thunder-akauizrh', 'br-cool-math-akloyox0',
  'br-raspy-sound-akbjvszs', 'br-dark-paper-akqyvnuq',
])
const preflight = () => readFileSync(resolve(root, 'scripts/database-migrations/care-foundation-preflight.sql'), 'utf8')
  .trim().replace(/;\s*$/, '')

export function buildDevelopmentTaskRepair(backupBranchId, mode, repairId = randomUUID()) {
  if (typeof backupBranchId !== 'string' || !/^br-[a-z0-9-]+$/.test(backupBranchId) || reservedBranches.has(backupBranchId))
    throw new Error('Supply the ID of a new recovery branch copied from regular Development, not an existing shared/test target.')
  if (!['preview', 'apply'].includes(mode)) throw new Error('Repair mode must be preview or apply.')
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(repairId))
    throw new Error('Repair ID must be a generated UUID.')
  const checks = preflight()
  return `-- ${mode.toUpperCase()}: one-off Development repair of four confirmed synthetic orphan tasks.
-- Verify recovery branch ${backupBranchId} exists, was copied from regular
-- Development before this cleanup, and is retained. Its existence/parent cannot
-- be verified by this offline generator or by SQL against another branch.
-- Execute the whole file in Neon SQL Editor as the authorized operator.
-- ${mode === 'preview' ? 'All writes, including audit inserts, are rolled back.' : 'This removes exactly four tasks and commits four non-content audit events.'}
-- No ledger receipts, grants, persistent tables or migration changes are made.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SET LOCAL search_path = pg_catalog, public;
DO $repair$
DECLARE task_count integer; visit_count integer; audit_count integer; failures jsonb;
BEGIN
  IF current_database() <> 'neondb'
    OR current_setting('neon.branch_id',true) IS DISTINCT FROM '${developmentBranch}' THEN
    RAISE EXCEPTION 'Wrong target: this repair is only for regular Development';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls))
    OR NOT has_table_privilege(current_user,'public.scheduled_visit_tasks','DELETE')
    OR NOT has_table_privilege(current_user,'public.audit_log','INSERT') THEN
    RAISE EXCEPTION 'Use the authorized read-all database operator with existing task-delete and audit-insert privileges';
  END IF;
  -- Same lock as the normal migration runner; locks also exclude racing parent,
  -- task and evidence writes until the checks/delete/audit transaction ends.
  PERFORM pg_advisory_xact_lock(5065711538674801::bigint);
  LOCK TABLE public.schema_migrations,public.scheduled_visits,public.scheduled_visit_tasks,
    public.visit_time_entries,public.visit_approvals,public.visit_financials,
    public.visit_corrections,public.internal_notes IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS(SELECT 1 FROM public.schema_migrations WHERE migration_id IN ('060','061','062','063'))
    OR EXISTS(SELECT 1 FROM pg_constraint WHERE connamespace='public'::regnamespace AND conname LIKE 'foundation_%') THEN
    RAISE EXCEPTION 'Expected regular Development before 060; inspect the ledger and schema before repairing';
  END IF;
  SELECT coalesce(jsonb_object_agg(checks.check_name,checks.failures) FILTER(WHERE checks.failures IS DISTINCT FROM 0),'{}'::jsonb)
    INTO failures FROM (${checks}) checks;
  IF failures <> '{"foundation_visit_task_visit":4}'::jsonb THEN
    RAISE EXCEPTION 'Preflight differs from the reviewed four-task issue (aggregate counts only): %',failures;
  END IF;
  CREATE TEMP TABLE care_orphan_task_candidates ON COMMIT DROP AS
    SELECT t.id,t.agency_id,t.scheduled_visit_id FROM public.scheduled_visit_tasks t
    WHERE t.agency_id IS NOT NULL AND t.scheduled_visit_id IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM public.scheduled_visits v WHERE v.id=t.scheduled_visit_id);
  SELECT count(*),count(DISTINCT scheduled_visit_id) INTO task_count,visit_count
    FROM pg_temp.care_orphan_task_candidates;
  IF task_count<>4 OR visit_count<>2 THEN
    RAISE EXCEPTION 'Expected exactly four orphan tasks spanning two missing visits';
  END IF;
  IF EXISTS(SELECT 1 FROM public.scheduled_visit_tasks t JOIN pg_temp.care_orphan_task_candidates c ON c.id=t.id
      WHERE t.completed_at IS NOT NULL OR nullif(btrim(t.notes),'') IS NOT NULL)
    OR EXISTS(SELECT 1 FROM public.visit_time_entries e JOIN pg_temp.care_orphan_task_candidates c ON c.scheduled_visit_id=e.scheduled_visit_id)
    OR EXISTS(SELECT 1 FROM public.visit_approvals e JOIN pg_temp.care_orphan_task_candidates c ON c.scheduled_visit_id=e.scheduled_visit_id)
    OR EXISTS(SELECT 1 FROM public.visit_financials e JOIN pg_temp.care_orphan_task_candidates c ON c.scheduled_visit_id=e.scheduled_visit_id)
    OR EXISTS(SELECT 1 FROM public.visit_corrections e JOIN pg_temp.care_orphan_task_candidates c ON c.scheduled_visit_id=e.scheduled_visit_id)
    OR EXISTS(SELECT 1 FROM public.internal_notes n WHERE n.subject_id IN (
      SELECT scheduled_visit_id FROM pg_temp.care_orphan_task_candidates UNION SELECT id FROM pg_temp.care_orphan_task_candidates)) THEN
    RAISE EXCEPTION 'Completion, task notes or related evidence exists; no automatic cleanup is permitted';
  END IF;
  WITH removed AS (
    DELETE FROM public.scheduled_visit_tasks t USING pg_temp.care_orphan_task_candidates c
    WHERE t.id=c.id AND t.agency_id=c.agency_id AND t.scheduled_visit_id=c.scheduled_visit_id
    RETURNING t.id,t.agency_id,t.scheduled_visit_id
  )
  INSERT INTO public.audit_log(id,agency_id,table_name,record_id,action,performed_by_user_id,details,created_at)
    SELECT gen_random_uuid(),agency_id,'scheduled_visit_tasks',id,'DELETE',NULL,
      jsonb_build_object('operation','development_orphan_visit_task_repair','repair_id','${repairId}',
        'backup_branch_id','${backupBranchId}','database_session_role',session_user,
        'database_execution_role',current_user,'reason_code','synthetic_unexecuted_orphan',
        'missing_visit_id',scheduled_visit_id),clock_timestamp() FROM removed;
  GET DIAGNOSTICS audit_count = ROW_COUNT;
  IF audit_count<>4 OR EXISTS(SELECT 1 FROM public.scheduled_visit_tasks t
    JOIN pg_temp.care_orphan_task_candidates c ON c.id=t.id) THEN
    RAISE EXCEPTION 'Task deletion/audit count did not match; roll back the repair';
  END IF;
  SELECT coalesce(jsonb_object_agg(checks.check_name,checks.failures) FILTER(WHERE checks.failures IS DISTINCT FROM 0),'{}'::jsonb)
    INTO failures FROM (${checks}) checks;
  IF failures<>'{}'::jsonb THEN
    RAISE EXCEPTION 'Post-repair preflight is not clean (aggregate counts only): %',failures;
  END IF;
END $repair$;
${mode === 'preview' ? `SELECT count(*) AS preview_deleted_tasks,count(*) AS preview_audit_events,'PREVIEW ONLY: transaction will roll back' AS mode
  FROM public.audit_log WHERE details->>'repair_id'='${repairId}';
ROLLBACK;
` : `COMMIT;
-- A calculated committed-state result, never an unconditional success label.
WITH failures AS (
  SELECT count(*) AS n FROM (${checks}) checks WHERE checks.failures IS DISTINCT FROM 0
), audits AS (
  SELECT count(*) AS n FROM public.audit_log WHERE table_name='scheduled_visit_tasks'
    AND action='DELETE' AND details->>'operation'='development_orphan_visit_task_repair'
    AND details->>'repair_id'='${repairId}' AND details->>'backup_branch_id'='${backupBranchId}'
)
SELECT current_database() = 'neondb'
  AND current_setting('neon.branch_id',true) IS NOT DISTINCT FROM '${developmentBranch}'
  AND audits.n=4 AND failures.n=0 AS repair_committed,
  audits.n AS audit_events,failures.n AS remaining_failed_checks,
  (SELECT count(*) FROM public.schema_migrations WHERE migration_id IN ('060','061','062','063')) AS foundation_ledger_rows
FROM audits CROSS JOIN failures;
`}`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2)
    if (args.length !== 2 || args[0] !== '--backup-branch-id')
      throw new Error('Usage: node scripts/database-migrations/prepare-development-task-repair.mjs --backup-branch-id <new-recovery-branch-id>')
    const repairId = randomUUID()
    const directory = resolve(root, 'node_modules/.cache')
    mkdirSync(directory, { recursive: true })
    for (const mode of ['preview', 'apply']) writeFileSync(
      resolve(directory, `development-orphan-tasks-${mode}.sql`),
      buildDevelopmentTaskRepair(args[1], mode, repairId), 'utf8',
    )
    console.log('Prepared development-orphan-tasks-preview.sql and development-orphan-tasks-apply.sql in node_modules/.cache. No database connection or SQL execution occurred.')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
