// Offline preparation only. Never loads credentials or opens a database.
import { randomUUID } from 'node:crypto'
import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const developmentBranch = 'br-orange-king-ak6x0qwa'
const uatBranch = 'br-nameless-thunder-akauizrh'
const developmentTarget = { name: 'Development', label: 'regular Development', branch: developmentBranch, operation: 'development_synthetic_person_archive' }
const uatTarget = { name: 'UAT', label: 'UAT', branch: uatBranch, operation: 'uat_synthetic_person_archive' }
const reservedBranches = new Set([
  developmentBranch, 'br-nameless-thunder-akauizrh', 'br-cool-math-akloyox0',
  'br-raspy-sound-akbjvszs', 'br-dark-paper-akqyvnuq', 'br-lively-unit-akteec0u',
  'br-wild-fire-ake2ohxk',
])
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const flagKeys = ['linked_to_account', 'has_birth_date', 'has_hire_date', 'has_private_identifier', 'has_home_address', 'review_may_be_truncated']
const keys = ['database_name', 'connected_branch_id', 'agency_id', 'duplicate_group_id', 'contact_id', 'contacts_in_group', 'name_variant', 'total_duplicate_contacts', ...flagKeys].sort()

function reviewedRows(review, target) {
  if (!Array.isArray(review) || review.length !== 8) throw new Error('Supply the reviewed eight-contact diagnostic JSON.')
  const groups = new Map()
  const contacts = new Set()
  for (const row of review) {
    if (!row || Object.keys(row).sort().join(',') !== keys.join(',')
      || row.database_name !== 'neondb' || row.connected_branch_id !== target.branch
      || !['agency_id', 'duplicate_group_id', 'contact_id'].every(key => typeof row[key] === 'string' && uuid.test(row[key]))
      || !flagKeys.every(key => typeof row[key] === 'boolean')
      || row.linked_to_account || row.review_may_be_truncated || row.total_duplicate_contacts !== 8
      || ![3, 5].includes(row.contacts_in_group)
      || !(row.name_variant === null || Number.isInteger(row.name_variant) && row.name_variant >= 1 && row.name_variant <= row.contacts_in_group)
      || contacts.has(row.contact_id)) throw new Error(`Diagnostic differs from the reviewed unlinked ${target.name} test contacts; no SQL prepared.`)
    contacts.add(row.contact_id)
    const groupKey = row.agency_id + ':' + row.duplicate_group_id
    const group = groups.get(groupKey) ?? []
    group.push(row)
    groups.set(groupKey, group)
  }
  if (groups.size !== 2 || new Set(review.map(row => row.agency_id)).size !== 2
    || [...groups.values()].some(group => group.length !== group[0].contacts_in_group
      || group.some(row => row.contacts_in_group !== group.length)
      || group.map(row => row.contact_id).sort()[0] !== group[0].duplicate_group_id))
    throw new Error('Expected two reviewed groups of three and five contacts in separate agencies.')
  return review.map(row => Object.fromEntries(keys.map(key => [key, row[key]])))
}

function diagnosticQuery(file, marker) {
  const source = readFileSync(resolve(root, 'scripts/database-migrations', file), 'utf8')
  const start = source.indexOf(marker)
  if (start < 0 || !/COMMIT;\s*$/.test(source)) throw new Error('Diagnostic query boundary changed; review the generator.')
  return source.slice(start).replace(/;\s*COMMIT;\s*$/, '')
}

