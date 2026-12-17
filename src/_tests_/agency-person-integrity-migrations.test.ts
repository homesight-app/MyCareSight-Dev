/** @jest-environment node */
import {PGlite} from '@electric-sql/pglite'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {pathToFileURL} from 'node:url'
const read=(file:string)=>readFileSync(join(process.cwd(),'scripts/migrations',file+'.sql'),'utf8')
const id=(n:number)=>'65000000-0000-4000-8000-'+String(n).padStart(12,'0')
const A=id(1),B=id(2),OWNER=id(3),TARGET=id(4),FOREIGN=id(5)
let db:PGlite
const managed=async(name:string)=>db.transaction(async tx=>{await tx.exec('SET LOCAL ROLE mycaresight_schema_owner');await tx.exec(read(name))})
beforeAll(async()=>{
  db=new PGlite()
  await db.exec('CREATE ROLE mycaresight_schema_owner;CREATE ROLE mycaresight_app LOGIN NOSUPERUSER NOBYPASSRLS;')
},60000)
beforeEach(async()=>{
  await db.exec(`RESET ROLE;DROP SCHEMA public CASCADE;CREATE SCHEMA public AUTHORIZATION mycaresight_schema_owner;
    SET ROLE mycaresight_schema_owner;GRANT USAGE ON SCHEMA public TO mycaresight_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO mycaresight_app;
    CREATE TABLE agencies(id uuid PRIMARY KEY,agency_admin_ids uuid[] DEFAULT '{}',updated_at timestamptz DEFAULT now());
    CREATE TABLE user_profiles(id uuid PRIMARY KEY,email text NOT NULL,full_name text,phone text,role text NOT NULL,
      agency_id uuid,is_active boolean DEFAULT true,password_hash text,updated_at timestamptz DEFAULT now());
    CREATE UNIQUE INDEX user_profiles_email_lower_unique ON user_profiles(lower(email));
    CREATE TABLE agency_admins(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,company_owner_id uuid,agency_id uuid,
      contact_name text,contact_email text,contact_phone text,status text,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
    CREATE TABLE care_coordinators(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,agency_id uuid,
      first_name text,last_name text,email text,status text,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
    CREATE TABLE caregiver_members(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,agency_id uuid,status text,updated_at timestamptz DEFAULT now());
    CREATE TABLE user_agency_roles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,agency_id uuid,role text,status text,
      created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
    CREATE TABLE audit_log(id uuid DEFAULT gen_random_uuid(),agency_id uuid,table_name text,record_id uuid,action text,
      performed_by_user_id uuid,details jsonb,created_at timestamptz DEFAULT now());
    CREATE TABLE agency_key_staff(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid NOT NULL,user_profile_id uuid,
      email text,full_legal_name text,telephone text,officer_role text NOT NULL DEFAULT '',officer_roles text[] NOT NULL DEFAULT '{}',
      ownership_percentage text,is_licensed boolean,license_type text,professional_license_number text,employment_type text,
      date_of_birth date,date_of_hire date,ssn_encrypted text,ssn_last4 text,ssn_key_id text,home_address_street text,
      home_address_city text,home_address_state text,home_address_zip text,status text DEFAULT 'active',created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());`)
  await db.exec(read('015-auth-session-foundation'))
  await db.exec(read('019-user-agency-role-sync'))
  await db.exec('BEGIN;'+read('039-scope-membership-session-revocation')+'COMMIT;')
  await db.query('INSERT INTO agencies(id) VALUES($1),($2)',[A,B])
  await db.query(`INSERT INTO user_profiles(id,email,full_name,role,agency_id,password_hash) VALUES
    ($1,'owner@example.invalid','Synthetic Owner','company_owner',$4,'synthetic-owner-hash'),
    ($2,'person@example.invalid','Synthetic Person','care_coordinator',$4,'synthetic-target-hash'),
    ($3,'foreign@example.invalid','Synthetic Foreign','company_owner',$5,'synthetic-foreign-hash')`,[OWNER,TARGET,FOREIGN,A,B])
  await db.query("INSERT INTO agency_admins(user_id,agency_id,status) VALUES($1,$3,'active'),($2,$4,'active')",[OWNER,FOREIGN,A,B])
  await db.query("INSERT INTO care_coordinators(user_id,agency_id,first_name,last_name,email,status) VALUES($1,$2,'Synthetic','Person','person@example.invalid','active')",[TARGET,A])
  // Exercise the repair with the forced audit RLS used by the foundation.
  await db.exec(`ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
    CREATE POLICY care_audit_owner_read ON audit_log FOR SELECT TO mycaresight_schema_owner USING(true);
    CREATE POLICY care_audit_owner_insert ON audit_log FOR INSERT TO mycaresight_schema_owner WITH CHECK(true);
    CREATE POLICY runtime_audit ON audit_log FOR ALL TO mycaresight_app USING(true) WITH CHECK(true);RESET ROLE;`)
  await managed('064-agency-person-credential-change')
})
afterAll(async()=>{await db.close()})
async function change(role='company_owner',actor=OWNER,target=TARGET,agency=A,admin:string|null=null) {
  return db.transaction(async tx=>{
    await tx.exec('SET LOCAL ROLE mycaresight_app')
    await tx.query("SELECT set_config('app.current_user_id',$1,true),set_config('app.current_agency_id',$2,true)",[actor,agency])
    return tx.query('SELECT change_person_credential($1,$2,$3,NULL,$4,$5,$6,$7) AS result',
      [agency,target,admin,role,'Forged','Identity','forged@example.invalid'])
  })
}
test('credential changes work both ways, retain identity/password, update membership and revoke sessions',async()=>{
  await managed('065-agency-person-email-integrity')
  await db.query("INSERT INTO auth_sessions(user_id,token_hash,expires_at) VALUES($1,repeat('s',64),now()+interval '1 hour')",[TARGET])
  const before=(await db.query('SELECT id,email,password_hash FROM user_profiles WHERE id=$1',[TARGET])).rows[0]
  expect((await change()).rows).toEqual([{result:null}])
  expect((await db.query('SELECT id,email,password_hash FROM user_profiles WHERE id=$1',[TARGET])).rows[0]).toEqual(before)
  expect((await db.query('SELECT role,status FROM user_agency_roles WHERE user_id=$1',[TARGET])).rows).toEqual([{role:'company_owner',status:'active'}])
  expect((await db.query('SELECT revoked_at IS NOT NULL AS revoked FROM auth_sessions WHERE user_id=$1',[TARGET])).rows[0]).toEqual({revoked:true})
  expect((await db.query<{agency_admin_ids:string[]}>('SELECT agency_admin_ids FROM agencies WHERE id=$1',[A])).rows[0].agency_admin_ids).toContain(TARGET)
  await change('care_coordinator')
  expect((await db.query('SELECT role,status FROM user_agency_roles WHERE user_id=$1',[TARGET])).rows).toEqual([{role:'care_coordinator',status:'active'}])
  expect((await db.query<{agency_admin_ids:string[]}>('SELECT agency_admin_ids FROM agencies WHERE id=$1',[A])).rows[0].agency_admin_ids).not.toContain(TARGET)
  expect((await db.query("SELECT * FROM audit_log WHERE action='CHANGE_CREDENTIAL'")).rows).toHaveLength(2)
})
test.each(['self','foreign-target','foreign-agency','forged-role-record','coordinator-actor','inactive-actor','pending-membership'])(
  'credential change refuses %s',async kind=>{
    if(kind==='coordinator-actor') await db.query("UPDATE user_profiles SET role='care_coordinator' WHERE id=$1",[OWNER])
    if(kind==='inactive-actor') await db.query('UPDATE user_profiles SET is_active=false WHERE id=$1',[OWNER])
    if(kind==='pending-membership') await db.query("UPDATE user_agency_roles SET status='pending' WHERE user_id=$1",[OWNER])
    await expect(change('company_owner',OWNER,kind==='self'?OWNER:kind==='foreign-target'?FOREIGN:TARGET,kind==='foreign-agency'?B:A,
      kind==='forged-role-record'?id(99):null)).rejects.toThrow()
    expect((await db.query('SELECT role FROM user_profiles WHERE id=$1',[TARGET])).rows[0]).toEqual({role:'care_coordinator'})
  })
