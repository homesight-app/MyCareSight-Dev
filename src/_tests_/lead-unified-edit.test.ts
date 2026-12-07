/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { getSession } from '@/lib/auth'
import { createLead, updateLead, updateLeadStage, archiveLead, unarchiveLead, fetchLeadEditDetailsAction } from '@/app/actions/leads'
import { getLeadStageCounts, getLeadsPaginated } from '@/lib/supabase/query/leads'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))
jest.mock('@/lib/supabase/query', () => ({}))
jest.mock('@/lib/storage/client', () => ({ removeFiles: jest.fn() }))
jest.mock('@/lib/storage/cleanup-token', () => ({ readStorageCleanupToken: jest.fn() }))
jest.mock('@/lib/feature-access', () => ({ assertAgencyCapability: jest.fn() }))

let db: PGlite, executor: Pick<PGlite, 'query'>, failAudit = false, failDetails = false
jest.mock('@/db', () => {
  const tag = (strings: TemplateStringsArray | Record<string, unknown>, ...values: unknown[]): unknown => {
    if (!Array.isArray(strings)) return { update: strings }
    const fragment = { strings, values, then(resolve: (rows: unknown[]) => unknown, reject: (e: unknown) => unknown) {
      const params: unknown[] = []
      const param = (value: unknown) => { params.push(value); return '$' + params.length }
      const compile = (part: { strings: readonly string[]; values: unknown[] }): string => part.strings.reduce((text, chunk, index) => {
        if (index === part.values.length) return text + chunk
        const value = part.values[index]
        if (value && typeof value === 'object' && 'update' in value) {
          return text + chunk + Object.entries(value.update as Record<string, unknown>).map(([key, v]) => {
            if (!/^[a-z_]+$/.test(key)) throw new Error('Invalid synthetic column')
            return '"' + key + '"=' + param(v)
          }).join(',')
        }
        if (value && typeof value === 'object' && 'strings' in value) return text + chunk + compile(value as typeof part)
        return text + chunk + param(value)
      }, '')
      const query = compile(fragment)
      if ((failAudit && query.includes('INSERT INTO public.audit_log')) || (failDetails && query.includes('INSERT INTO public.patient_lead_details'))) {
        return Promise.reject(new Error('synthetic unavailable dependency')).then(resolve, reject)
      }
      return executor.query(query, params).then(result => result.rows).then(resolve, reject)
    } }
    return fragment
  }
  return { __esModule: true, default: Object.assign(tag, { json: JSON.stringify }),
    withUserContext: async (user: string, role: string, agency: string | null, run: () => Promise<unknown>) => db.transaction(async tx => {
      executor = tx
      try {
        await tx.exec('SET LOCAL ROLE mcs_test_app')
        await tx.query("SELECT set_config('app.current_agency_id',$1,true)", [agency ?? ''])
        return await run()
      } finally { executor = db }
    }),
  }
})

