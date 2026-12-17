/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const source = (name: string) => readFileSync(`scripts/migrations/${name}.sql`, 'utf8')
const repair = source('059a-uat-unused-orphan-visit-tasks')
const verifier = source('059a-verify-uat-unused-orphan-visit-tasks')
const id = (n: number) => `75000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const agency=id(1), other=id(2), patient=id(3), visit=id(4), missing=id(5), task=id(10)
const foundation=['060-care-parent-integrity','061-care-evidence-retention','062-care-child-row-security','063-care-domain-and-read-indexes']
let db: PGlite
async function apply(sql=repair) {
  try { await db.exec(`BEGIN;SET LOCAL ROLE mycaresight_schema_owner;${sql}COMMIT;`) }
  catch (error) { await db.exec('ROLLBACK'); throw error }
}
async function counts() {
  await db.exec('RESET ROLE')
  return (await db.query(`SELECT (SELECT count(*)::int FROM scheduled_visit_tasks) AS tasks,
    (SELECT count(*)::int FROM audit_log WHERE details->>'migration_id'='059a') AS audits,
    (SELECT count(*)::int FROM pg_policy WHERE polname LIKE 'uat_orphan_repair_%') AS policies`)).rows[0]
}
beforeAll(async () => {
  db=new PGlite()
  await db.exec('CREATE ROLE mycaresight_schema_owner NOSUPERUSER NOBYPASSRLS;CREATE ROLE mycaresight_app NOSUPERUSER NOBYPASSRLS;CREATE ROLE mycaresight_jobs NOSUPERUSER NOBYPASSRLS;')
},60000)
beforeEach(async () => {
  await db.exec('RESET ROLE;DROP SCHEMA public CASCADE;CREATE SCHEMA public AUTHORIZATION mycaresight_schema_owner;GRANT USAGE ON SCHEMA public TO mycaresight_app,mycaresight_jobs;SET ROLE mycaresight_schema_owner;')
  await db.exec(readFileSync('src/_tests_/fixtures/care-foundation.sql','utf8'))
  await db.exec(`CREATE TABLE schema_migrations(migration_id text PRIMARY KEY);
    INSERT INTO schema_migrations VALUES('057'),('058'),('059');
    INSERT INTO agencies(id) VALUES('${agency}'),('${other}');INSERT INTO patients(id,agency_id) VALUES('${patient}','${agency}');
    INSERT INTO scheduled_visits(id,agency_id,patient_id,status) VALUES('${visit}','${agency}','${patient}','scheduled');
    INSERT INTO scheduled_visit_tasks(id,agency_id,scheduled_visit_id) VALUES
      ('${task}','${agency}','${missing}'),('${id(11)}','${agency}','${visit}');
    GRANT SELECT,INSERT ON audit_log TO mycaresight_app;`)
  await apply(source('059-append-only-audit-history'))
})
afterAll(async () => { await db?.close() })

test('only unused missing-parent tasks are deleted, with identifier-only audit evidence and no persistent access',async()=>{
  await apply()
  expect(await counts()).toEqual({tasks:1,audits:1,policies:0})
  const rows=(await db.query<{details:Record<string,unknown>;performed_by_user_id:null;record_id:string}>("SELECT details,performed_by_user_id,record_id FROM audit_log WHERE details->>'migration_id'='059a'")).rows
  expect(rows[0].record_id).toBe(task)
  expect(rows[0].performed_by_user_id).toBeNull()
  expect(Object.keys(rows[0].details).sort()).toEqual(['database_execution_role','database_session_role','migration_id','missing_visit_id','operation','reason_code'])
  await db.exec('SET ROLE mycaresight_schema_owner')
  expect(Object.values((await db.query<Record<string,boolean>>(verifier)).rows[0]).every(value=>value===true)).toBe(true)
  await apply() // clean-target SQL no-op; the real runner executes once via its receipt
  expect(await counts()).toEqual({tasks:1,audits:1,policies:0})
})
test('all 15 reviewed tasks across five missing visits can be repaired',async()=>{
  await db.exec(`DELETE FROM scheduled_visit_tasks WHERE id='${task}';INSERT INTO scheduled_visit_tasks(id,agency_id,scheduled_visit_id)
    SELECT ('75000000-0000-4000-8000-'||lpad((100+n)::text,12,'0'))::uuid,'${agency}',
      ('75000000-0000-4000-8000-'||lpad((200+n/3)::text,12,'0'))::uuid FROM generate_series(0,14) n`)
  await apply()
  expect(await counts()).toEqual({tasks:1,audits:15,policies:0})
})
test.each([
  `UPDATE scheduled_visit_tasks SET completed_at=now() WHERE id='${task}'`,
  `UPDATE scheduled_visit_tasks SET notes='Synthetic history' WHERE id='${task}'`,
  `INSERT INTO internal_notes(subject_id) VALUES('${missing}')`,
  `INSERT INTO internal_notes(subject_id) VALUES('${task}')`,
])('completion and notes stop cleanup (%#)',async mutation=>{
  await db.exec(mutation);await expect(apply()).rejects.toThrow('related evidence')
  expect(await counts()).toEqual({tasks:2,audits:0,policies:0})
})
test.each(['visit_time_entries','visit_approvals','visit_financials','visit_corrections'])('retains tasks with %s evidence',async table=>{
  await db.exec(`DO $$ DECLARE fk record;BEGIN FOR fk IN SELECT conname FROM pg_constraint WHERE conrelid='public.${table}'::regclass AND confrelid='public.scheduled_visits'::regclass LOOP
    EXECUTE format('ALTER TABLE public.${table} DROP CONSTRAINT %I',fk.conname);END LOOP;END $$;
    INSERT INTO ${table}(agency_id,scheduled_visit_id) VALUES('${agency}','${missing}')`)
  await expect(apply()).rejects.toThrow('related evidence')
  expect(await counts()).toEqual({tasks:2,audits:0,policies:0})
})
test('agency mismatch, even on a different existing visit, stops all deletion',async()=>{
  await db.exec(`UPDATE scheduled_visit_tasks SET agency_id='${other}' WHERE id='${id(11)}'`)
  await expect(apply()).rejects.toThrow('agency-mismatched')
  expect(await counts()).toEqual({tasks:2,audits:0,policies:0})
})
test('unknown candidate agency fails closed',async()=>{
  await db.exec(`UPDATE scheduled_visit_tasks SET agency_id=NULL WHERE id='${task}'`)
  await expect(apply()).rejects.toThrow('unknown agency')
  expect(await counts()).toEqual({tasks:2,audits:0,policies:0})
})
test('larger unreviewed orphan inventory is refused',async()=>{
  await db.exec(`INSERT INTO scheduled_visit_tasks(agency_id,scheduled_visit_id) SELECT '${agency}','${missing}' FROM generate_series(1,15)`)
  await expect(apply()).rejects.toThrow('reviewed scope')
  expect(await counts()).toEqual({tasks:17,audits:0,policies:0})
})
test.each([
  "INSERT INTO schema_migrations VALUES('060')",
  'ALTER TABLE scheduled_visit_tasks ADD CONSTRAINT foundation_partial CHECK(true) NOT VALID',
  'CREATE INDEX foundation_partial ON scheduled_visit_tasks(id)',
  'CREATE POLICY care_partial ON scheduled_visit_tasks USING(true)',
])('unexpected partial foundation state is refused (%#)',async mutation=>{
  await db.exec(mutation);await expect(apply()).rejects.toThrow('pre-foundation')
  expect(await counts()).toEqual({tasks:2,audits:0,policies:0})
})
test('unexpected incoming task FK cannot cause a cascading purge',async()=>{
  await db.exec(`CREATE TABLE synthetic_task_evidence(task_id uuid REFERENCES scheduled_visit_tasks(id) ON DELETE CASCADE)`)
  await expect(apply()).rejects.toThrow('unexpected task dependents')
  expect(await counts()).toEqual({tasks:2,audits:0,policies:0})
})
test('audit insertion failure rolls task deletion back',async()=>{
  await db.exec("CREATE FUNCTION synthetic_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic audit failed';END $$;CREATE TRIGGER synthetic_audit_failure BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION synthetic_audit_failure()")
  await expect(apply()).rejects.toThrow('Synthetic audit failed')
  expect(await counts()).toEqual({tasks:2,audits:0,policies:0})
})
test('forced RLS cannot hide completion/history from migration checks',async()=>{
  for(const table of ['scheduled_visits','scheduled_visit_tasks','agencies','internal_notes','audit_log','visit_time_entries','visit_approvals','visit_financials','visit_corrections'])
    await db.exec(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`)
  await db.exec(`RESET ROLE;INSERT INTO internal_notes(subject_id) VALUES('${missing}')`)
  await expect(apply()).rejects.toThrow('related evidence')
  expect(await counts()).toEqual({tasks:2,audits:0,policies:0})
})
test('forced-RLS cleanup succeeds without granting runtime access or leaving owner policies',async()=>{
  for(const table of ['scheduled_visits','scheduled_visit_tasks','agencies','internal_notes','audit_log','visit_time_entries','visit_approvals','visit_financials','visit_corrections'])
    await db.exec(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`)
  await apply();expect(await counts()).toEqual({tasks:1,audits:1,policies:0})
})
test('restrictive evidence policies cannot hide history behind temporary permissive owner access',async()=>{
  await db.exec(`INSERT INTO internal_notes(subject_id) VALUES('${missing}');
    ALTER TABLE internal_notes ENABLE ROW LEVEL SECURITY;ALTER TABLE internal_notes FORCE ROW LEVEL SECURITY;
    CREATE POLICY synthetic_restrictive ON internal_notes AS RESTRICTIVE FOR SELECT TO PUBLIC USING(false)`)
  await expect(apply()).rejects.toThrow('complete evidence visibility')
  expect(await counts()).toEqual({tasks:2,audits:0,policies:0})
})
test('later 060 validation failure rolls repair/audits/DDL back as one runner batch',async()=>{
  await db.exec(`INSERT INTO patient_addresses(agency_id,patient_id) VALUES('${agency}','${id(999)}')`)
  await expect(apply(repair+source(foundation[0]))).rejects.toThrow('foundation_address_patient')
  expect(await counts()).toEqual({tasks:2,audits:0,policies:0})
})
test('repair plus unchanged 060-063 completes and all five verifiers pass',async()=>{
  await apply(repair+foundation.map(source).join('\n'))
  await db.exec('SET ROLE mycaresight_schema_owner')
  for(const name of ['059a-verify-uat-unused-orphan-visit-tasks',...foundation.map(x=>x.replace(/^(\d+)-/,'$1-verify-'))])
    expect(Object.values((await db.query<Record<string,boolean>>(source(name))).rows[0]).every(value=>value===true)).toBe(true)
  expect(await counts()).toEqual({tasks:1,audits:1,policies:0})
},30000)
test('manifest limits repair to UAT and orders it before 060 without changing Development pending work',()=>{
  const manifest=JSON.parse(readFileSync('scripts/database-migrations/manifest.json','utf8'))
  const entries=manifest.managedMigrations as Array<{id:string;environments:string[]}>
  expect(entries.find(x=>x.id==='059a')?.environments).toEqual(['uat'])
  expect(entries.findIndex(x=>x.id==='059a')).toBe(entries.findIndex(x=>x.id==='060')-1)
  expect(entries.filter(x=>x.environments.includes('development')).some(x=>x.id==='059a')).toBe(false)
})
test('offline UAT clone rehearsal includes repair before 060 and calculated five-verifier evidence',()=>{
  const script=pathToFileURL(resolve('scripts/database-migrations/create-care-foundation-test-bundle.mjs')).href
  const sql=execFileSync(process.execPath,['--input-type=module','-e',`import {buildCareFoundationTestBundle} from ${JSON.stringify(script)};process.stdout.write(buildCareFoundationTestBundle('br-synthetic-uat-rehearsal',true))`],{encoding:'utf8',windowsHide:true})
  expect(sql.indexOf('-- Migration 059a')).toBeLessThan(sql.indexOf('-- Migration 060'))
  expect(sql).toContain('count(*)=5')
  expect(sql).toContain('059a and 060-063 verified')
})
test('complete generated UAT rehearsal repairs data and calculates committed evidence without ledger adoption',async()=>{
  const script=pathToFileURL(resolve('scripts/database-migrations/create-care-foundation-test-bundle.mjs')).href
  const sql=execFileSync(process.execPath,['--input-type=module','-e',`import {buildCareFoundationTestBundle} from ${JSON.stringify(script)};process.stdout.write(buildCareFoundationTestBundle('br-synthetic-uat-rehearsal',true))`],{encoding:'utf8',windowsHide:true})
    .replaceAll("'neondb'","'postgres'")
  await db.exec("RESET ROLE;SELECT set_config('neon.branch_id','br-synthetic-uat-rehearsal',false)")
  const results=await db.exec(sql)
  expect(results.at(-1)?.rows).toEqual([{verified:true,failed_migrations:[],test_result:'059a and 060-063 verified on the isolated test branch; no ledger receipts created'}])
  expect((await db.query("SELECT count(*)::int AS n FROM schema_migrations WHERE migration_id IN ('059a','060','061','062','063')")).rows).toEqual([{n:0}])
  expect(await counts()).toEqual({tasks:1,audits:1,policies:0})
},30000)
test('normal runner state through foundation 063 includes repair before foundation only for UAT',()=>{
  const controlModule=pathToFileURL(resolve('scripts/database-migrations/migration-control.mjs')).href
  const result=execFileSync(process.execPath,['--input-type=module','-e',`
    import {loadManifest,assessMigrationState} from ${JSON.stringify(controlModule)};
    const loaded=await loadManifest();
    // This scenario covers the repair/foundation release. Later migrations have
    // independent ledger tests and must not change this fixture's expected tail.
    const manifest={...loaded,managedMigrations:loaded.managedMigrations.filter(m=>m.id==='059a'||Number(m.id)<=63)};
    const receipt=m=>({migration_id:m.id,file_name:m.file,checksum_sha256:m.checksumSha256,is_baseline:false});
    const baseline={migration_id:manifest.legacyBaseline.recordId,is_baseline:true};
    const old=manifest.managedMigrations.filter(m=>m.id!=='059a'&&Number(m.id)<60).map(receipt);
    const all=manifest.managedMigrations.filter(m=>m.id!=='059a').map(receipt);
    process.stdout.write(JSON.stringify({uat:assessMigrationState(manifest,[baseline,...old],'uat').pending.map(m=>m.id),
      dev:assessMigrationState(manifest,[baseline,...all],'development').pending.map(m=>m.id),
      prod:assessMigrationState(manifest,[baseline,...old],'production').pending.map(m=>m.id)}));
  `],{encoding:'utf8',windowsHide:true})
  expect(JSON.parse(result)).toEqual({uat:['059a','060','061','062','063'],dev:[],prod:['060','061','062','063']})
})

test('066 remains pending in each environment until its own ledger contains a matching receipt',()=>{
  const controlModule=pathToFileURL(resolve('scripts/database-migrations/migration-control.mjs')).href
  const result=execFileSync(process.execPath,['--input-type=module','-e',`
    import {loadManifest,assessMigrationState} from ${JSON.stringify(controlModule)};
    const manifest=await loadManifest();
    const receipt=m=>({migration_id:m.id,file_name:m.file,checksum_sha256:m.checksumSha256,is_baseline:false});
    const baseline={migration_id:manifest.legacyBaseline.recordId,is_baseline:true};
    const migration=manifest.managedMigrations.find(m=>m.id==='066');
    process.stdout.write(JSON.stringify(['development','uat','production-staging','production'].map(environment=>{
      const applied=[baseline,...manifest.managedMigrations.filter(m=>m.id!=='066'&&m.environments.includes(environment)).map(receipt)];
      const pending=assessMigrationState(manifest,applied,environment);
      const completed=assessMigrationState(manifest,[...applied,receipt(migration)],environment);
      return {environment,pending:pending.pending.map(m=>m.id),completed:completed.pending.map(m=>m.id),drifted:completed.drifted};
    })));
  `],{encoding:'utf8',windowsHide:true})
  expect(JSON.parse(result)).toEqual(['development','uat','production-staging','production']
    .map(environment=>({environment,pending:['066'],completed:[],drifted:[]})))
})