function buildPersonRepair(review, backupBranchId, mode, repairId, target) {
  const rows = reviewedRows(review, target)
  if (typeof backupBranchId !== 'string' || !/^br-[a-z0-9-]+$/.test(backupBranchId) || reservedBranches.has(backupBranchId)
    || target === uatTarget && backupBranchId === 'br-small-leaf-ak7qhgeq'
    || target === developmentTarget && backupBranchId === 'br-wispy-shadow-akp2svtu')
    throw new Error(`Supply a new retained recovery branch copied from ${target.label}, not a shared or prior test target.`)
  if (!['preview', 'apply'].includes(mode) || typeof repairId !== 'string' || !uuid.test(repairId))
    throw new Error('Invalid repair mode or generated repair ID.')
  const reviewQuery = diagnosticQuery('person-integrity-development-review.sql', 'WITH contacts AS (')
  const preflight = diagnosticQuery('person-integrity-preflight.sql', 'WITH grouped AS (')
  return `-- ${mode.toUpperCase()}: archive exactly eight reviewed synthetic ${target.name} contacts.
-- All eight leave the active contact list; no canonical person/role merge is inferred.
-- Original records, private fields and references are retained. No login changes.
-- Retain recovery branch ${backupBranchId}, copied from ${target.label} before
-- this operation. This offline generator cannot verify backup existence/parentage.
-- Execute this whole file in the ${target.label} Neon SQL Editor as its
-- authorized read-all operator. No connection strings are used by the generator.
-- ${mode === 'preview' ? 'The archive and audit inserts are rolled back.' : 'The archive and eight audit inserts are committed together.'}
-- No migration/ledger writes, grants, disabled triggers or RLS changes.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $target$
BEGIN
  IF current_database()<>'neondb' OR current_setting('neon.branch_id',true) IS DISTINCT FROM '${target.branch}' THEN
    RAISE EXCEPTION 'Wrong target: this repair is only for ${target.label}';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls))
    OR NOT has_table_privilege(current_user,'public.agency_key_staff','SELECT')
    OR NOT has_table_privilege(current_user,'public.agency_key_staff','UPDATE')
    OR NOT has_table_privilege(current_user,'public.audit_log','SELECT')
    OR NOT has_table_privilege(current_user,'public.audit_log','INSERT') THEN
    RAISE EXCEPTION 'Use the authorized read-all operator with existing contact-update and audit-insert privileges';
  END IF;
  PERFORM pg_advisory_xact_lock(5065711538674801::bigint);
END $target$;
LOCK TABLE public.schema_migrations,public.agency_key_staff,public.user_profiles IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE person_repair_expected ON COMMIT DROP AS
  SELECT * FROM jsonb_to_recordset('${JSON.stringify(rows)}'::jsonb) AS r(
    database_name text,connected_branch_id text,agency_id uuid,duplicate_group_id text,contact_id uuid,
    contacts_in_group bigint,name_variant bigint,linked_to_account boolean,has_birth_date boolean,
    has_hire_date boolean,has_private_identifier boolean,has_home_address boolean,
    total_duplicate_contacts bigint,review_may_be_truncated boolean);
CREATE TEMP TABLE person_repair_actual ON COMMIT DROP AS ${reviewQuery};
CREATE TEMP TABLE person_repair_before ON COMMIT DROP AS
  SELECT s.id,to_jsonb(s) AS original FROM public.agency_key_staff s JOIN pg_temp.person_repair_expected e
    ON e.contact_id=s.id AND e.agency_id=s.agency_id;
DO $archive$
DECLARE archived integer; audited integer; conflicts jsonb;
BEGIN
  IF EXISTS(SELECT 1 FROM public.schema_migrations WHERE migration_id='065') THEN
    RAISE EXCEPTION '065 is already recorded; inspect status instead of applying this repair';
  END IF;
  IF EXISTS(SELECT 1 FROM public.audit_log WHERE details->>'repair_id'='${repairId}') THEN
    RAISE EXCEPTION 'This repair ID already has audit evidence; inspect state before retrying';
  END IF;
  IF (SELECT count(*) FROM pg_temp.person_repair_before)<>8 OR EXISTS(
    (SELECT to_jsonb(e)-'database_name'-'connected_branch_id' FROM pg_temp.person_repair_expected e
      EXCEPT SELECT to_jsonb(a)-'database_name'-'connected_branch_id' FROM pg_temp.person_repair_actual a)
    UNION ALL
    (SELECT to_jsonb(a)-'database_name'-'connected_branch_id' FROM pg_temp.person_repair_actual a
      EXCEPT SELECT to_jsonb(e)-'database_name'-'connected_branch_id' FROM pg_temp.person_repair_expected e)
  ) THEN
    RAISE EXCEPTION 'Contact IDs, agencies, group membership or review flags changed; no archive permitted';
  END IF;
  IF EXISTS(SELECT 1 FROM public.user_profiles p JOIN public.agency_key_staff s
    ON p.agency_id=s.agency_id AND lower(btrim(p.email))=lower(btrim(s.email))
    JOIN pg_temp.person_repair_expected e ON e.contact_id=s.id
    WHERE p.role IN('company_owner','care_coordinator','staff_member')) THEN
    RAISE EXCEPTION 'A reviewed contact now matches an account; no archive permitted';
  END IF;
  UPDATE public.agency_key_staff s SET status='inactive',updated_at=clock_timestamp()
    FROM pg_temp.person_repair_expected e WHERE s.id=e.contact_id AND s.agency_id=e.agency_id
      AND s.status='active' AND s.user_profile_id IS NULL;
  GET DIAGNOSTICS archived=ROW_COUNT;
  IF archived<>8 OR EXISTS(SELECT 1 FROM pg_temp.person_repair_before b
    LEFT JOIN public.agency_key_staff s ON s.id=b.id
    WHERE s.id IS NULL OR s.status IS DISTINCT FROM 'inactive'
      OR (to_jsonb(s)-'status'-'updated_at') IS DISTINCT FROM (b.original-'status'-'updated_at')) THEN
    RAISE EXCEPTION 'Archive count or retained original fields differ; roll back';
  END IF;
  INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
    SELECT e.agency_id,'agency_key_staff',e.contact_id,'ARCHIVE_SYNTHETIC_CONTACT',NULL,
      jsonb_build_object('operation','${target.operation}','repair_id','${repairId}',
        'backup_branch_id','${backupBranchId}','reason_code','reviewed_conflicting_synthetic_contacts',
        'duplicate_group_id',e.duplicate_group_id,'database_session_role',session_user,'database_execution_role',current_user)
    FROM pg_temp.person_repair_expected e;
  GET DIAGNOSTICS audited=ROW_COUNT;
  IF audited<>8 THEN RAISE EXCEPTION 'Expected eight audit events; roll back'; END IF;
  SELECT to_jsonb(p)-'database_name'-'connected_branch_id' INTO conflicts FROM (${preflight}) p;
  IF EXISTS(SELECT 1 FROM jsonb_each(conflicts) f WHERE f.value<>'0'::jsonb) THEN
    RAISE EXCEPTION 'Post-repair preflight is not clear (aggregate counts only): %',conflicts;
  END IF;
END $archive$;
${mode === 'preview' ? `SELECT count(*)::integer AS preview_archived_contacts,
  count(*)::integer AS preview_audit_events,'PREVIEW ONLY: transaction will roll back' AS mode
  FROM public.audit_log WHERE details->>'repair_id'='${repairId}';
ROLLBACK;` : `COMMIT;
WITH audits AS (
  SELECT count(*)::integer AS n FROM public.audit_log
  WHERE table_name='agency_key_staff' AND action='ARCHIVE_SYNTHETIC_CONTACT'
    AND details->>'operation'='${target.operation}'
    AND details->>'repair_id'='${repairId}' AND details->>'backup_branch_id'='${backupBranchId}'
), retained AS (
  SELECT count(*)::integer AS n FROM public.agency_key_staff
  WHERE id IN(${rows.map(row => `'${row.contact_id}'::uuid`).join(',')}) AND status='inactive' AND user_profile_id IS NULL
), preflight AS (${preflight})
SELECT current_database()='neondb' AND current_setting('neon.branch_id',true) IS NOT DISTINCT FROM '${target.branch}'
  AND audits.n=8 AND retained.n=8 AND NOT EXISTS(
    SELECT 1 FROM jsonb_each(to_jsonb(preflight)-'database_name'-'connected_branch_id') f WHERE f.value<>'0'::jsonb
  ) AS repair_committed,retained.n AS archived_contacts,audits.n AS audit_events,
  (SELECT count(*)::integer FROM public.schema_migrations WHERE migration_id IN('064','065')) AS person_migration_ledger_rows
FROM audits CROSS JOIN retained CROSS JOIN preflight;`}
`
}

