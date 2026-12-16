/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'

const id = (n: number) => `76000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A=id(1),B=id(2),repair=id(99),backup='br-synthetic-person-recovery'
const developmentReview=Array.from({length:8},(_,i)=>({
  database_name:'neondb',connected_branch_id:'br-orange-king-ak6x0qwa',agency_id:i<3?A:B,
  duplicate_group_id:id(i<3?10:13),contact_id:id(10+i),contacts_in_group:i<3?3:5,
  name_variant:i<3?i+1:i===3?2:i===4?4:i===5||i===6?1:3,
  linked_to_account:false,has_birth_date:[3,5,6].includes(i),has_hire_date:false,
  has_private_identifier:false,has_home_address:[3,5,6].includes(i),total_duplicate_contacts:8,review_may_be_truncated:false,
}))
describe.each([
  ['development','br-orange-king-ak6x0qwa',['br-nameless-thunder-akauizrh','br-cool-math-akloyox0','br-raspy-sound-akbjvszs']],
  ['uat','br-nameless-thunder-akauizrh',['br-orange-king-ak6x0qwa','br-cool-math-akloyox0','br-raspy-sound-akbjvszs']],
] as const)('%s synthetic contact repair',(environment,targetBranch,otherTargets)=>{
const review=developmentReview.map(row=>({...row,connected_branch_id:targetBranch}))
const builder=environment==='development'?'buildDevelopmentPersonRepair':'buildUatPersonRepair'
let db:PGlite
const build=(mode='apply',rows:unknown=review,recovery=backup)=>execFileSync(process.execPath,[
  '--input-type=module','-e',`import {${builder}} from ${JSON.stringify(pathToFileURL(resolve('scripts/database-migrations/prepare-development-person-repair.mjs')).href)};
  process.stdout.write(${builder}(${JSON.stringify(rows)},${JSON.stringify(recovery)},${JSON.stringify(mode)},${JSON.stringify(repair)}));`,
],{encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe']})
// PGlite's fixed database is postgres. Exercise the literal neondb guard separately.
const localSQL=(mode='apply')=>build(mode).replaceAll("current_database()<>'neondb'","current_database()<>'postgres'")
  .replaceAll("current_database()='neondb'","current_database()='postgres'")
async function execute(mode='apply') {
  try{return await db.exec(localSQL(mode))}catch(error){await db.exec('ROLLBACK');throw error}
}
const counts=async()=>(await db.query<{active:number;inactive:number;audits:number;receipts:number}>(`SELECT
  (SELECT count(*)::int FROM agency_key_staff WHERE status='active') active,
  (SELECT count(*)::int FROM agency_key_staff WHERE status='inactive') inactive,
  (SELECT count(*)::int FROM audit_log) audits,(SELECT count(*)::int FROM schema_migrations) receipts`)).rows[0]
beforeAll(async()=>{
  db=new PGlite()
  await db.exec('CREATE ROLE mycaresight_app NOSUPERUSER NOBYPASSRLS;')
},60000)
beforeEach(async()=>{
  await db.exec(`ROLLBACK;RESET ROLE;DROP SCHEMA public CASCADE;CREATE SCHEMA public;
    CREATE TABLE schema_migrations(migration_id text PRIMARY KEY);INSERT INTO schema_migrations VALUES('063');
    CREATE TABLE user_profiles(id uuid PRIMARY KEY,agency_id uuid,email text,role text,full_name text,phone text);
    CREATE TABLE agency_key_staff(id uuid PRIMARY KEY,agency_id uuid,user_profile_id uuid,email text,full_legal_name text,
      telephone text,status text DEFAULT 'active',created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),officer_roles text[],officer_role text DEFAULT '',
      ownership_percentage text,is_licensed boolean,license_type text,professional_license_number text,employment_type text,
      date_of_birth date,date_of_hire date,ssn_encrypted text,ssn_last4 text,ssn_key_id text,
      home_address_street text,home_address_city text,home_address_state text,home_address_zip text);
    CREATE TABLE audit_log(id uuid DEFAULT gen_random_uuid(),agency_id uuid,table_name text,record_id uuid,action text,performed_by_user_id uuid,details jsonb);
    ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
    SELECT set_config('neon.branch_id','${targetBranch}',false);`)
  for(const [i,row] of review.entries())await db.query(`INSERT INTO agency_key_staff(id,agency_id,email,full_legal_name,date_of_birth,home_address_city,officer_roles)
    VALUES($1,$2,$3,$4,$5,$6,ARRAY['president'])`,[row.contact_id,row.agency_id,i<3?' First@Example.Invalid ':'second@example.invalid',
    'Synthetic '+String(row.name_variant),row.has_birth_date?'1990-01-01':null,row.has_home_address?'Synthetic City':null])
  await db.query("INSERT INTO agency_key_staff(id,agency_id,email,full_legal_name) VALUES($1,$2,'unrelated@example.invalid','Synthetic Unrelated')",[id(20),A])
  await db.query("INSERT INTO user_profiles VALUES($1,$2,'unrelated-account@example.invalid','company_owner','Synthetic Account',NULL)",[id(30),A])
})
afterAll(async()=>{await db.close()})

test('preview rolls back all eight archives and audits, retaining every original field',async()=>{
  const original=(await db.query('SELECT * FROM agency_key_staff ORDER BY id')).rows
  const result=await execute('preview')
  expect(result.flatMap(r=>r.rows)).toContainEqual({preview_archived_contacts:8,preview_audit_events:8,mode:'PREVIEW ONLY: transaction will roll back'})
  expect(await counts()).toEqual({active:9,inactive:0,audits:0,receipts:1})
  expect((await db.query('SELECT * FROM agency_key_staff ORDER BY id')).rows).toEqual(original)
})
test('apply archives only reviewed IDs, preserves private/original fields and accounts, audits IDs, and permits unchanged 065',async()=>{
  const original=(await db.query<{id:string;record:Record<string,unknown>}>("SELECT id,to_jsonb(s)-'status'-'updated_at' record FROM agency_key_staff s ORDER BY id")).rows
  const accounts=(await db.query('SELECT * FROM user_profiles')).rows
  const result=await execute()
  expect(result.at(-1)?.rows).toEqual([{repair_committed:true,archived_contacts:8,audit_events:8,person_migration_ledger_rows:0}])
  expect(await counts()).toEqual({active:1,inactive:8,audits:8,receipts:1})
  expect((await db.query("SELECT id,to_jsonb(s)-'status'-'updated_at' record FROM agency_key_staff s ORDER BY id")).rows).toEqual(original)
  expect((await db.query('SELECT * FROM user_profiles')).rows).toEqual(accounts)
  const audits=(await db.query<{details:Record<string,unknown>}>('SELECT details FROM audit_log')).rows
  expect(audits.every(row=>row.details.backup_branch_id===backup&&row.details.reason_code==='reviewed_conflicting_synthetic_contacts')).toBe(true)
  expect(audits.every(row=>row.details.operation===`${environment}_synthetic_person_archive`)).toBe(true)
  for(const secret of ['Synthetic City','1990-01-01','First@Example.Invalid','Synthetic 1'])expect(JSON.stringify(audits)).not.toContain(secret)
  await expect(execute()).rejects.toThrow('already has audit evidence')
  // Existing migration guard uses the isolated owner. No schema or SQL edits.
  await db.exec(`CREATE ROLE mycaresight_schema_owner;GRANT ALL ON SCHEMA public TO mycaresight_schema_owner;
    ALTER TABLE agency_key_staff OWNER TO mycaresight_schema_owner;ALTER TABLE user_profiles OWNER TO mycaresight_schema_owner;
    CREATE TABLE agency_admins(id uuid);CREATE TABLE care_coordinators(id uuid);
    GRANT ALL ON agency_admins,care_coordinators,audit_log TO mycaresight_schema_owner;
    CREATE POLICY care_audit_owner_insert ON audit_log FOR INSERT TO mycaresight_schema_owner WITH CHECK(true);`)
  await db.exec('BEGIN;SET LOCAL ROLE mycaresight_schema_owner;'+readFileSync('scripts/migrations/065-agency-person-email-integrity.sql','utf8')+'COMMIT;')
  expect((await db.query("SELECT 1 FROM pg_indexes WHERE indexname='agency_person_active_email_unique'")).rows).toHaveLength(1)
})
test.each([...otherTargets])('rejects other target %s',async branch=>{
  await db.query("SELECT set_config('neon.branch_id',$1,false)",[branch])
  await expect(execute()).rejects.toThrow('Wrong target')
  expect(await counts()).toEqual({active:9,inactive:0,audits:0,receipts:1})
})
test('literal SQL also rejects a different database name',async()=>{
  await expect(db.exec(build())).rejects.toThrow('Wrong target')
  await db.exec('ROLLBACK')
})
test.each([
  `UPDATE agency_key_staff SET user_profile_id='${id(30)}' WHERE id='${id(10)}'`,
  `UPDATE agency_key_staff SET agency_id='${B}' WHERE id='${id(10)}'`,
  `UPDATE agency_key_staff SET date_of_hire='2026-01-01' WHERE id='${id(10)}'`,
  `UPDATE agency_key_staff SET email='changed@example.invalid' WHERE id='${id(10)}'`,
  `INSERT INTO agency_key_staff(id,agency_id,email) VALUES('${id(21)}','${A}','first@example.invalid')`,
])('changed review data refuses the whole batch (%#)',async mutation=>{
  await db.exec(mutation)
  await expect(execute()).rejects.toThrow('changed')
  expect((await counts()).audits).toBe(0)
  expect((await counts()).inactive).toBe(0)
})
test('a new matching login account prevents archival',async()=>{
  await db.query("UPDATE user_profiles SET email='first@example.invalid' WHERE id=$1",[id(30)])
  await expect(execute()).rejects.toThrow('now matches an account')
  expect(await counts()).toEqual({active:9,inactive:0,audits:0,receipts:1})
})
test('audit failure rolls archives back',async()=>{
  await db.exec(`CREATE FUNCTION deny_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic audit failure';END $$;
    CREATE TRIGGER deny_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION deny_audit()`)
  await expect(execute()).rejects.toThrow('Synthetic audit failure')
  expect(await counts()).toEqual({active:9,inactive:0,audits:0,receipts:1})
})
test('already recorded 065 and non-operator roles refuse the repair',async()=>{
  await db.exec("INSERT INTO schema_migrations VALUES('065')")
  await expect(execute()).rejects.toThrow('already recorded')
  await db.exec('SET ROLE mycaresight_app')
  await expect(execute()).rejects.toThrow('authorized read-all operator')
  await db.exec('RESET ROLE')
})
test('offline generator refuses arbitrary fields, changed counts, linked accounts and shared backup targets',()=>{
  expect(()=>build('apply',review.map((row,i)=>i?row:{...row,email:'do-not-accept@example.invalid'}))).toThrow()
  expect(()=>build('apply',review.slice(1))).toThrow()
  expect(()=>build('apply',review.map((row,i)=>i?row:{...row,linked_to_account:true}))).toThrow()
  expect(()=>build('apply',review.map(row=>({...row,connected_branch_id:environment==='uat'?'br-orange-king-ak6x0qwa':'br-nameless-thunder-akauizrh'})))).toThrow()
  expect(()=>build('apply',review,environment==='uat'?'br-small-leaf-ak7qhgeq':'br-wispy-shadow-akp2svtu')).toThrow()
  expect(()=>build('apply',review,'br-orange-king-ak6x0qwa')).toThrow()
  expect(()=>build('apply',review,"br-';DELETE FROM patients;--")).toThrow()
})
})