test('inactive targets stay inactive and credential audit failure rolls back all changes',async()=>{
  await db.query('UPDATE user_profiles SET is_active=false WHERE id=$1',[TARGET])
  await change()
  expect((await db.query('SELECT status FROM user_agency_roles WHERE user_id=$1',[TARGET])).rows[0]).toEqual({status:'inactive'})
  await db.exec(`CREATE FUNCTION reject_credential_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.action='CHANGE_CREDENTIAL' THEN RAISE EXCEPTION 'Synthetic audit failure'; END IF;RETURN NEW;END $$;
    CREATE TRIGGER reject_credential_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION reject_credential_audit();`)
  await expect(change('care_coordinator')).rejects.toThrow('Synthetic audit failure')
  expect((await db.query('SELECT role FROM user_profiles WHERE id=$1',[TARGET])).rows[0]).toEqual({role:'company_owner'})
})
test('duplicate repair combines roles/phone, links only the matching agency account, and archives originals with audit evidence',async()=>{
  await db.query(`INSERT INTO agency_key_staff(id,agency_id,email,full_legal_name,telephone,officer_role,officer_roles) VALUES
    ($1,$3,' Person@Example.Invalid ','Synthetic Person','2025550100','president',ARRAY['president']),
    ($2,$3,'person@example.invalid','Synthetic Person',NULL,'member_owner',ARRAY['member_owner'])`,[id(10),id(11),A])
  const preflight=readFileSync(join(process.cwd(),'scripts/database-migrations/person-integrity-preflight.sql'),'utf8')
  const before=(await db.exec(preflight)).flatMap(result=>result.rows).find(row=>'candidate_groups' in (row as Record<string,unknown>))
  expect(before).toMatchObject({candidate_groups:1,duplicate_contact_groups:1,existing_account_matches:1,private_detail_groups:0,conflicting_name_groups:0,conflicting_phone_groups:0})
  await managed('065-agency-person-email-integrity')
  const rows=(await db.query('SELECT id,status,user_profile_id,officer_roles FROM agency_key_staff ORDER BY id')).rows
  expect(rows[0]).toMatchObject({id:id(10),status:'active',user_profile_id:TARGET,officer_roles:['member_owner','president']})
  expect(rows[1]).toMatchObject({id:id(11),status:'inactive',user_profile_id:null,officer_roles:['member_owner']})
  expect((await db.query('SELECT phone FROM user_profiles WHERE id=$1',[TARGET])).rows[0]).toEqual({phone:'2025550100'})
  expect((await db.query("SELECT details FROM audit_log WHERE action='ARCHIVE_DUPLICATE_CONTACT'")).rows).toHaveLength(1)
  expect((await db.query("SELECT 1 FROM pg_policies WHERE policyname='person_repair_owner_audit'")).rows).toEqual([])
  expect((await db.exec(preflight)).flatMap(result=>result.rows)).toEqual([expect.objectContaining({candidate_groups:0})])
})