const id = (n: number) => `81000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const USER = id(1), AGENCY = id(2), LEAD = id(3), FOREIGN = id(4)
beforeAll(async () => { db = new PGlite(); executor = db; await db.exec('CREATE ROLE mcs_test_app NOSUPERUSER NOBYPASSRLS') }, 60000)
afterAll(async () => { await db.close() })
beforeEach(async () => {
  failAudit = false; failDetails = false
  await db.exec(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;
    GRANT USAGE ON SCHEMA public TO mcs_test_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO mcs_test_app;
    CREATE TABLE user_profiles(id uuid PRIMARY KEY, role text, agency_id uuid, is_active boolean, full_name text);
    CREATE TABLE user_agency_roles(user_id uuid, agency_id uuid, role text, status text);
    CREATE TABLE leads(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), lead_type text, agency_id uuid, lead_owner_id uuid, converted_at timestamptz,
      converted_client_id uuid, converted_agency_id uuid, status text DEFAULT 'active', stage text DEFAULT 'new',
      updated_at timestamptz, proposal_sent_date date, contact_first_name text DEFAULT 'Synthetic', contact_last_name text,
      contact_email text,contact_phone text,company_name text,service_type text,source text,price numeric,retainer_amount numeric,
      retainer_paid_date date,installments int,installment_amount numeric,signed_date date,notes text,created_at timestamptz DEFAULT now(),
      assigned_to uuid,created_by uuid,contact_address1 text,contact_address2 text,contact_city text,contact_state text,contact_zip text,service_states text[]);
    ALTER TABLE leads ENABLE ROW LEVEL SECURITY; ALTER TABLE leads FORCE ROW LEVEL SECURITY;
    CREATE POLICY lead_scope ON leads TO mcs_test_app USING(agency_id = nullif(current_setting('app.current_agency_id',true),'')::uuid);
    CREATE TABLE agency_lead_stages(agency_id uuid,key text);
    CREATE TABLE patient_lead_details(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),lead_id uuid UNIQUE REFERENCES leads(id),
      poc_name text,poc_phone text,poc_relationship text,poc_email text,start_date date,updated_at timestamptz,medical_conditions text);
    CREATE TABLE audit_log(agency_id uuid,table_name text,record_id uuid,action text,performed_by_user_id uuid,details jsonb);
    INSERT INTO user_profiles VALUES('${USER}','company_owner','${AGENCY}',true,'Synthetic User');
    INSERT INTO user_agency_roles VALUES('${USER}','${AGENCY}','company_owner','active');
    INSERT INTO leads(id,agency_id,lead_type) VALUES('${LEAD}','${AGENCY}','patient'),('${FOREIGN}','${id(8)}','patient');
    INSERT INTO agency_lead_stages VALUES('${AGENCY}','new'),('${AGENCY}','closed_signed'),('${AGENCY}','closed_not_signed'),('${id(8)}','foreign_stage');
    INSERT INTO patient_lead_details(lead_id,poc_name,poc_email,start_date,medical_conditions)
      VALUES('${LEAD}','Synthetic Representative','representative@example.test','2026-12-10','synthetic retained intake');`)
  jest.mocked(getSession).mockResolvedValue({ user: { id: USER }, profile: { role: 'company_owner', agency_id: AGENCY } } as never)
})

test('one edit persists stage and contact details, preserves unrelated intake, and records non-content audits', async () => {
  expect(await updateLead(LEAD, { contactFirstName: 'Updated synthetic', stage: 'closed_signed', patientDetails: {
    pocName: 'Updated representative', pocEmail: 'updated@example.test', startDate: '2026-12-12',
  } })).toEqual({ error: null })
  expect((await db.query('SELECT stage,contact_first_name FROM leads WHERE id=$1', [LEAD])).rows[0]).toMatchObject({ stage: 'closed_signed', contact_first_name: 'Updated synthetic' })
  expect((await db.query('SELECT poc_name,start_date::text,medical_conditions FROM patient_lead_details')).rows[0]).toEqual({ poc_name: 'Updated representative', start_date: '2026-12-12', medical_conditions: 'synthetic retained intake' })
  const audits = (await db.query('SELECT details FROM audit_log')).rows
  expect(audits).toHaveLength(2)
  expect(JSON.stringify(audits)).not.toMatch(/Updated|example.test|2026-12-12|synthetic retained/)
})

test('the Add Lead flow also commits contact details together and rolls back a failed detail save', async () => {
  const payload = { leadType: 'patient' as const, contactFirstName: 'Synthetic', contactLastName: 'New lead', leadOwnerId: null,
    stage: 'closed_signed', patientDetails: { pocName: 'Synthetic new representative', pocEmail: 'new@example.test' } }
  const created = await createLead(payload)
  expect(created.error).toBeNull()
  expect((await db.query('SELECT poc_name FROM patient_lead_details WHERE lead_id=$1', [created.leadId])).rows[0]).toEqual({ poc_name: 'Synthetic new representative' })
  failDetails = true
  expect((await createLead(payload)).error).toBeTruthy()
  expect((await db.query('SELECT count(*)::int AS count FROM leads')).rows[0]).toEqual({ count: 3 })
})

test.each(['details', 'audit'])('a failing %s dependency rolls back all attributes and stage', async which => {
  failDetails = which === 'details'; failAudit = which === 'audit'
  expect((await updateLead(LEAD, { contactFirstName: 'Unsaved', stage: 'closed_signed', patientDetails: { pocName: 'Unsaved' } })).error).toBeTruthy()
  expect((await db.query('SELECT stage,contact_first_name FROM leads WHERE id=$1', [LEAD])).rows[0]).toEqual({ stage: 'new', contact_first_name: 'Synthetic' })
  expect((await db.query('SELECT poc_name FROM patient_lead_details')).rows[0]).toEqual({ poc_name: 'Synthetic Representative' })
  expect((await db.query('SELECT * FROM audit_log')).rows).toHaveLength(0)
})

