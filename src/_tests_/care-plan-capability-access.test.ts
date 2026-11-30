/** @jest-environment node */
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import sql from '@/db'
import { getSession } from '@/lib/auth'
import { assertAgencyCapability, getAgencyAllowedCapabilities } from '@/lib/feature-access'
import { withClientCarePlanAccess } from '@/lib/repositories/client-care-plan-access'
jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('react', () => ({ cache: (fn: unknown) => fn }))
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
let db: PGlite
let executor: Pick<PGlite, 'query'> | null = null
let failAudit = false
jest.mock('@/db', () => {
  const tag = (parts: TemplateStringsArray, ...values: unknown[]) => {
    const query = parts.reduce((text, part, index) => text + part + (index < values.length ? '$' + (index + 1) : ''), '')
    if (failAudit && query.includes('INSERT INTO public.audit_log')) return Promise.reject(new Error('synthetic audit failure'))
    return (executor ?? db).query(query, values).then(result => result.rows)
  }
  return { __esModule: true, default: tag, withActorContext: async (_id: string, run: () => Promise<unknown>) => run(),
    withUserContext: async (userId: string, role: string, agencyId: string, run: () => Promise<unknown>) => db.transaction(async tx => {
      executor = tx
      try {
        await tx.query("SELECT set_config('app.current_user_id',$1,true),set_config('app.current_user_role',$2,true),set_config('app.current_agency_id',$3,true)", [userId, role, agencyId ?? ''])
        await tx.exec('SET LOCAL ROLE mycaresight_app')
        return await run()
      } finally { executor = null }
    }),
  }
})
const id = (n: number) => `92000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const USER=id(1), AGENCY=id(2), OTHER=id(3), PATIENT=id(4), FOREIGN=id(5), ROW=id(6), FOREIGN_ROW=id(7), PLAN=id(8)
const session = (role = 'company_owner') => ({ user: { id: USER }, profile: { role, agency_id: AGENCY } })
beforeAll(async () => { db = new PGlite(); await db.exec('CREATE ROLE mycaresight_app LOGIN NOSUPERUSER NOBYPASSRLS') }, 60000)
beforeEach(async () => {
  failAudit = false
  jest.mocked(getSession).mockResolvedValue(session() as any)
  await db.exec(`DROP SCHEMA public CASCADE; CREATE SCHEMA public; GRANT USAGE ON SCHEMA public TO mycaresight_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO mycaresight_app;
    CREATE TABLE user_profiles(id uuid PRIMARY KEY,role text,agency_id uuid,is_active boolean);
    CREATE TABLE user_agency_roles(user_id uuid,role text,agency_id uuid,status text);
    CREATE TABLE agencies(id uuid PRIMARY KEY,plan_id uuid);
    CREATE TABLE capability_catalog(key text PRIMARY KEY,is_active boolean);
    CREATE TABLE plan_capabilities(plan_id uuid,capability_key text,PRIMARY KEY(plan_id,capability_key));
    CREATE TABLE patients(id uuid PRIMARY KEY,agency_id uuid);
    CREATE TABLE patient_care_plan_tasks(id uuid PRIMARY KEY,patient_id uuid,agency_id uuid,task_note text);
    CREATE TABLE audit_log(agency_id uuid,table_name text,record_id uuid,action text,performed_by_user_id uuid,details jsonb);
    ALTER TABLE patients ENABLE ROW LEVEL SECURITY; ALTER TABLE patients FORCE ROW LEVEL SECURITY;
    CREATE POLICY scoped_patients ON patients TO mycaresight_app USING(agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid);
    ALTER TABLE patient_care_plan_tasks ENABLE ROW LEVEL SECURITY; ALTER TABLE patient_care_plan_tasks FORCE ROW LEVEL SECURITY;
    CREATE POLICY scoped_tasks ON patient_care_plan_tasks TO mycaresight_app USING(agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid);
    INSERT INTO user_profiles VALUES('${USER}','company_owner','${AGENCY}',true);
    INSERT INTO user_agency_roles VALUES('${USER}','company_owner','${AGENCY}','active');
    INSERT INTO agencies VALUES('${AGENCY}','${PLAN}'),('${OTHER}',null);
    INSERT INTO capability_catalog VALUES('care_operations',true),('client_management',true);
    INSERT INTO plan_capabilities VALUES('${PLAN}','care_operations'),('${PLAN}','client_management');
    INSERT INTO patients VALUES('${PATIENT}','${AGENCY}'),('${FOREIGN}','${OTHER}');
    INSERT INTO patient_care_plan_tasks VALUES('${ROW}','${PATIENT}','${AGENCY}','Synthetic original'),('${FOREIGN_ROW}','${FOREIGN}','${OTHER}','Synthetic foreign');`)
})
afterAll(async () => db.close())

test.each(['both','client-only','care-only','none'])('runtime capability checks enforce the dependency for %s', async combination => {
  if (combination === 'client-only' || combination === 'none') await db.exec("DELETE FROM plan_capabilities WHERE capability_key='care_operations'")
  if (combination === 'care-only' || combination === 'none') await db.exec("DELETE FROM plan_capabilities WHERE capability_key='client_management'")
  const allowed = await getAgencyAllowedCapabilities(AGENCY)
  expect(allowed.includes('care_operations')).toBe(combination === 'both')
  if (combination === 'both') await expect(assertAgencyCapability(AGENCY,'care_operations')).resolves.toBeUndefined()
  else await expect(assertAgencyCapability(AGENCY,'care_operations')).rejects.toThrow()
})
test('an inactive prerequisite also denies Care Operations; foreign/inactive membership returns no capabilities', async () => {
  await db.exec("UPDATE capability_catalog SET is_active=false WHERE key='client_management'")
  expect(await getAgencyAllowedCapabilities(AGENCY)).toEqual([])
  await expect(assertAgencyCapability(AGENCY,'care_operations')).rejects.toThrow()
  await db.exec("UPDATE user_agency_roles SET status='invited'")
  expect(await getAgencyAllowedCapabilities(AGENCY)).toEqual([])
  expect(await getAgencyAllowedCapabilities(OTHER)).toEqual([])
})
test.each(['company_owner','care_coordinator'])('%s can read same-agency care plans with an identifier-only audit', async role => {
  await db.query('UPDATE user_profiles SET role=$1',[role])
  await db.query('UPDATE user_agency_roles SET role=$1',[role])
  jest.mocked(getSession).mockResolvedValue(session(role) as any)
  const read = jest.fn(async () => ({ data: [{ id: ROW }], error: null }))
  expect((await withClientCarePlanAccess({ patientId: PATIENT },'read_skilled',read)).error).toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
  expect((await db.query('SELECT table_name,record_id,details FROM audit_log')).rows).toEqual([{ table_name: 'patients', record_id: PATIENT, details: { operation: 'read_skilled', result: 'allowed' } }])
})

test('a successful row note update audits the exact task row without copying its content', async () => {
  const result = await withClientCarePlanAccess({ rowId: ROW },'update_skilled_note',async () => {
    await sql`UPDATE patient_care_plan_tasks SET task_note='Synthetic changed' WHERE id=${ROW}::uuid`
    return { error: null }
  })
  expect(result.error).toBeNull()
  expect((await db.query('SELECT table_name,record_id,details FROM audit_log')).rows).toEqual([{ table_name: 'patient_care_plan_tasks', record_id: ROW, details: { operation: 'update_skilled_note', result: 'allowed' } }])
})
test.each(['care-only','client-only','foreign-patient','foreign-row','inactive-profile','pending-membership'])('%s cannot call the protected read/write callback', async mode => {
  if (mode === 'care-only') await db.exec("DELETE FROM plan_capabilities WHERE capability_key='client_management'")
  if (mode === 'client-only') await db.exec("DELETE FROM plan_capabilities WHERE capability_key='care_operations'")
  if (mode === 'inactive-profile') await db.exec('UPDATE user_profiles SET is_active=false')
  if (mode === 'pending-membership') await db.exec("UPDATE user_agency_roles SET status='pending'")
  const run = jest.fn(async () => ({ error: null }))
  const target = mode === 'foreign-row' ? { rowId: FOREIGN_ROW } : { patientId: mode === 'foreign-patient' ? FOREIGN : PATIENT }
  expect((await withClientCarePlanAccess(target,'save_skilled_days',run)).error).toBeTruthy()
  expect(run).not.toHaveBeenCalled()
})
test.each(['audit','dal'])('a %s failure rolls back care-plan changes and never returns success', async failure => {
  failAudit = failure === 'audit'
  const result = await withClientCarePlanAccess({ rowId: ROW },'update_skilled_note',async () => {
    await sql`UPDATE patient_care_plan_tasks SET task_note='Synthetic changed' WHERE id=${ROW}::uuid`
    return { error: failure === 'dal' ? new Error('synthetic provider failure') : null }
  })
  expect(result.error).toBeTruthy()
  expect((await db.query('SELECT task_note FROM patient_care_plan_tasks WHERE id=$1',[ROW])).rows[0]).toEqual({ task_note: 'Synthetic original' })
})
test('the operator inventory reports aggregate counts without changing any assignment', async () => {
  await db.exec("DELETE FROM plan_capabilities WHERE capability_key='client_management'")
  const before = await db.query('SELECT * FROM plan_capabilities')
  const results = await db.exec(readFileSync('scripts/manual/capability-enforcement/001-inventory.sql','utf8'))
  expect(results.flatMap(result => result.rows)).toContainEqual({ plans_requiring_review: 1, agencies_affected: 1 })
  expect(await db.query('SELECT * FROM plan_capabilities')).toEqual(before)
})