test('repair compares equivalent US phone formats without losing the existing account phone',async()=>{
  await db.query("UPDATE user_profiles SET phone='+1 (202) 555-0100' WHERE id=$1",[TARGET])
  await db.query("INSERT INTO agency_key_staff(agency_id,email,full_legal_name,telephone) VALUES($1,'person@example.invalid','Synthetic Person','2025550100')",[A])
  await managed('065-agency-person-email-integrity')
  expect((await db.query('SELECT phone FROM user_profiles WHERE id=$1',[TARGET])).rows[0]).toEqual({phone:'+1 (202) 555-0100'})
})

test.each(['different-emails','missing-email'])('preflight identifies ambiguous duplicate account links with %s before any repair',async kind=>{
  await db.query('INSERT INTO agency_key_staff(id,agency_id,user_profile_id,email) VALUES($1,$3,$4,$5),($2,$3,$4,$6)',
    [id(10),id(11),A,TARGET,'old@example.invalid',kind==='missing-email'?null:'another@example.invalid'])
  const preflight=readFileSync(join(process.cwd(),'scripts/database-migrations/person-integrity-preflight.sql'),'utf8')
  expect((await db.exec(preflight)).flatMap(result=>result.rows)).toEqual([
    expect.objectContaining({candidate_groups:0,conflicting_linked_contact_groups:1})])
  await expect(managed('065-agency-person-email-integrity')).rejects.toThrow('conflicting linked-contact groups: 1')
  expect((await db.query("SELECT id FROM agency_key_staff WHERE status='active' ORDER BY id")).rows).toEqual([{id:id(10)},{id:id(11)}])
  expect((await db.query("SELECT 1 FROM audit_log WHERE action='RECONCILE_PERSON_CONTACT'")).rows).toEqual([])
})
test.each(['name','phone','private','account'])('repair aborts atomically on conflicting %s and leaves originals',async kind=>{
  await db.query(`INSERT INTO agency_key_staff(id,agency_id,email,full_legal_name) VALUES($1,$3,'dup@example.invalid','Synthetic Same'),($2,$3,'dup@example.invalid','Synthetic Same')`,[id(10),id(11),A])
  if(kind==='name') await db.query("UPDATE agency_key_staff SET full_legal_name='Different Person' WHERE id=$1",[id(11)])
  if(kind==='phone') await db.exec(`UPDATE agency_key_staff SET telephone=CASE WHEN id='${id(10)}' THEN '2025550100' ELSE '2025550199' END`)
  if(kind==='private') await db.query("UPDATE agency_key_staff SET ssn_encrypted='synthetic-envelope' WHERE id=$1",[id(11)])
  if(kind==='account') await db.query('UPDATE agency_key_staff SET user_profile_id=$1 WHERE id=$2',[FOREIGN,id(11)])
  await expect(managed('065-agency-person-email-integrity')).rejects.toThrow('conflicting contact groups: 1')
  expect((await db.query("SELECT 1 FROM agency_key_staff WHERE status='active'")).rows).toHaveLength(2)
  expect((await db.query("SELECT 1 FROM pg_policies WHERE policyname='person_repair_owner_audit'")).rows).toEqual([])
  expect((await db.query("SELECT 1 FROM audit_log WHERE action='ARCHIVE_DUPLICATE_CONTACT'")).rows).toEqual([])
})

