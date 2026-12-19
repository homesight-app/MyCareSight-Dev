/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import fs from 'node:fs'
import { getSession } from '@/lib/auth'
import { addPatientAddressAction, updatePatientAddressAction, deletePatientAddressAction, setPrimaryPatientAddressAction, retryPatientAddressesAction } from '@/app/actions/patient-addresses'
import { insertPatientAddress as legacyInsert } from '@/app/actions/query-bridge'
import { assertAgencyCapability } from '@/lib/feature-access'
import { getPatientAddresses } from '@/lib/supabase/query/patient-addresses'
import { withUserContext } from '@/db'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('next/cache', () => ({ revalidatePath: jest.fn(), revalidateTag: jest.fn() }))
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('@/lib/feature-access', () => ({ assertAgencyCapability: jest.fn() }))
jest.mock('@/lib/repositories/manager-scheduling', () => ({}))
jest.mock('@/lib/repositories/application-access', () => ({}))
jest.mock('@/lib/repositories/client-care-plan-access', () => ({}))
jest.mock('@/lib/supabase/query', () => ({}))
let db: PGlite, executor: Pick<PGlite, 'query'>, failAudit = false
const queries: string[] = []
jest.mock('@/db', () => {
  type Fragment = { strings: readonly string[]; values: unknown[] }
  const tag = (strings: TemplateStringsArray, ...values: unknown[]): unknown => {
    const fragment = { strings, values, then(resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) {
      const params: unknown[] = []
      const compile = (part: Fragment): string => part.strings.reduce((text, chunk, index) => {
        if (index === part.values.length) return text + chunk
        const value = part.values[index]
        if (value && typeof value === 'object' && 'strings' in value) return text + chunk + compile(value as Fragment)
        params.push(value); return text + chunk + '$' + params.length
      }, '')
      const query = compile(fragment)
      queries.push(query)
      if (failAudit && query.includes('INSERT INTO public.audit_log')) return Promise.reject(new Error('synthetic private SQL failure')).then(resolve, reject)
      return executor.query(query, params).then(result => result.rows).then(resolve, reject)
    } }
    return fragment
  }
  return { __esModule: true, default: tag, withUserContext: async (user: string, role: string, agency: string | null, run: () => Promise<unknown>) => db.transaction(async tx => {
    executor = tx
    await tx.exec('SET LOCAL ROLE mycaresight_app')
    await tx.query("SELECT set_config('app.current_user_id',$1,true),set_config('app.current_user_role',$2,true),set_config('app.current_agency_id',$3,true)", [user, role, agency ?? ''])
    return run()
  }) }
})
const id = (n: number) => `82000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const owner = id(1), agency = id(2), otherAgency = id(3), patient = id(4), secondPatient = id(5), foreignPatient = id(6)
const form = { label: 'Home', street_address: '123 Synthetic Street', city: 'Synthetic City', state: 'CA', zip_code: '90000', is_primary: true }
const migration = fs.readFileSync('scripts/migrations/059-append-only-audit-history.sql', 'utf8')
beforeAll(async () => {
  db = new PGlite()
  await db.exec('CREATE ROLE mycaresight_schema_owner NOSUPERUSER NOBYPASSRLS; CREATE ROLE mycaresight_app NOSUPERUSER NOBYPASSRLS; CREATE ROLE mycaresight_jobs NOSUPERUSER NOBYPASSRLS;')
}, 60000)
beforeEach(async () => {
  failAudit = false; queries.length = 0; jest.clearAllMocks()
  await db.exec(`RESET ROLE; DROP SCHEMA public CASCADE; CREATE SCHEMA public AUTHORIZATION mycaresight_schema_owner;
    GRANT USAGE ON SCHEMA public TO mycaresight_app,mycaresight_jobs; SET ROLE mycaresight_schema_owner;
    CREATE TABLE user_profiles(id uuid PRIMARY KEY,role text,agency_id uuid,is_active boolean);
    CREATE TABLE user_agency_roles(user_id uuid,agency_id uuid,role text,status text);
    CREATE TABLE patients(id uuid PRIMARY KEY,agency_id uuid NOT NULL);
    CREATE TABLE patient_addresses(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),patient_id uuid NOT NULL,agency_id uuid NOT NULL,
      label text NOT NULL,street_address text NOT NULL,city text NOT NULL,state text NOT NULL,zip_code text NOT NULL,
      is_primary boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE audit_log(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,patient_id uuid,table_name text NOT NULL,
      record_id uuid,action text NOT NULL,performed_by_user_id uuid,details jsonb,created_at timestamptz NOT NULL DEFAULT now());
    GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO mycaresight_app;
    GRANT SELECT,INSERT ON audit_log TO mycaresight_jobs;
    BEGIN;${migration}COMMIT;
    INSERT INTO user_profiles VALUES('${owner}','company_owner','${agency}',true);
    INSERT INTO user_agency_roles VALUES('${owner}','${agency}','company_owner','active');
    INSERT INTO patients VALUES('${patient}','${agency}'),('${secondPatient}','${agency}'),('${foreignPatient}','${otherAgency}');`)
  jest.mocked(getSession).mockResolvedValue({ user: { id: owner }, profile: { role: 'company_owner', agency_id: agency } } as never)
})
afterAll(async () => { await db?.close() })
const addresses = async () => (await db.query<{ id: string; patient_id: string; agency_id: string; is_primary: boolean; street_address: string }>(
  'SELECT id,patient_id,agency_id,is_primary,street_address FROM patient_addresses ORDER BY id')).rows

test('retry returns the authorized address list and refuses a foreign client or revoked membership',async()=>{
  const result=await addPatientAddressAction(patient,form)
  expect(result.success).toBe(true)
  expect(await retryPatientAddressesAction(patient)).toMatchObject({success:true,addresses:[{id:result.id,is_primary:true}]})
  expect(await retryPatientAddressesAction(foreignPatient)).toMatchObject({success:false})
  await db.exec("UPDATE user_agency_roles SET status='inactive'")
  expect(await retryPatientAddressesAction(patient)).toMatchObject({success:false})
})

test('promoting an incomplete legacy address cannot demote a complete primary address',async()=>{
  const primary=await addPatientAddressAction(patient,form)
  const alternate=await addPatientAddressAction(patient,{...form,label:'Work',is_primary:false})
  await db.query("UPDATE patient_addresses SET city='' WHERE id=$1",[alternate.id])
  expect(await setPrimaryPatientAddressAction(patient,alternate.id!)).toMatchObject({success:false,error:expect.stringContaining('Complete the address')})
  expect((await addresses()).filter(row=>row.is_primary)).toEqual([expect.objectContaining({id:primary.id})])
})

test('creation binds the authorized parent and agency; strict updates reject ownership and server-managed fields', async () => {
  expect(await addPatientAddressAction(patient, { ...form, patient_id: foreignPatient })).toMatchObject({ success: false })
  expect(await addPatientAddressAction(patient, { ...form, agency_id: otherAgency })).toMatchObject({ success: false })
  expect(await addPatientAddressAction(foreignPatient, form)).toMatchObject({ success: false })
  expect(await addresses()).toEqual([])
  const created = await addPatientAddressAction(patient, { ...form, patient_id: patient })
  expect(created).toMatchObject({ success: true, address: { patient_id: patient, agency_id: agency, state: 'California' } })
  for (const payload of [{ patient_id: secondPatient }, { agency_id: otherAgency }, { id: id(9) }, { created_at: '2026-01-01' }]) {
    expect(await updatePatientAddressAction(created.id!, patient, payload)).toMatchObject({ success: false })
  }
  expect(await updatePatientAddressAction(created.id!, secondPatient, { street_address: 'Synthetic attempt' })).toMatchObject({ success: false })
  expect(await addresses()).toEqual([{ id: created.id, patient_id: patient, agency_id: agency, is_primary: true, street_address: form.street_address }])
})

test('the compatibility server action shares the same boundary and cannot target a foreign tenant', async () => {
  expect(await legacyInsert({ ...form, patient_id: foreignPatient, agency_id: agency })).toMatchObject({ data: null, error: { message: expect.any(String) } })
  const result = await legacyInsert({ ...form, patient_id: patient, agency_id: agency })
  expect(result).toMatchObject({ error: null, data: { patient_id: patient, agency_id: agency } })
  expect((await db.query('SELECT details FROM audit_log')).rows).toEqual([{ details: { operation: 'create_patient_address' } }])
})

test.each(['pending', 'invited', 'inactive'])('a %s membership cannot write even with a stale valid-looking session', async status => {
  await db.query('UPDATE user_agency_roles SET status=$1', [status])
  expect(await addPatientAddressAction(patient, form)).toMatchObject({ success: false, error: 'Forbidden' })
  expect(await addresses()).toEqual([])
})

test('inactive profiles, caregivers and anonymous callers are denied; active coordinator and platform roles retain their access', async () => {
  await db.exec('UPDATE user_profiles SET is_active=false')
  expect(await addPatientAddressAction(patient, form)).toMatchObject({ success: false })
  await db.exec("UPDATE user_profiles SET is_active=true,role='staff_member'")
  expect(await addPatientAddressAction(patient, form)).toMatchObject({ success: false })
  await db.exec("UPDATE user_profiles SET role='care_coordinator';UPDATE user_agency_roles SET role='care_coordinator'")
  expect(await addPatientAddressAction(patient, form)).toMatchObject({ success: true })
  await db.exec('DELETE FROM user_agency_roles')
  for (const role of ['admin', 'expert']) {
    await db.query('UPDATE user_profiles SET role=$1,agency_id=NULL', [role])
    expect(await addPatientAddressAction(foreignPatient, form)).toMatchObject({ success: true, address: { agency_id: otherAgency } })
  }
  jest.mocked(getSession).mockResolvedValue(null)
  expect(await addPatientAddressAction(patient, form)).toMatchObject({ success: false, error: 'Not authenticated' })
})

test('a new address becomes primary when legacy addresses have no primary',async()=>{
  const first=await addPatientAddressAction(patient,form)
  expect(first.success).toBe(true)
  await db.exec('UPDATE patient_addresses SET is_primary=false')
  const second=await addPatientAddressAction(patient,{...form,label:'Work',is_primary:false})
  expect(second.success).toBe(true)
  expect(second.address?.is_primary).toBe(true)
  expect((await addresses()).filter(row=>row.is_primary)).toHaveLength(1)
})

test('promotions lock the parent before children and keep one primary through successive updates', async () => {
  const first = await addPatientAddressAction(patient, form)
  const second = await addPatientAddressAction(patient, { ...form, label: 'Work', is_primary: false })
  queries.length = 0
  expect(await setPrimaryPatientAddressAction(patient, second.id!)).toMatchObject({ success: true })
  const parentLock = queries.findIndex(query => query.includes('FROM public.patients') && query.includes('FOR UPDATE'))
  const childLock = queries.findIndex(query => query.includes('FROM public.patient_addresses') && query.includes('FOR UPDATE'))
  expect(parentLock).toBeGreaterThan(-1); expect(childLock).toBeGreaterThan(parentLock)
  expect(await setPrimaryPatientAddressAction(patient, first.id!)).toMatchObject({ success: true })
  expect((await addresses()).filter(row => row.is_primary)).toHaveLength(1)
  expect(await updatePatientAddressAction(first.id!, patient, { is_primary: false })).toMatchObject({ success: false, error: 'Choose another primary address first.' })
  const audit = (await db.query<{ details: Record<string, unknown> }>('SELECT details FROM audit_log')).rows
  expect(audit.filter(row => row.details.operation === 'demote_primary_address')).toHaveLength(2)
  expect(JSON.stringify(audit)).not.toContain(form.street_address)
})

test('foreign/mismatched rows cannot be promoted or deleted, and primary/last address rules remain', async () => {
  const first = await addPatientAddressAction(patient, form)
  const second = await addPatientAddressAction(patient, { ...form, is_primary: false })
  expect(await setPrimaryPatientAddressAction(secondPatient, first.id!)).toMatchObject({ success: false })
  expect(await deletePatientAddressAction(second.id!, secondPatient)).toMatchObject({ success: false })
  expect(await deletePatientAddressAction(first.id!, patient)).toMatchObject({ success: false, error: expect.stringContaining('primary') })
  expect(await deletePatientAddressAction(second.id!, patient)).toMatchObject({ success: true })
  expect(await deletePatientAddressAction(first.id!, patient)).toMatchObject({ success: false, error: expect.stringContaining('only address') })
  expect(await deletePatientAddressAction(second.id!, patient)).toMatchObject({ success: false })
})

test('a historical child with mismatched agency ownership remains inaccessible through writes', async () => {
  await db.query(`INSERT INTO patient_addresses(id,patient_id,agency_id,label,street_address,city,state,zip_code,is_primary)
    VALUES($1,$2,$3,'Home','Synthetic inconsistent row','Synthetic City','California','90000',false)`, [id(10), patient, otherAgency])
  expect(await updatePatientAddressAction(id(10), patient, { street_address: 'Synthetic attempt' })).toMatchObject({ success: false })
  expect(await setPrimaryPatientAddressAction(patient, id(10))).toMatchObject({ success: false })
  expect(await deletePatientAddressAction(id(10), patient)).toMatchObject({ success: false })
  expect((await addresses())[0]).toMatchObject({ agency_id: otherAgency, street_address: 'Synthetic inconsistent row' })
  const valid = await addPatientAddressAction(patient, form)
  const read = await withUserContext(owner, 'company_owner', agency, () => getPatientAddresses(patient))
  expect(read.error).toBeNull()
  expect(read.data?.map(row => row.id)).toEqual([valid.id])
})

test('failed writes/audits roll back demotion and never return a successful partial save or raw error', async () => {
  const first = await addPatientAddressAction(patient, form)
  failAudit = true
  expect(await addPatientAddressAction(patient, { ...form, label: 'Work' })).toMatchObject({ success: false, error: 'Unable to save address. Refresh before retrying.' })
  expect(await updatePatientAddressAction(first.id!, patient, { street_address: 'Synthetic changed' })).toMatchObject({ success: false })
  expect(await addresses()).toEqual([{ id: first.id, patient_id: patient, agency_id: agency, is_primary: true, street_address: form.street_address }])
  failAudit = false
  await db.exec("ALTER TABLE patient_addresses ADD CONSTRAINT synthetic_failure CHECK (label <> 'Rejected')")
  expect(await addPatientAddressAction(patient, { ...form, label: 'Rejected' })).toMatchObject({ success: false })
  expect((await addresses())[0].is_primary).toBe(true)
})

test('field validation rejects malformed payloads and feature denial leaves addresses untouched', async () => {
  expect(await addPatientAddressAction(patient, { ...form, city: '' })).toMatchObject({ success: false, fieldErrors: { city: expect.any(Array) } })
  expect(await updatePatientAddressAction(id(9), patient, null)).toMatchObject({ success: false })
  expect(await addPatientAddressAction('invalid', form)).toMatchObject({ success: false })
  jest.mocked(assertAgencyCapability).mockRejectedValueOnce(new Error('synthetic unavailable'))
  expect(await addPatientAddressAction(patient, form)).toMatchObject({ success: false })
  expect(await addresses()).toEqual([])
})

test('an address retained by a visit gives an actionable error and does not delete the address or append a false success audit', async () => {
  await addPatientAddressAction(patient, form)
  const second = await addPatientAddressAction(patient, { ...form, is_primary: false })
  await db.exec('CREATE TABLE synthetic_scheduled_visits(address_id uuid REFERENCES patient_addresses(id))')
  await db.query('INSERT INTO synthetic_scheduled_visits(address_id) VALUES($1)', [second.id])
  expect(await deletePatientAddressAction(second.id!, patient)).toEqual({ success: false,
    error: 'This address is used by scheduled visits. Update the address instead of deleting it.' })
  expect((await addresses()).some(row => row.id === second.id)).toBe(true)
  expect((await db.query("SELECT id FROM audit_log WHERE action='DELETE'")).rows).toEqual([])
})