export function buildDevelopmentPersonRepair(review, backupBranchId, mode, repairId = randomUUID()) {
  return buildPersonRepair(review, backupBranchId, mode, repairId, developmentTarget)
}

export function buildUatPersonRepair(review, backupBranchId, mode, repairId = randomUUID()) {
  return buildPersonRepair(review, backupBranchId, mode, repairId, uatTarget)
}

export function preparePersonRepairFiles(environment, backupBranchId) {
  if (!['development', 'uat'].includes(environment)) throw new Error('Only separately reviewed Development or UAT synthetic repairs are supported.')
  const builder = environment === 'development' ? buildDevelopmentPersonRepair : buildUatPersonRepair
  const directory = resolve(root, 'node_modules/.cache')
  const review = JSON.parse(readFileSync(resolve(directory, `${environment}-person-review.json`), 'utf8'))
  const repairId = randomUUID()
  const outputs = ['preview', 'apply'].map(mode => ({
    file: resolve(directory, `${environment}-person-repair-${mode}.sql`),
    sql: builder(review, backupBranchId, mode, repairId),
  }))
  if (outputs.some(output => existsSync(output.file))) throw new Error('Prepared files already exist; retain/move them before generating a new repair.')
  mkdirSync(directory, { recursive: true })
  for (const output of outputs) writeFileSync(output.file, output.sql, { encoding: 'utf8', flag: 'wx' })
  console.log(`Prepared ${environment}-person-repair-preview.sql and ${environment}-person-repair-apply.sql in node_modules/.cache. No connection or SQL execution occurred. All eight reviewed contacts will be archived, with originals retained.`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2)
    if (args.length !== 2 || args[0] !== '--backup-branch-id')
      throw new Error('Usage: node scripts/database-migrations/prepare-development-person-repair.mjs --backup-branch-id <new-recovery-branch-id>')
    preparePersonRepairFiles('development', args[1])
  } catch {
    console.error('Person repair preparation failed. Supply the reviewed eight-record diagnostic and a new recovery branch ID; retain/move any previously generated files. No database connection occurred.')
    process.exitCode = 1
  }
}