test('Development duplicate review returns bounded identifiers and flags without identity or private contents',async()=>{
  await db.query("SELECT set_config('neon.branch_id','br-orange-king-ak6x0qwa',false)")
  await db.query(`INSERT INTO agency_key_staff(id,agency_id,email,full_legal_name,date_of_birth,ssn_encrypted) VALUES
    ($1,$3,' synthetic-duplicate@example.invalid ','Synthetic Alpha','1990-01-01','synthetic-secret-envelope'),
    ($2,$3,'SYNTHETIC-DUPLICATE@example.invalid','Synthetic Beta',NULL,NULL),
    ($4,$5,'synthetic-duplicate@example.invalid','Other Agency',NULL,NULL)`,[id(10),id(11),A,id(12),B])
  const before=(await db.query('SELECT * FROM agency_key_staff ORDER BY id')).rows
  const review=readFileSync(join(process.cwd(),'scripts/database-migrations/person-integrity-development-review.sql'),'utf8')
  const rows=(await db.exec(review)).flatMap(result=>result.rows) as Record<string,unknown>[]
  expect(rows).toHaveLength(2)
  expect(rows[0]).toMatchObject({contact_id:id(10),agency_id:A,contacts_in_group:2,name_variant:1,linked_to_account:false,
    has_birth_date:true,has_private_identifier:true,total_duplicate_contacts:2,review_may_be_truncated:false})
  expect(rows[1]).toMatchObject({contact_id:id(11),name_variant:2,has_birth_date:false,has_private_identifier:false})
  for(const value of ['Synthetic Alpha','Synthetic Beta','synthetic-duplicate@example.invalid','1990-01-01','synthetic-secret-envelope'])
    expect(JSON.stringify(rows)).not.toContain(value)
  expect((await db.query('SELECT * FROM agency_key_staff ORDER BY id')).rows).toEqual(before)
  expect((await db.query("SELECT 1 FROM audit_log WHERE action IN('RECONCILE_PERSON_CONTACT','ARCHIVE_DUPLICATE_CONTACT')")).rows).toEqual([])
})

test('Development duplicate review refuses a different database branch',async()=>{
  await db.query("SELECT set_config('neon.branch_id','br-synthetic-other',false)")
  const review=readFileSync(join(process.cwd(),'scripts/database-migrations/person-integrity-development-review.sql'),'utf8')
  await expect(db.exec(review)).rejects.toThrow('Select the verified regular Development branch')
  await db.exec('ROLLBACK')
})