test('editor reads only contact fields; clearing them works without erasing unrelated intake', async () => {
  const result = await fetchLeadEditDetailsAction(LEAD)
  expect(result.success).toBe(true)
  expect(result.data).not.toHaveProperty('medical_conditions')
  expect(result.data).toMatchObject({ poc_name: 'Synthetic Representative', start_date: expect.anything() })
  expect((await updateLead(LEAD, { patientDetails: { pocName: '', pocEmail: '', startDate: '' } })).error).toBeNull()
  expect((await db.query('SELECT poc_name,poc_email,start_date,medical_conditions FROM patient_lead_details')).rows[0]).toEqual({ poc_name: null, poc_email: null, start_date: null, medical_conditions: 'synthetic retained intake' })
})

test('foreign tenant, inactive membership, converted lead and invalid stages are rejected', async () => {
  expect((await updateLead(FOREIGN, { stage: 'closed_signed' })).error).toBeTruthy()
  expect((await fetchLeadEditDetailsAction(FOREIGN)).success).toBe(false)
  expect((await updateLeadStage(LEAD, 'foreign_stage')).fieldErrors?.stage).toBeDefined()
  expect((await updateLead(LEAD, { stage: 'closed_signed', patientDetails: { startDate: 'bad-date' } })).fieldErrors?.['patientDetails.startDate']).toBeDefined()
  await db.query("UPDATE user_agency_roles SET status='pending'")
  expect((await updateLeadStage(LEAD, 'closed_signed')).error).toBeTruthy()
  await db.exec("UPDATE user_agency_roles SET status='active'; UPDATE leads SET converted_at=now(),converted_client_id='" + id(7) + "' WHERE id='" + LEAD + "'")
  expect((await updateLeadStage(LEAD, 'closed_signed')).error).toBe('Converted leads are read-only')
})

test('Signed stays in Active, archive preserves its outcome, restore returns it, and conversion removes it', async () => {
  expect((await updateLeadStage(LEAD, 'closed_signed')).error).toBeNull()
  expect(await getLeadStageCounts({ leadType: 'patient', agencyId: AGENCY })).toMatchObject({ active: 1, closed_signed: 1 })
  expect((await getLeadsPaginated({ leadType: 'patient', agencyId: AGENCY, stageFilter: 'active' })).data).toHaveLength(1)
  expect((await archiveLead(LEAD)).error).toBeNull()
  expect((await db.query('SELECT stage,status FROM leads WHERE id=$1', [LEAD])).rows[0]).toEqual({ stage: 'closed_signed', status: 'archived' })
  expect(await getLeadStageCounts({ leadType: 'patient', agencyId: AGENCY })).toMatchObject({ active: 0, archived: 1 })
  expect((await unarchiveLead(LEAD)).error).toBeNull()
  expect((await getLeadStageCounts({ leadType: 'patient', agencyId: AGENCY })).active).toBe(1)
  await db.query('UPDATE leads SET converted_at=now() WHERE id=$1', [LEAD])
  expect((await getLeadsPaginated({ leadType: 'patient', agencyId: AGENCY, stageFilter: 'active' })).data).toHaveLength(0)
  expect((await getLeadStageCounts({ leadType: 'patient', agencyId: AGENCY })).active).toBe(0)
})


test('unchanged unavailable owners can be retained, new invalid assignments cannot, and an owner can be cleared', async () => {
  const inactive = id(30), otherAgency = id(31)
  await db.exec(`INSERT INTO user_profiles VALUES('${inactive}','company_owner','${AGENCY}',false,'Synthetic inactive'),('${otherAgency}','company_owner','${id(8)}',true,'Synthetic foreign');
    INSERT INTO user_agency_roles VALUES('${otherAgency}','${id(8)}','company_owner','active');
    UPDATE leads SET lead_owner_id='${inactive}' WHERE id='${LEAD}';`)
  expect(await updateLead(LEAD, { leadOwnerId: inactive, contactFirstName: 'Retained synthetic' })).toEqual({ error: null })
  expect((await updateLead(LEAD, { leadOwnerId: otherAgency })).error).toBeTruthy()
  expect((await db.query('SELECT lead_owner_id FROM leads WHERE id=$1', [LEAD])).rows[0]).toEqual({ lead_owner_id: inactive })
  expect(await updateLead(LEAD, { leadOwnerId: null })).toEqual({ error: null })
  expect((await updateLead(LEAD, { leadOwnerId: inactive })).error).toBeTruthy()
  expect((await db.query('SELECT lead_owner_id FROM leads WHERE id=$1', [LEAD])).rows[0]).toEqual({ lead_owner_id: null })
})
