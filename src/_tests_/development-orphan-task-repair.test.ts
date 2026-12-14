/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const id = (n: number) => `74000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const agency = id(1), patient = id(2), visit = id(3), missing = id(4), secondMissing = id(5)
const recovery = 'br-synthetic-recovery', repair = id(99)
let db: PGlite
function build(mode = 'apply', backup = recovery) {
  return execFileSync(process.execPath, ['--input-type=module', '-e',
    `import {buildDevelopmentTaskRepair} from ${JSON.stringify(pathToFileURL(resolve('scripts/database-migrations/prepare-development-task-repair.mjs')).href)};
    process.stdout.write(buildDevelopmentTaskRepair(${JSON.stringify(backup)},${JSON.stringify(mode)},${JSON.stringify(repair)}));`,
  ], { encoding: 'utf8', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
}
// PGlite has a fixed local database name. Keep the real branch, role, count,
// evidence and transaction guards intact; no environment URL is ever loaded.
const sql = (mode = 'apply') => build(mode).replaceAll("current_database() <> 'neondb'", "current_database() <> 'postgres'")
  .replaceAll("current_database() = 'neondb'", "current_database() = 'postgres'")
async function execute(mode = 'apply') {
  try { return await db.exec(sql(mode)) } catch (error) { await db.exec('ROLLBACK'); throw error }
}
async function counts() {
  return (await db.query<{ tasks: number; audits: number; receipts: number }>(`SELECT
    (SELECT count(*)::int FROM scheduled_visit_tasks) AS tasks,
    (SELECT count(*)::int FROM audit_log WHERE details->>'repair_id'='${repair}') AS audits,
    (SELECT count(*)::int FROM schema_migrations WHERE migration_id IN ('060','061','062','063')) AS receipts`)).rows[0]
}
beforeAll(async () => {
  db = new PGlite()
  await db.exec('CREATE ROLE mycaresight_schema_owner NOSUPERUSER NOBYPASSRLS; CREATE ROLE mycaresight_app NOSUPERUSER NOBYPASSRLS; CREATE ROLE mycaresight_jobs NOSUPERUSER NOBYPASSRLS;')
}, 60000)
beforeEach(async () => {
  await db.exec('RESET ROLE;DROP SCHEMA public CASCADE;CREATE SCHEMA public AUTHORIZATION mycaresight_schema_owner;SET ROLE mycaresight_schema_owner;')
  await db.exec(readFileSync('src/_tests_/fixtures/care-foundation.sql', 'utf8'))
  await db.exec(`CREATE TABLE schema_migrations(migration_id text PRIMARY KEY);
    INSERT INTO schema_migrations VALUES('057'),('058'),('059');
    INSERT INTO agencies(id) VALUES('${agency}'); INSERT INTO patients(id,agency_id) VALUES('${patient}','${agency}');
    INSERT INTO scheduled_visits(id,agency_id,patient_id,status) VALUES('${visit}','${agency}','${patient}','scheduled');
    INSERT INTO scheduled_visit_tasks(id,agency_id,scheduled_visit_id) VALUES
      ('${id(10)}','${agency}','${missing}'),('${id(11)}','${agency}','${missing}'),
      ('${id(12)}','${agency}','${secondMissing}'),('${id(13)}','${agency}','${secondMissing}'),
      ('${id(14)}','${agency}','${visit}');
    GRANT SELECT,INSERT ON audit_log TO mycaresight_app;
    BEGIN;${readFileSync('scripts/migrations/059-append-only-audit-history.sql', 'utf8')}COMMIT;
    RESET ROLE;SELECT set_config('neon.branch_id','br-orange-king-ak6x0qwa',false);`)
})
afterAll(async () => { await db?.close() })

test('preview exercises deletion and auditing but rolls both back', async () => {
  const results = await execute('preview')
  expect(results.flatMap(result => result.rows)).toContainEqual({ preview_deleted_tasks: 4, preview_audit_events: 4, mode: 'PREVIEW ONLY: transaction will roll back' })
  expect(await counts()).toEqual({ tasks: 5, audits: 0, receipts: 0 })
})
test('apply removes only the four orphans, audits without row contents, and leaves the migration ledger unchanged', async () => {
  const results = await execute()
  expect(results.at(-1)?.rows).toEqual([{ repair_committed: true, audit_events: 4, remaining_failed_checks: 0, foundation_ledger_rows: 0 }])
  expect(await counts()).toEqual({ tasks: 1, audits: 4, receipts: 0 })
  expect((await db.query('SELECT id FROM scheduled_visit_tasks')).rows).toEqual([{ id: id(14) }])
  const audit = (await db.query<{ action: string; performed_by_user_id: null; details: Record<string, unknown> }>(`SELECT action,performed_by_user_id,details FROM audit_log ORDER BY record_id`)).rows
  expect(audit).toHaveLength(4)
  expect(audit.every(row => row.action === 'DELETE' && row.performed_by_user_id === null
    && row.details.backup_branch_id === recovery && row.details.database_session_role === 'postgres')).toBe(true)
  expect(audit.every(row => !('notes' in row.details) && !('completed_at' in row.details))).toBe(true)
  await expect(execute()).rejects.toThrow('Preflight differs')
  expect(await counts()).toEqual({ tasks: 1, audits: 4, receipts: 0 })
})
test.each(['br-nameless-thunder-akauizrh', 'br-cool-math-akloyox0', 'br-raspy-sound-akbjvszs', 'br-dark-paper-akqyvnuq'])('the SQL refuses another target: %s', async branch => {
  await db.query("SELECT set_config('neon.branch_id',$1,false)", [branch])
  await expect(execute()).rejects.toThrow('Wrong target')
  expect(await counts()).toEqual({ tasks: 5, audits: 0, receipts: 0 })
})
test.each(['br-orange-king-ak6x0qwa', 'br-raspy-sound-akbjvszs', 'br-dark-paper-akqyvnuq', "br-';DELETE FROM patients;--", ''])('offline preparation refuses a non-recovery backup ID: %s', backup => {
  expect(() => build('apply', backup)).toThrow()
})
test.each([
  `UPDATE scheduled_visit_tasks SET completed_at=now() WHERE id='${id(10)}'`,
  `UPDATE scheduled_visit_tasks SET notes='Synthetic retained history' WHERE id='${id(10)}'`,
  `INSERT INTO internal_notes(agency_id,subject_type,subject_id,content) VALUES('${agency}','visit','${missing}','Synthetic history')`,
  `INSERT INTO internal_notes(agency_id,subject_type,subject_id,content) VALUES('${agency}','visit_task','${id(10)}','Synthetic task history')`,
])('completion or retained notes block removal (%#)', async mutation => {
  await db.exec(mutation)
  await expect(execute()).rejects.toThrow(/related evidence exists|Preflight differs/)
  expect(await counts()).toEqual({ tasks: 5, audits: 0, receipts: 0 })
})
test.each(['visit_time_entries', 'visit_approvals', 'visit_financials', 'visit_corrections'])('related %s prevents a cleanup even with zero completed tasks', async table => {
  // Simulate historical corruption; remove only this synthetic fixture's parent
  // FK so evidence can exist for a missing visit. Real guards are unchanged.
  await db.exec(`DO $$ DECLARE fk record;BEGIN FOR fk IN SELECT conname FROM pg_constraint WHERE conrelid='public.${table}'::regclass AND confrelid='public.scheduled_visits'::regclass LOOP
    EXECUTE format('ALTER TABLE public.${table} DROP CONSTRAINT %I',fk.conname);END LOOP;END $$;
    INSERT INTO ${table}(agency_id,scheduled_visit_id) VALUES('${agency}','${missing}')`)
  await expect(execute()).rejects.toThrow()
  expect(await counts()).toEqual({ tasks: 5, audits: 0, receipts: 0 })
})
test('audit failure rolls the deletion back', async () => {
  await db.exec(`CREATE FUNCTION fail_synthetic_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic audit unavailable';END $$;
    CREATE TRIGGER fail_synthetic_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION fail_synthetic_audit()`)
  await expect(execute()).rejects.toThrow('Synthetic audit unavailable')
  expect(await counts()).toEqual({ tasks: 5, audits: 0, receipts: 0 })
})
test('another inconsistency stops the entire repair', async () => {
  await db.exec(`INSERT INTO patient_addresses(agency_id,patient_id) VALUES('${agency}','${id(88)}')`)
  await expect(execute()).rejects.toThrow('Preflight differs')
  expect(await counts()).toEqual({ tasks: 5, audits: 0, receipts: 0 })
})
test('a changed orphan count is not silently accepted', async () => {
  await db.exec(`DELETE FROM scheduled_visit_tasks WHERE id='${id(10)}'`)
  await expect(execute()).rejects.toThrow('Preflight differs')
  expect(await counts()).toEqual({ tasks: 4, audits: 0, receipts: 0 })
})
test('a partial or already recorded foundation is refused', async () => {
  await db.exec("INSERT INTO schema_migrations VALUES('060')")
  await expect(execute()).rejects.toThrow('Expected regular Development before 060')
  expect(await counts()).toEqual({ tasks: 5, audits: 0, receipts: 1 })
})
test('an existing partial constraint without a receipt is also refused', async () => {
  await db.exec('ALTER TABLE scheduled_visit_tasks ADD CONSTRAINT foundation_partial CHECK(true) NOT VALID')
  await expect(execute()).rejects.toThrow('Expected regular Development before 060')
  expect(await counts()).toEqual({ tasks: 5, audits: 0, receipts: 0 })
})
test('four orphans spanning a different number of missing visits are refused', async () => {
  await db.exec(`UPDATE scheduled_visit_tasks SET scheduled_visit_id='${id(77)}' WHERE id='${id(10)}'`)
  await expect(execute()).rejects.toThrow('spanning two missing visits')
  expect(await counts()).toEqual({ tasks: 5, audits: 0, receipts: 0 })
})
test('an application role cannot perform an operator cleanup', async () => {
  await db.exec('SET ROLE mycaresight_app')
  await expect(execute()).rejects.toThrow('authorized read-all database operator')
  await db.exec('RESET ROLE')
  expect(await counts()).toEqual({ tasks: 5, audits: 0, receipts: 0 })
})