const targetReview=(environment:string)=>execFileSync(process.execPath,['--input-type=module','-e',
  `import {buildPersonIntegrityReview} from ${JSON.stringify(pathToFileURL(join(process.cwd(),'scripts/database-migrations/prepare-person-integrity-review.mjs')).href)};
  process.stdout.write(buildPersonIntegrityReview(${JSON.stringify(environment)}));`,
],{encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe']})

test.each([
  ['uat','br-nameless-thunder-akauizrh'],
  ['production-staging','br-cool-math-akloyox0'],
  ['production','br-raspy-sound-akbjvszs'],
])('shared diagnostic targets only the selected %s branch, without changing any rows',async(environment,branch)=>{
  await db.query("SELECT set_config('neon.branch_id',$1,false)",[branch])
  await db.query(`INSERT INTO agency_key_staff(id,agency_id,email,full_legal_name,ssn_encrypted) VALUES
    ($1,$3,'synthetic-review@example.invalid','Synthetic One','synthetic-private-envelope'),
    ($2,$3,'synthetic-review@example.invalid','Synthetic Two',NULL)`,[id(10),id(11),A])
  const before=(await db.query('SELECT * FROM agency_key_staff ORDER BY id')).rows
  const sql=targetReview(environment)
  const rows=(await db.exec(sql)).flatMap(result=>result.rows) as Record<string,unknown>[]
  expect(rows).toHaveLength(2)
  expect(rows[0]).toMatchObject({connected_branch_id:branch,contact_id:id(10),contacts_in_group:2,has_private_identifier:true})
  for(const value of ['Synthetic One','synthetic-review@example.invalid','synthetic-private-envelope'])
    expect(JSON.stringify(rows)).not.toContain(value)
  expect((await db.query('SELECT * FROM agency_key_staff ORDER BY id')).rows).toEqual(before)
  await db.query("SELECT set_config('neon.branch_id','br-orange-king-ak6x0qwa',false)")
  await expect(db.exec(sql)).rejects.toThrow('Select the verified')
  await db.exec('ROLLBACK')
})

test('shared diagnostic preserves Development query and rejects unknown targets',()=>{
  expect(targetReview('development')).toBe(readFileSync(join(process.cwd(),'scripts/database-migrations/person-integrity-development-review.sql'),'utf8'))
  expect(()=>targetReview('uat;delete')).toThrow()
  expect(()=>targetReview('__proto__')).toThrow()
})

const preservationReview=()=>readFileSync(join(process.cwd(),'scripts/database-migrations/person-integrity-production-preservation-review.sql'),'utf8')
// Only adapt PGlite's fixed local database name; exercise the literal guard below.
const localPreservationReview=()=>preservationReview().replace("current_database() <> 'neondb'","current_database() <> 'postgres'")
test('Production preservation review identifies conflict field names without returning contents or changing records',async()=>{
  await db.query("SELECT set_config('neon.branch_id','br-raspy-sound-akbjvszs',false)")
  await db.query(`INSERT INTO agency_key_staff(id,agency_id,email,full_legal_name,date_of_birth,home_address_city,ownership_percentage,ssn_encrypted) VALUES
    ($1,$5,'person@example.invalid','Synthetic Person','1990-01-01','Synthetic City',NULL,NULL),
    ($2,$5,' PERSON@EXAMPLE.INVALID ','Synthetic Person','1990-01-01',NULL,NULL,NULL),
    ($3,$5,'other@example.invalid','Synthetic Other','1991-01-01',NULL,'10','synthetic-retained-envelope'),
    ($4,$5,'other@example.invalid','Synthetic Other','1992-01-01',NULL,'20',NULL),
    ($6,$7,'person@example.invalid','Synthetic Foreign',NULL,NULL,NULL,NULL)`,[id(10),id(11),id(12),id(13),A,id(14),B])
  const before=(await db.query('SELECT * FROM agency_key_staff ORDER BY id')).rows
  const rows=(await db.exec(localPreservationReview())).flatMap(result=>result.rows) as Record<string,unknown>[]
  expect(rows).toHaveLength(2)
  expect(rows[0]).toMatchObject({agency_id:A,duplicate_group_id:id(10),contact_count:2,total_duplicate_groups:2,
    report_may_be_truncated:false,account_match_count:1,matching_account_ids:[TARGET],conflicting_other_fields:[],
    populated_private_fields:['date_of_birth','home_address_city'],private_fields_with_multiple_values:[],private_identifier_review_required:false})
  expect(rows[1]).toMatchObject({duplicate_group_id:id(12),account_match_count:0,conflicting_other_fields:['ownership_percentage'],
    private_fields_with_multiple_values:['date_of_birth'],private_identifier_review_required:true})
  expect(rows[1].contacts).toEqual([
    {contact_id:id(12),linked_account_id:null,private_fields_present:['date_of_birth','ssn_encrypted']},
    {contact_id:id(13),linked_account_id:null,private_fields_present:['date_of_birth']},
  ])
  for(const value of ['person@example.invalid','Synthetic Person','1990-01-01','Synthetic City','synthetic-retained-envelope','"10"','"20"'])
    expect(JSON.stringify(rows)).not.toContain(value)
  expect((await db.query('SELECT * FROM agency_key_staff ORDER BY id')).rows).toEqual(before)
  expect((await db.query("SELECT 1 FROM audit_log WHERE action IN('RECONCILE_PERSON_CONTACT','ARCHIVE_DUPLICATE_CONTACT')")).rows).toEqual([])
})
test('Production preservation review limits groups/contact output and reports truncation',async()=>{
  await db.query("SELECT set_config('neon.branch_id','br-raspy-sound-akbjvszs',false)")
  await db.query(`INSERT INTO agency_key_staff(agency_id,email,full_legal_name) SELECT $1,'synthetic-group-'||g||'@example.invalid','Synthetic Person'
    FROM generate_series(1,51) g CROSS JOIN generate_series(1,2) duplicates`,[A])
  let rows=(await db.exec(localPreservationReview())).flatMap(result=>result.rows) as Record<string,unknown>[]
  expect(rows).toHaveLength(50)
  expect(rows.every(row=>row.total_duplicate_groups===51&&row.report_may_be_truncated===true)).toBe(true)
  await db.query('DELETE FROM agency_key_staff')
  await db.query(`INSERT INTO agency_key_staff(agency_id,email,full_legal_name) SELECT $1,'synthetic-many@example.invalid','Synthetic Person' FROM generate_series(1,105)`,[A])
  rows=(await db.exec(localPreservationReview())).flatMap(result=>result.rows) as Record<string,unknown>[]
  expect(rows[0]).toMatchObject({contact_count:105,report_may_be_truncated:true})
  expect(rows[0].contacts).toHaveLength(100)
})
test('Production preservation review rejects wrong targets, databases and restricted operators',async()=>{
  await db.query("SELECT set_config('neon.branch_id','br-orange-king-ak6x0qwa',false)")
  await expect(db.exec(localPreservationReview())).rejects.toThrow('verified Production database')
  await db.exec('ROLLBACK')
  await db.query("SELECT set_config('neon.branch_id','br-raspy-sound-akbjvszs',false)")
  await expect(db.exec(preservationReview())).rejects.toThrow('verified Production database')
  await db.exec('ROLLBACK;SET ROLE mycaresight_app')
  await expect(db.exec(localPreservationReview())).rejects.toThrow('authorized read-all')
  await db.exec('ROLLBACK;RESET ROLE')
})

const operatorReview=()=>execFileSync(process.execPath,['--input-type=module','-e',
  `import {buildProductionPersonOperatorReview} from ${JSON.stringify(pathToFileURL(join(process.cwd(),'scripts/database-migrations/prepare-production-person-operator-review.mjs')).href)};
  process.stdout.write(buildProductionPersonOperatorReview());`,
],{encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe']})
test('private operator report identifies contacts/accounts and business conflicts while withholding private values',async()=>{
  await db.query("SELECT set_config('neon.branch_id','br-raspy-sound-akbjvszs',false)")
  await db.exec('ALTER TABLE agencies ADD COLUMN name text')
  await db.query("UPDATE agencies SET name=CASE WHEN id=$1 THEN 'Synthetic Agency A' ELSE 'Synthetic Agency B' END",[A])
  await db.query(`INSERT INTO agency_key_staff(id,agency_id,email,full_legal_name,telephone,user_profile_id,officer_roles,
    ownership_percentage,date_of_birth,home_address_city,ssn_encrypted,ssn_last4) VALUES
    ($1,$3,'person@example.invalid','Synthetic Person','2025550100',$4,ARRAY['president'],'10','1990-01-01','Synthetic Private City','synthetic-private-cipher','0000'),
    ($2,$3,'person@example.invalid','Synthetic Person',NULL,NULL,ARRAY['member_owner'],'20',NULL,NULL,NULL,NULL)`,[id(10),id(11),A,TARGET])
  const before=(await db.query('SELECT * FROM agency_key_staff ORDER BY id')).rows
  const query=operatorReview().replace("current_database() <> 'neondb'","current_database() <> 'postgres'")
  const rows=(await db.exec(query)).flatMap(result=>result.rows) as Record<string,unknown>[]
  expect(rows).toHaveLength(2)
  expect(rows[0]).toMatchObject({agency_id:A,agency_name:'Synthetic Agency A',contact_id:id(10),contact_name:'Synthetic Person',contact_email:'person@example.invalid',
    contact_phone:'2025550100',record_kind:'CONTACT_LINKED_TO_LOGIN',linked_account_id:TARGET,linked_login_email:'person@example.invalid',
    officer_roles:['president'],business_fields_for_local_review:{ownership_percentage:'10'},
    conflicting_other_fields:['ownership_percentage'],private_identifier_review_required:true,review_step:'RESOLVE_BUSINESS_FIELD_CONFLICT',
    total_visible_contact_rows:2,report_may_be_truncated:false})
  expect(rows[1]).toMatchObject({record_kind:'CONTACT_WITH_EMAIL_MATCH_TO_LOGIN',officer_roles:['member_owner']})
  expect(rows.every(row=>row.agency_name==='Synthetic Agency A')).toBe(true)
  expect(rows[0].matching_login_accounts).toEqual([{account_id:TARGET,login_name:'Synthetic Person',login_email:'person@example.invalid',
    login_role:'care_coordinator',login_active:true}])
  for(const forbidden of ['1990-01-01','Synthetic Private City','synthetic-private-cipher','"0000"','synthetic-target-hash'])
    expect(JSON.stringify(rows)).not.toContain(forbidden)
  expect((await db.query('SELECT * FROM agency_key_staff ORDER BY id')).rows).toEqual(before)
  await db.query('UPDATE agencies SET name=NULL WHERE id=$1',[A])
  const missingNames=(await db.exec(query)).flatMap(result=>result.rows) as Record<string,unknown>[]
  expect(missingNames).toHaveLength(2)
  expect(missingNames.every(row=>row.agency_id===A&&row.agency_name===null)).toBe(true)
  await db.query("SELECT set_config('neon.branch_id','br-orange-king-ak6x0qwa',false)")
  await expect(db.exec(query)).rejects.toThrow('verified Production database')
  await db.exec('ROLLBACK')
})
test('normalized-email guard blocks duplicates, account bypasses and reactivation; allows different agencies and empty emails',async()=>{
  await managed('065-agency-person-email-integrity')
  await db.query("INSERT INTO agency_key_staff(id,agency_id,email) VALUES($1,$2,'new@example.invalid')",[id(10),A])
  await expect(db.query("INSERT INTO agency_key_staff(agency_id,email) VALUES($1,' NEW@EXAMPLE.INVALID ')",[A])).rejects.toThrow()
  await expect(db.query("INSERT INTO agency_key_staff(agency_id,email) VALUES($1,'person@example.invalid')",[A])).rejects.toThrow('PERSON_EMAIL_ALREADY_EXISTS')
  await expect(db.query("INSERT INTO user_profiles(id,agency_id,email,role) VALUES($1,$2,'new@example.invalid','care_coordinator')",[id(20),A])).rejects.toThrow('PERSON_EMAIL_ALREADY_EXISTS')
  await db.query("INSERT INTO agency_key_staff(agency_id,email) VALUES($1,'new@example.invalid'),($2,NULL),($2,NULL),($2,'')",[B,A])
  await db.query("INSERT INTO agency_key_staff(id,agency_id,email,status) VALUES($1,$2,'new@example.invalid','inactive')",[id(21),A])
  await expect(db.query("UPDATE agency_key_staff SET status='active' WHERE id=$1",[id(21)])).rejects.toThrow()
  const checks=(await db.query<Record<string,boolean>>(read('065-verify-agency-person-email-integrity'))).rows
  expect(checks).toHaveLength(1);expect(Object.values(checks[0]).every(Boolean)).toBe(true)
  const credentials=(await db.query<Record<string,boolean>>(read('064-verify-agency-person-credential-change'))).rows
  expect(credentials).toHaveLength(1);expect(Object.values(credentials[0]).every(Boolean)).toBe(true)
})
