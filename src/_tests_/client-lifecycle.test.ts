/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { getSession } from '@/lib/auth'
import { changeClientStatus } from '@/lib/repositories/client-status'
import { deleteInternalNote, updateInternalNote } from '@/lib/repositories/internal-note-writes'
import { clientStatusChangeSchema } from '@/lib/schemas/client-status'
import { assertAgencyCapability } from '@/lib/feature-access'
import { updatePatientStatus, updatePatient, updatePatientMedical } from '@/lib/supabase/query/patients'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('@/lib/feature-access', () => ({ assertAgencyCapability: jest.fn().mockResolvedValue(undefined) }))
let db: PGlite
let failAudit = false
let failNote = false
jest.mock('@/db', () => {
  const tag = (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values,
    then(resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) {
      const params: unknown[] = []
      const compile = (part: {strings: readonly string[]; values: unknown[]}): string => part.strings.reduce((text,chunk,index) => {
        if(index===part.values.length) return text+chunk
        const value=part.values[index]
        if(value && typeof value==='object' && 'strings' in value && 'values' in value) return text+chunk+compile(value as typeof part)
        params.push(value); return text+chunk+'$'+params.length
      },'')
      const query=compile(this)
      if(failAudit && query.includes('INSERT INTO public.audit_log') && query.includes("'patients'")) return Promise.reject(new Error('Synthetic audit failure')).then(resolve,reject)
      if(failNote && query.includes('INSERT INTO public.internal_notes')) return Promise.reject(new Error('Synthetic note failure')).then(resolve,reject)
      return db.query(query,params).then(result=>result.rows).then(resolve,reject)
    }
  })
  return { __esModule: true, default: tag,
    withActorContext: async (_id: string, run: () => Promise<unknown>) => run(),
    withUserContext: async (user: string, role: string, agency: string, run: () => Promise<unknown>) => {
      await db.exec('BEGIN; SET LOCAL ROLE mycaresight_app')
      try {
        await db.query("SELECT set_config('app.current_user_id',$1,true),set_config('app.current_user_role',$2,true),set_config('app.current_agency_id',$3,true)", [user,role,agency])
        const result = await run(); await db.exec('COMMIT'); return result
      } catch (error) { await db.exec('ROLLBACK'); throw error }
    },
  }
})
const id = (n: number) => `97000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const OWNER=id(1), AGENCY=id(2), PATIENT=id(3), OTHER=id(4), FOREIGN=id(5)
const migration=readFileSync('scripts/migrations/048-client-lifecycle-statuses.sql','utf8')
const verifier=readFileSync('scripts/migrations/048-verify-client-lifecycle-statuses.sql','utf8')
beforeAll(async () => {
  db=new PGlite()
  await db.exec('CREATE ROLE mycaresight_app LOGIN NOBYPASSRLS; CREATE ROLE mycaresight_jobs NOBYPASSRLS; CREATE ROLE mycaresight_schema_owner NOLOGIN NOBYPASSRLS;')
},60000)
beforeEach(async () => {
  failAudit=false; failNote=false; jest.clearAllMocks()
  jest.mocked(assertAgencyCapability).mockResolvedValue(undefined)
  jest.mocked(getSession).mockResolvedValue({user:{id:OWNER},profile:{role:'company_owner',agency_id:AGENCY}} as any)
  await db.exec(`DROP SCHEMA public CASCADE; CREATE SCHEMA public AUTHORIZATION mycaresight_schema_owner;
    GRANT USAGE ON SCHEMA public TO mycaresight_app;
    SET ROLE mycaresight_schema_owner;
    CREATE TABLE patients(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,status text DEFAULT 'active',updated_at timestamptz,created_at timestamptz DEFAULT now(),service_start_date date,service_end_date date,initial_assessment_date date,
      CONSTRAINT patients_status_check CHECK(status IN ('active','inactive','pending')));
    CREATE TABLE patient_addresses(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,patient_id uuid,
      label text,street_address text,city text,state text,zip_code text,is_primary boolean);
    CREATE TABLE user_profiles(id uuid PRIMARY KEY,agency_id uuid,role text,is_active boolean);
    CREATE TABLE user_agency_roles(user_id uuid,agency_id uuid,role text,status text);
    CREATE TABLE patient_status_schedules(id uuid,agency_id uuid,patient_id uuid,requested_by uuid,request_id uuid,
      expected_status text,expected_end_date date,target_status text,end_date date,time_zone text,effective_at timestamptz,state text,result_code text,reason_note_id uuid,finished_at timestamptz);
    CREATE TABLE client_status_worker_health(singleton boolean,last_seen_at timestamptz);
    GRANT SELECT ON patient_status_schedules,client_status_worker_health TO mycaresight_app;
    CREATE TABLE internal_notes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,subject_type text,subject_id uuid,
      content text,created_by uuid,updated_by uuid,updated_at timestamptz,tagged_patient_id uuid,tagged_caregiver_id uuid);
    CREATE TABLE audit_log(agency_id uuid,table_name text,record_id uuid,action text,performed_by_user_id uuid,details jsonb);
    CREATE TABLE caregiver_members(id uuid,agency_id uuid);
    CREATE TABLE scheduled_visits(id uuid,agency_id uuid,patient_id uuid,status text,visit_timezone text);
    CREATE TABLE visit_time_entries(id uuid,agency_id uuid,patient_id uuid,scheduled_visit_id uuid,clock_in_time timestamptz,adjusted_start_time timestamptz);
    CREATE TABLE applications(id uuid,agency_id uuid);
    CREATE TABLE application_steps(id uuid,application_id uuid);
    CREATE TABLE application_documents(id uuid,application_id uuid);
    CREATE TABLE application_playbook_items(id uuid,application_id uuid);
    RESET ROLE;
    INSERT INTO patients(id,agency_id,status) VALUES ('${PATIENT}','${AGENCY}','pending'),('${FOREIGN}','${OTHER}','inactive');
    INSERT INTO patient_addresses(agency_id,patient_id,label,street_address,city,state,zip_code,is_primary)
      VALUES('${AGENCY}','${PATIENT}','Home','123 Synthetic Street','Synthetic City','CA','92056',true);
    INSERT INTO user_profiles VALUES ('${OWNER}','${AGENCY}','company_owner',true);
    INSERT INTO user_agency_roles VALUES ('${OWNER}','${AGENCY}','company_owner','active');
    ALTER TABLE patients ENABLE ROW LEVEL SECURITY; ALTER TABLE patients FORCE ROW LEVEL SECURITY;
    CREATE POLICY patient_scope ON patients TO mycaresight_app USING (agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid);
    ALTER TABLE internal_notes ENABLE ROW LEVEL SECURITY; ALTER TABLE internal_notes FORCE ROW LEVEL SECURITY;
    CREATE POLICY note_scope ON internal_notes TO mycaresight_app USING (agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid);
    ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY; ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
    CREATE POLICY audit_scope ON audit_log TO mycaresight_app USING (agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid);
    GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO mycaresight_app;
    BEGIN; SET LOCAL ROLE mycaresight_schema_owner;`)
  await db.exec(readFileSync('scripts/migrations/051-scheduled-client-status.sql', 'utf8').split('-- BEGIN SHARED FIRST SERVICE FUNCTION (also used by synthetic schema fixtures)')[1].split('-- END SHARED FIRST SERVICE FUNCTION')[0])
  await db.exec(migration)
  const verified = await db.exec(verifier)
  const row = verified.at(-1)!.rows[0] as Record<string, unknown>
  for (const [key,value] of Object.entries(row)) expect(value).toBe(key==='invalid_client_statuses'?0:true)
  await db.exec('COMMIT')
})
afterAll(async () => { await db.close() })
const request = (status: string, expectedStatus='in_progress', reason='Synthetic status reason') => ({patientId:PATIENT,expectedStatus,status,reason,...(['on_hold','inactive'].includes(status)?{endDate:'2026-11-20'}:{})})
async function snapshot() {
  return { patients:(await db.query('SELECT * FROM patients ORDER BY id')).rows,
    notes:(await db.query('SELECT * FROM internal_notes ORDER BY id')).rows,
    audit:(await db.query('SELECT * FROM audit_log ORDER BY record_id,table_name')).rows }
}
test('activation requires a complete primary address for the same client and agency',async()=>{
  await db.exec("UPDATE patient_addresses SET is_primary=false")
  await db.query(`INSERT INTO patient_addresses(agency_id,patient_id,label,street_address,city,state,zip_code,is_primary)
    VALUES($1,$2,'Home','123 Synthetic Street','Synthetic City','CA','92056',true),
      ($3,$4,'Home','123 Synthetic Street','Synthetic City','CA','92056',true)`,[OTHER,PATIENT,AGENCY,FOREIGN])
  const before=await snapshot()
  await expect(changeClientStatus(request('active'))).rejects.toThrow('primary address')
  expect(await snapshot()).toEqual(before)
  await db.query("UPDATE patient_addresses SET is_primary=true,city='' WHERE agency_id=$1 AND patient_id=$2",[AGENCY,PATIENT])
  await expect(changeClientStatus(request('active'))).rejects.toThrow('primary address')
  await db.query("UPDATE patient_addresses SET city='Synthetic City' WHERE agency_id=$1 AND patient_id=$2",[AGENCY,PATIENT])
  expect(await changeClientStatus(request('active'))).toMatchObject({status:'active',changed:true})
  await db.query("UPDATE patient_addresses SET is_primary=false WHERE agency_id=$1 AND patient_id=$2",[AGENCY,PATIENT])
  expect(await changeClientStatus(request('active','active'))).toMatchObject({status:'active',changed:false})
})
test('migration maps only Intake; keeps existing inactive; sets default, removes maintenance policies and preserves FORCE RLS',async()=>{
  expect((await db.query('SELECT status FROM patients ORDER BY id')).rows).toEqual([{status:'in_progress'},{status:'inactive'}])
  expect((await db.query("INSERT INTO patients(agency_id) VALUES ($1) RETURNING status",[AGENCY])).rows[0]).toEqual({status:'in_progress'})
  expect((await db.query("SELECT count(*)::int n FROM pg_policies WHERE policyname LIKE 'clients_048_%'")).rows[0]).toEqual({n:0})
  expect((await db.query("SELECT relforcerowsecurity FROM pg_class WHERE oid='patients'::regclass")).rows[0]).toEqual({relforcerowsecurity:true})
  await expect(db.query("INSERT INTO patients(status) VALUES ('pending')")).rejects.toThrow()
})
test.each(['active','in_progress','on_hold','inactive'])('valid transition to %s and harmless replay',async status=>{
  if(status==='in_progress') await db.query("UPDATE patients SET status='active' WHERE id=$1",[PATIENT])
  const input=request(status,status==='in_progress'?'active':'in_progress')
  expect(await changeClientStatus(input)).toEqual({status,changed:true,serviceEndDate:['on_hold','inactive'].includes(status)?'2026-11-20':null})
  const saved=await snapshot()
  expect(await changeClientStatus(input)).toEqual({status,changed:false,serviceEndDate:['on_hold','inactive'].includes(status)?'2026-11-20':null})
  expect(await snapshot()).toEqual(saved)
  expect(saved.notes).toHaveLength(['on_hold','inactive'].includes(status)?1:0)
  const audit=JSON.stringify(saved.audit)
  expect(audit).not.toContain('Synthetic status reason')
})
test.each(['on_hold','inactive'])('requires a nonblank reason for %s',async status=>{
  const before=await snapshot()
  for(const reason of ['', '  ']) {
    expect(clientStatusChangeSchema.safeParse(request(status,'in_progress',reason)).success).toBe(false)
    await expect(changeClientStatus(request(status,'in_progress',reason))).rejects.toThrow()
  }
  expect(await snapshot()).toEqual(before)
})

test('each service stop updates the latest End Date and retains earlier dates in permanent notes', async () => {
  await db.query('UPDATE patients SET service_start_date=$1,initial_assessment_date=$2 WHERE id=$3', ['2026-10-01', '2026-09-28', PATIENT])
  await changeClientStatus(request('on_hold'))
  await changeClientStatus(request('active', 'on_hold'))
  expect((await db.query('SELECT service_start_date::text,service_end_date::text FROM patients WHERE id=$1', [PATIENT])).rows[0])
    .toEqual({ service_start_date: '2026-10-01', service_end_date: null })
  await changeClientStatus({ ...request('on_hold', 'active'), endDate: '2026-11-25' })
  await changeClientStatus({ ...request('inactive', 'on_hold'), endDate: '2026-11-27' })
  expect((await db.query('SELECT service_start_date::text,service_end_date::text,initial_assessment_date::text FROM patients WHERE id=$1', [PATIENT])).rows[0])
    .toEqual({ service_start_date: '2026-10-01', service_end_date: '2026-11-27', initial_assessment_date: '2026-09-28' })
  const notes = JSON.stringify((await db.query('SELECT content FROM internal_notes WHERE subject_id=$1', [PATIENT])).rows)
  for (const date of ['2026-11-20', '2026-11-25', '2026-11-27']) expect(notes).toContain(date)
  const audit = JSON.stringify((await snapshot()).audit)
  expect(audit).not.toContain('2026-11-')
  expect(audit).not.toContain('Synthetic status reason')
})

test.each(['on_hold','inactive'] as const)('reactivating %s clears the current End Date, retaining milestones/history and replay safety',async status=>{
  await db.query('UPDATE patients SET service_start_date=$1,initial_assessment_date=$2 WHERE id=$3',['2026-10-01','2026-09-28',PATIENT])
  await changeClientStatus(request(status))
  const before=await snapshot()
  expect(await changeClientStatus(request('active',status))).toEqual({status:'active',changed:true,serviceEndDate:null})
  expect((await db.query('SELECT service_start_date::text,service_end_date::text,initial_assessment_date::text FROM patients WHERE id=$1',[PATIENT])).rows[0])
    .toEqual({service_start_date:'2026-10-01',service_end_date:null,initial_assessment_date:'2026-09-28'})
  const after=await snapshot();expect(after.notes).toEqual(before.notes)
  expect(JSON.stringify(after.notes)).toContain('2026-11-20')
  expect(JSON.stringify(after.audit)).toContain('"end_date_changed":true')
  expect(await changeClientStatus(request('active',status))).toEqual({status:'active',changed:false,serviceEndDate:null})
  expect(await snapshot()).toEqual(after)
})

test('a failed reactivation audit restores the closed status and End Date',async()=>{
  await changeClientStatus(request('inactive'))
  const before=await snapshot();failAudit=true
  await expect(changeClientStatus(request('active','inactive'))).rejects.toThrow()
  expect(await snapshot()).toEqual(before)
})

test('End Date corrections are reasoned, replay-safe and protected from stale concurrent edits', async () => {
  await changeClientStatus(request('on_hold'))
  const correction = { ...request('on_hold', 'on_hold'), expectedEndDate: '2026-11-20', endDate: '2026-11-21' }
  expect(await changeClientStatus(correction)).toMatchObject({ changed: true, serviceEndDate: '2026-11-21' })
  const saved = await snapshot()
  expect(await changeClientStatus(correction)).toMatchObject({ changed: false })
  await expect(changeClientStatus({ ...correction, endDate: '2026-11-22' })).rejects.toThrow('Refresh')
  await expect(changeClientStatus({ ...correction, expectedEndDate: undefined, endDate: '2026-11-22' })).rejects.toThrow('Refresh')
  await expect(changeClientStatus({ ...correction, expectedEndDate: '2026-11-21', endDate: '2026-11-22', reason: '' })).rejects.toThrow()
  expect(await snapshot()).toEqual(saved)
})

test('service stop cannot precede the known first service, and missing dates do not silently use creation time', async () => {
  await db.query('UPDATE patients SET service_start_date=$1 WHERE id=$2', ['2026-11-21', PATIENT])
  const before = await snapshot()
  await expect(changeClientStatus(request('on_hold'))).rejects.toThrow('before the first service')
  await expect(changeClientStatus({ ...request('on_hold'), endDate: undefined })).rejects.toThrow()
  expect(await snapshot()).toEqual(before)
  expect((await changeClientStatus({ ...request('on_hold'), endDate: '2026-11-21' })).serviceEndDate).toBe('2026-11-21')
})
test('rejects malformed IDs, unknown/legacy statuses, oversized reasons and submitted agency scope',()=>{
  for(const input of [{...request('active'),patientId:'bad'},request('pending'),request('custom'),
    request('on_hold','in_progress','x'.repeat(9001)),{...request('inactive'),agencyId:OTHER}]) {
    expect(clientStatusChangeSchema.safeParse(input).success).toBe(false)
  }
})
test('every restricted transition writes a new retained note; follow-up ordinary notes remain editable',async()=>{
  await changeClientStatus(request('on_hold'))
  await changeClientStatus(request('inactive','on_hold','Synthetic second reason'))
  const {notes}=await snapshot(); expect(notes).toHaveLength(2)
  const note=notes[0] as any
  const input={agencyId:AGENCY,subjectType:'patient' as const,subjectId:PATIENT,noteId:note.id}
  // These normal note APIs also use the caller's existing actor transaction.
  const {withUserContext}=await import('@/db')
  const result=await withUserContext(OWNER,'company_owner',AGENCY,()=>updateInternalNote({...input,content:'Synthetic replacement'}))
  expect(result.error).toContain('retained as history')
  const deleted=await withUserContext(OWNER,'company_owner',AGENCY,()=>deleteInternalNote(input))
  expect(deleted.error).toContain('retained as history')
  await expect(db.query('DELETE FROM internal_notes WHERE id=$1',[note.id])).rejects.toThrow('retained as history')
  await expect(db.query('UPDATE internal_notes SET is_status_reason=false WHERE id=$1',[note.id])).rejects.toThrow('retained as history')
  await db.query("INSERT INTO internal_notes(agency_id,subject_type,subject_id,content) VALUES ($1,'patient',$2,'Synthetic ordinary note')",[AGENCY,PATIENT])
  await db.exec("UPDATE internal_notes SET content='Synthetic correction' WHERE NOT is_status_reason; DELETE FROM internal_notes WHERE NOT is_status_reason;")
  expect((await snapshot()).notes).toHaveLength(2)
})
test.each(['note','audit'])('%s failure rolls back patient, note and audit',async failure=>{
  const before=await snapshot(); failNote=failure==='note'; failAudit=failure==='audit'
  await expect(changeClientStatus(request('on_hold'))).rejects.toThrow()
  expect(await snapshot()).toEqual(before)
})
test('runtime cannot execute the migration',async()=>{
  await db.exec('BEGIN; SET LOCAL ROLE mycaresight_app')
  await expect(db.exec(migration)).rejects.toThrow('requires isolated schema-owner')
  await db.exec('ROLLBACK')
})
test('failed migration transaction restores Intake data, audits, default, notes schema and policies',async()=>{
  // Restore the synthetic pre-048 baseline, then simulate a verifier/ledger failure before commit.
  await db.exec(`DROP TRIGGER retain_client_status_reason ON internal_notes;
    DROP FUNCTION retain_client_status_reason();
    ALTER TABLE internal_notes DROP COLUMN is_status_reason CASCADE;
    ALTER TABLE patients DROP CONSTRAINT patients_status_check;
    DROP INDEX patients_lifecycle_listing;
    UPDATE patients SET status='pending' WHERE status='in_progress';
    ALTER TABLE patients ADD CONSTRAINT patients_status_check CHECK(status IN ('active','inactive','pending'));
    ALTER TABLE patients ALTER COLUMN status SET DEFAULT 'active';`)
  const before=await snapshot()
  await db.exec('BEGIN; SET LOCAL ROLE mycaresight_schema_owner')
  await db.exec(migration); await db.exec(verifier)
  await expect(db.exec('SELECT 1/0')).rejects.toThrow()
  await db.exec('ROLLBACK')
  expect(await snapshot()).toEqual(before)
  expect((await db.query("SELECT count(*)::int n FROM pg_attribute WHERE attrelid='internal_notes'::regclass AND attname='is_status_reason' AND NOT attisdropped")).rows[0]).toEqual({n:0})
  expect((await db.query("SELECT count(*)::int n FROM pg_policies WHERE policyname LIKE 'clients_048_%'")).rows[0]).toEqual({n:0})
})
test('stale expected status rejects without creating a reason',async()=>{
  const before=await snapshot()
  await expect(changeClientStatus(request('inactive','active'))).rejects.toThrow('Refresh')
  expect(await snapshot()).toEqual(before)
})
test('generic setters cannot bypass the required reason workflow',async()=>{
  const before=await snapshot()
  expect((await updatePatientStatus(PATIENT,'inactive')).error).toBeTruthy()
  expect((await updatePatient(PATIENT,{status:'inactive'} as any)).error).toBeTruthy()
  expect((await updatePatientMedical(PATIENT,{status:'on_hold'} as any)).error).toBeTruthy()
  expect(await snapshot()).toEqual(before)
})
test.each(['foreign','inactive-user','pending-membership','wrong-role','no-capability','unauthenticated'])('%s cannot mutate a client',async mode=>{
  const input=request('on_hold'); const before=await snapshot()
  if(mode==='foreign') input.patientId=FOREIGN
  if(mode==='inactive-user') await db.query('UPDATE user_profiles SET is_active=false')
  if(mode==='pending-membership') await db.query("UPDATE user_agency_roles SET status='pending'")
  if(mode==='wrong-role') await db.query("UPDATE user_profiles SET role='staff_member'")
  if(mode==='no-capability') jest.mocked(assertAgencyCapability).mockRejectedValue(new Error('Synthetic capability denial'))
  if(mode==='unauthenticated') jest.mocked(getSession).mockResolvedValue(null)
  await expect(changeClientStatus(input)).rejects.toThrow()
  const after=await snapshot(); expect(after.patients).toEqual(before.patients);expect(after.notes).toEqual(before.notes);expect(after.audit).toEqual(before.audit)
})
