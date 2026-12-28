/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { getSession } from '@/lib/auth'
import { correctVisit } from '@/lib/repositories/visit-corrections'
import { decideTimeBillingVisit, readTimeBillingApprovalDetails } from '@/lib/repositories/visit-financial-writes'
import { clockInCaregiverVisit, clockOutCaregiverVisit } from '@/lib/repositories/caregiver-visit-execution'
import { fetchTimeBillingFilterOptions, fetchTimeBillingRows } from '@/lib/time-billing-dashboard'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('@/lib/feature-access', () => ({ assertAgencyCapability: jest.fn() }))

let db: PGlite
let failAudit = false

jest.mock('postgres', () => {
  type Executor = Pick<PGlite, 'query'>
  const tag = (executor: () => Executor) => (strings: TemplateStringsArray, ...values: unknown[]) => ({
    strings, values,
    then(resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) {
      const params: unknown[] = []
      const compile = (part: { strings: readonly string[]; values: unknown[] }): string =>
        part.strings.reduce((out, chunk, index) => {
          if (index === part.values.length) return out + chunk
          const value = part.values[index]
          if (value && typeof value === 'object' && 'strings' in value && 'values' in value) {
            return out + chunk + compile(value as typeof part)
          }
          params.push(value)
          return out + chunk + '$' + params.length
        }, '')
      const query = compile(this)
      if (failAudit && query.includes('INSERT INTO public.audit_log')) {
        return Promise.reject(new Error('synthetic audit outage')).then(resolve, reject)
      }
      return executor().query(query, params).then(result => result.rows).then(resolve, reject)
    },
  })
  const pool = Object.assign(tag(() => db), {
    begin: async (fn: (tx: ReturnType<typeof tag>) => Promise<unknown>) =>
      db.transaction(async tx => fn(tag(() => tx))),
  })
  return { __esModule: true, default: () => pool }
})

const id = (n: number) => `a0000000-0000-4000-8000-${n.toString().padStart(12, '0')}`
const USER = id(1), AGENCY = id(2), OTHER = id(3), PATIENT = id(4), CAREGIVER = id(5), VISIT = id(6)

const completion = {
  scheduledVisitId: VISIT,
  expectedStatus: 'missed' as const,
  correctedStatus: 'completed' as const,
  caregiverMemberId: CAREGIVER,
  actualStartAt: '2026-10-19T16:00:00Z',
  actualEndAt: '2026-10-19T20:00:00Z',
  billableHours: 4,
  reason: 'Synthetic caregiver and client confirmation.',
  careVerified: true as const,
}

beforeAll(async () => { db = new PGlite() }, 60000)
afterAll(async () => { await db?.close() })

beforeEach(async () => {
  failAudit = false
  jest.clearAllMocks()
  await db.exec(`
    DROP SCHEMA public CASCADE; CREATE SCHEMA public;
    CREATE TABLE public.user_profiles(id uuid PRIMARY KEY,role text,agency_id uuid,is_active boolean);
    CREATE TABLE public.user_agency_roles(user_id uuid,agency_id uuid,role text,status text);
    CREATE TABLE public.patients(id uuid PRIMARY KEY,agency_id uuid,first_name text,last_name text);
    CREATE TABLE public.caregiver_members(id uuid PRIMARY KEY,agency_id uuid,status text,user_id uuid,first_name text,last_name text);
    CREATE TABLE public.scheduled_visits(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,
      caregiver_member_id uuid,service_type text,status text,status_reason text,
      visit_date date DEFAULT '2026-10-19',updated_at timestamptz DEFAULT now(),contract_id uuid,scheduled_start_time time,
      scheduled_end_time time,scheduled_end_date date,mileage_miles numeric,visit_timezone text);
    CREATE TABLE public.caregiver_pay_rates(caregiver_member_id uuid,pay_rate numeric,unit_type text,
      service_type text,agency_id uuid,effective_start date,effective_end date);
    CREATE TABLE public.patient_service_contracts(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,
      billing_code_id uuid,bill_rate numeric,bill_unit_type text,service_type text,
      contract_type text,status text,effective_date date,end_date date,contract_name text,
      created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),bill_mileage boolean,mileage_bill_rate_per_mile numeric);
    CREATE TABLE public.agency_configurations(agency_id uuid,mileage_reimbursement_enabled boolean,mileage_reimbursement_start_date date,mileage_rate_per_mile numeric);
    CREATE TABLE public.visit_time_entries(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,
      scheduled_visit_id uuid UNIQUE,patient_id uuid,caregiver_member_id uuid,
      clock_in_time timestamptz,clock_out_time timestamptz,adjusted_start_time timestamptz,
      adjusted_end_time timestamptz,actual_hours numeric,billable_hours numeric,entry_status text,
      clock_in_latitude double precision,clock_in_longitude double precision,
      clock_out_latitude double precision,clock_out_longitude double precision,
      adjustment_comment text,clock_in_location_exception text,clock_out_location_exception text,
      updated_at timestamptz DEFAULT now());
    CREATE TABLE public.visit_financials(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,
      scheduled_visit_id uuid UNIQUE,visit_time_entry_id uuid,visit_approval_id uuid,patient_id uuid,
      caregiver_member_id uuid,contract_id uuid,billing_code_id uuid,service_type text,status text,approved_actual_hours numeric,
      approved_billable_hours numeric,calculation_basis jsonb,pay_rate numeric,pay_unit_type text,
      pay_amount numeric,bill_rate numeric,bill_unit_type text,bill_amount numeric,coordinator_note text,
      updated_at timestamptz DEFAULT now());
    CREATE TABLE public.visit_approvals(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,
      scheduled_visit_id uuid,visit_time_entry_id uuid UNIQUE,patient_id uuid,caregiver_member_id uuid,
      approved_by_user_id uuid,approval_status text,approved_actual_hours numeric,approved_billable_hours numeric,
      approval_comment text,pay_rate numeric,bill_rate numeric,approved_at timestamptz,updated_at timestamptz DEFAULT now());
    CREATE TABLE public.visit_adjustment_history(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,visit_time_entry_id uuid,
      changed_by_user_id uuid,reason text,previous_actual_hours numeric,current_actual_hours numeric,
      previous_billable_hours numeric,current_billable_hours numeric,note text,
      previous_pay_rate numeric,current_pay_rate numeric,previous_bill_rate numeric,current_bill_rate numeric,
      previous_pay_amount numeric,current_pay_amount numeric,previous_bill_amount numeric,current_bill_amount numeric,
      previous_financial_status text,current_financial_status text);
    CREATE TABLE public.visit_corrections(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,
      scheduled_visit_id uuid,corrected_by_user_id uuid,previous_status text,corrected_status text,
      reason text,previous_caregiver_member_id uuid,corrected_caregiver_member_id uuid,
      actual_start_time timestamptz,actual_end_time timestamptz,actual_hours numeric,
      billable_hours numeric,previous_financial_status text,care_verified boolean NOT NULL DEFAULT false,
      created_at timestamptz DEFAULT now());
    CREATE TABLE public.audit_log(agency_id uuid,table_name text,record_id uuid,action text,
      performed_by_user_id uuid,details jsonb);
    INSERT INTO public.user_profiles VALUES ('${USER}','company_owner','${AGENCY}',true);
    INSERT INTO public.user_agency_roles VALUES ('${USER}','${AGENCY}','company_owner','active');
    INSERT INTO public.patients VALUES ('${PATIENT}','${AGENCY}','Synthetic','Client');
    INSERT INTO public.caregiver_members(id,agency_id,status,first_name,last_name) VALUES ('${CAREGIVER}','${AGENCY}','active','Synthetic','Caregiver');
    INSERT INTO public.scheduled_visits(id,agency_id,patient_id,caregiver_member_id,service_type,status)
      VALUES ('${VISIT}','${AGENCY}','${PATIENT}',NULL,'non_skilled','missed');
  `)
  jest.mocked(getSession).mockResolvedValue({
    user: { id: USER }, profile: { role: 'company_owner' },
  } as Awaited<ReturnType<typeof getSession>>)
})

test('assigned caregiver punches store separate reasons and return the original evidence on retries', async () => {
  await db.exec(`UPDATE user_profiles SET role = 'staff_member' WHERE id = '${USER}';
    UPDATE user_agency_roles SET role = 'staff_member' WHERE user_id = '${USER}';
    UPDATE scheduled_visits SET caregiver_member_id = '${CAREGIVER}', status = 'scheduled' WHERE id = '${VISIT}';`)
  const missingLocation = { visitId: VISIT, latitude: null, longitude: null, locationException: 'timed_out' }
  expect(await clockInCaregiverVisit(missingLocation)).toMatchObject({ error: expect.stringMatching(/active caregiver/i) })
  await db.query('UPDATE caregiver_members SET user_id = $1 WHERE id = $2', [USER, CAREGIVER])
  failAudit = true
  expect(await clockInCaregiverVisit(missingLocation)).toMatchObject({ error: expect.any(String) })
  expect((await db.query('SELECT id FROM visit_time_entries')).rows).toEqual([])
  failAudit = false

  const clockIn = await clockInCaregiverVisit(missingLocation)
  expect(clockIn).toMatchObject({ ok: true, recordedAt: expect.any(String), locationException: 'timed_out' })
  expect(await clockInCaregiverVisit({ visitId: VISIT, latitude: 0, longitude: 0 })).toEqual(clockIn)
  const clockOut = await clockOutCaregiverVisit({ ...missingLocation, locationException: 'permission_denied' })
  expect(clockOut).toMatchObject({ ok: true, recordedAt: expect.any(String), locationException: 'permission_denied' })
  expect(await clockOutCaregiverVisit({ visitId: VISIT, latitude: 0, longitude: 0 })).toEqual(clockOut)
  expect(await clockInCaregiverVisit(missingLocation)).toEqual(clockIn)
  const { rows } = await db.query(`SELECT entry_status,clock_in_latitude,clock_out_latitude,
    clock_in_location_exception,clock_out_location_exception FROM visit_time_entries`)
  expect(rows).toEqual([{ entry_status: 'pending_review', clock_in_latitude: null, clock_out_latitude: null,
    clock_in_location_exception: 'timed_out', clock_out_location_exception: 'permission_denied' }])
  const events = await db.query(`SELECT details->>'operation' AS operation, details->'geolocation_present' AS has_location
    FROM audit_log ORDER BY ctid`)
  expect(events.rows).toEqual([
    { operation: 'clock_in', has_location: false }, { operation: 'clock_in_retry', has_location: null },
    { operation: 'clock_out', has_location: false }, { operation: 'clock_out_retry', has_location: null },
    { operation: 'clock_in_retry', has_location: null },
  ])
})

test('manual completion preserves EVV fields and creates pending time and billing atomically', async () => {
  expect(await correctVisit(completion)).toEqual({ ok: true })
  const visit = await db.query<{status:string;caregiver_member_id:string}>(
    'SELECT status,caregiver_member_id FROM scheduled_visits WHERE id=$1', [VISIT])
  expect(visit.rows[0]).toEqual({ status: 'completed', caregiver_member_id: CAREGIVER })
  const time = await db.query<{clock_in_time:string|null;clock_out_time:string|null;actual_hours:string;entry_status:string}>(
    'SELECT clock_in_time,clock_out_time,actual_hours,entry_status FROM visit_time_entries')
  expect(time.rows[0].clock_in_time).toBeNull()
  expect(time.rows[0].clock_out_time).toBeNull()
  expect(Number(time.rows[0].actual_hours)).toBe(4)
  expect(time.rows[0].entry_status).toBe('pending_review')
  const financial = await db.query<{status:string}>('SELECT status FROM visit_financials')
  expect(financial.rows).toEqual([{ status: 'pending' }])
  expect((await db.query('SELECT id FROM visit_corrections')).rows).toHaveLength(1)
  expect((await db.query('SELECT reason FROM visit_adjustment_history')).rows).toHaveLength(1)
  expect((await db.query('SELECT details FROM audit_log')).rows).toHaveLength(1)
  const pending = await fetchTimeBillingRows({ month: 10, year: 2026 })
  expect(pending.data?.rows).toEqual([expect.objectContaining({ scheduledVisitId: VISIT, status: 'pending', actualHours: 4 })])
})

test('audit failure rolls back the status, time, billing, and correction history', async () => {
  failAudit = true
  expect((await correctVisit(completion)).error).toMatch(/No changes were saved/)
  expect((await db.query<{status:string}>('SELECT status FROM scheduled_visits')).rows[0].status).toBe('missed')
  for (const table of ['visit_time_entries', 'visit_financials', 'visit_corrections', 'visit_adjustment_history']) {
    expect((await db.query(`SELECT count(*)::integer AS count FROM ${table}`)).rows).toEqual([{ count: 0 }])
  }
})

test('approved billing must be voided before a completed visit can be corrected to missed', async () => {
  await db.exec(`UPDATE scheduled_visits SET status='completed',caregiver_member_id='${CAREGIVER}';
    INSERT INTO visit_financials(id,agency_id,scheduled_visit_id,status)
      VALUES ('${id(7)}','${AGENCY}','${VISIT}','approved');`)
  const result = await correctVisit({
    scheduledVisitId: VISIT, expectedStatus: 'completed', correctedStatus: 'missed',
    reason: 'Synthetic review found that care did not occur.',
  })
  expect(result.error).toMatch(/Void the approved/i)
  expect((await db.query<{status:string}>('SELECT status FROM scheduled_visits')).rows[0].status).toBe('completed')
})

test('a pending completed visit becomes missed with billing voided and evidence retained', async () => {
  await db.exec(`UPDATE scheduled_visits SET status='completed',caregiver_member_id='${CAREGIVER}';
    INSERT INTO visit_time_entries(id,agency_id,scheduled_visit_id,patient_id,caregiver_member_id,
      clock_in_time,clock_out_time,entry_status)
      VALUES ('${id(8)}','${AGENCY}','${VISIT}','${PATIENT}','${CAREGIVER}',
        '2026-10-19T16:00:00Z','2026-10-19T20:00:00Z','pending_review');
    INSERT INTO visit_financials(id,agency_id,scheduled_visit_id,visit_time_entry_id,status)
      VALUES ('${id(7)}','${AGENCY}','${VISIT}','${id(8)}','pending');`)
  const result = await correctVisit({
    scheduledVisitId: VISIT, expectedStatus: 'completed', correctedStatus: 'missed',
    reason: 'Synthetic review found that care did not occur.',
  })
  expect(result).toEqual({ ok: true })
  expect((await db.query<{status:string}>('SELECT status FROM visit_financials')).rows[0].status).toBe('voided')
  expect((await db.query<{clock_out_time:string}>('SELECT clock_out_time FROM visit_time_entries')).rows[0].clock_out_time).toBeTruthy()
  expect((await db.query('SELECT id FROM visit_corrections')).rows).toHaveLength(1)
})

test('an active coordinator can correct the visit, but another agency cannot', async () => {
  await db.exec("UPDATE user_profiles SET role='care_coordinator'; UPDATE user_agency_roles SET role='care_coordinator'")
  expect(await correctVisit(completion)).toEqual({ ok: true })
  expect((await db.query<{status:string}>('SELECT status FROM scheduled_visits')).rows[0].status).toBe('completed')
  expect((await db.query<{corrected_by_user_id:string}>('SELECT corrected_by_user_id FROM visit_corrections')).rows)
    .toEqual([{ corrected_by_user_id: USER }])
  await db.exec(`UPDATE user_profiles SET role='company_owner',agency_id='${OTHER}';
    UPDATE user_agency_roles SET role='company_owner',agency_id='${OTHER}'`)
  expect((await correctVisit(completion)).error).toMatch(/not found in your agency/i)
})

const approvalInput = {
  scheduledVisitId: VISIT,
  actualHours: 4,
  billableHours: 4,
  note: 'Synthetic approval review.',
  serviceType: 'non_skilled' as const,
  decision: 'approved' as const,
}

test('Time & Billing rejects a missed visit even when called directly', async () => {
  expect((await decideTimeBillingVisit(approvalInput)).error).toMatch(/Complete the visit/i)
  expect((await db.query('SELECT id FROM visit_approvals')).rows).toHaveLength(0)
})

test('Time & Billing requires recorded time and a pending financial record', async () => {
  await db.exec(`UPDATE scheduled_visits SET status='completed',caregiver_member_id='${CAREGIVER}'`)
  expect((await decideTimeBillingVisit(approvalInput)).error).toMatch(/No time entry/i)
  expect(await readTimeBillingApprovalDetails({scheduledVisitId:VISIT,kind:'caregiver'})).toMatchObject({data:{issue:expect.stringMatching(/no time entry/i)}})
  await db.exec(`INSERT INTO visit_time_entries(id,agency_id,scheduled_visit_id,patient_id,
    caregiver_member_id,entry_status) VALUES ('${id(8)}','${AGENCY}','${VISIT}','${PATIENT}',
      '${CAREGIVER}','pending_review')`)
  expect((await decideTimeBillingVisit(approvalInput)).error).toMatch(/No pending financial record/i)
  expect(await readTimeBillingApprovalDetails({scheduledVisitId:VISIT,kind:'client'})).toMatchObject({data:{issue:expect.stringMatching(/no pending financial record/i)}})
})

test('Time & Billing does not approve a pending record with no caregiver pay rate', async () => {
  await db.exec(`UPDATE scheduled_visits SET status='completed',caregiver_member_id='${CAREGIVER}';
    INSERT INTO visit_time_entries(id,agency_id,scheduled_visit_id,patient_id,caregiver_member_id,
      actual_hours,billable_hours,entry_status)
      VALUES ('${id(8)}','${AGENCY}','${VISIT}','${PATIENT}','${CAREGIVER}',4,4,'pending_review');
    INSERT INTO visit_financials(id,agency_id,scheduled_visit_id,visit_time_entry_id,status,
      pay_rate,pay_unit_type,pay_amount,bill_rate,bill_unit_type,bill_amount)
      VALUES ('${id(7)}','${AGENCY}','${VISIT}','${id(8)}','pending',0,'hour',0,0,'hour',0);`)
  await db.exec(`INSERT INTO caregiver_pay_rates(caregiver_member_id,pay_rate,unit_type,service_type,agency_id,effective_start)
    VALUES ('${CAREGIVER}',24,'hour','skilled','${AGENCY}','2026-01-01'),
      ('${CAREGIVER}',25,'hour','non_skilled','${AGENCY}','2026-10-20'),
      ('${CAREGIVER}',90,'hour','non_skilled','${OTHER}','2026-01-01')`)
  const request={scheduledVisitId:VISIT,kind:'caregiver'}
  expect(await readTimeBillingApprovalDetails(request)).toMatchObject({error:null,data:{rate:null,issue:expect.stringMatching(/no valid caregiver pay rate/i),effectiveOn:'2026-10-19'}})
  expect((await decideTimeBillingVisit(approvalInput)).error).toMatch(/caregiver pay rate/i)
  expect((await db.query<{status:string}>('SELECT status FROM visit_financials')).rows[0].status).toBe('pending')
  expect(await readTimeBillingApprovalDetails({...request,kind:'client'})).toMatchObject({data:{rate:null,issue:expect.stringMatching(/no valid client billing contract/i)}})
  failAudit=true
  expect(await readTimeBillingApprovalDetails(request)).toMatchObject({data:null,error:expect.any(String)})
  failAudit=false
  await db.exec(`UPDATE user_agency_roles SET status='inactive'`)
  expect(await readTimeBillingApprovalDetails(request)).toMatchObject({data:null,error:expect.any(String)})
  await db.exec(`UPDATE user_agency_roles SET status='active'; UPDATE scheduled_visits SET agency_id='${OTHER}'`)
  expect(await readTimeBillingApprovalDetails(request)).toMatchObject({data:null,error:expect.stringMatching(/visit not found/i)})
})

test('Time & Billing preserves immutable rate and amount snapshots for approval and void', async () => {
  const entryId = id(8)
  const financialId = id(7)
  const contractId = id(9)
  await db.exec(`UPDATE scheduled_visits SET status='completed',caregiver_member_id='${CAREGIVER}';
    INSERT INTO caregiver_pay_rates(caregiver_member_id,pay_rate,unit_type,service_type,agency_id,effective_start)
      VALUES ('${CAREGIVER}',20,'hour','non_skilled','${AGENCY}','2026-01-01'),
        ('${CAREGIVER}',15,'hour',NULL,'${AGENCY}','2026-01-01');
    INSERT INTO patient_service_contracts(id,agency_id,patient_id,bill_rate,bill_unit_type,service_type,
      contract_type,status,effective_date)
      VALUES ('${contractId}','${AGENCY}','${PATIENT}',40,'hour','non_skilled','billing','active','2026-01-01');
    INSERT INTO visit_time_entries(id,agency_id,scheduled_visit_id,patient_id,caregiver_member_id,
      actual_hours,billable_hours,entry_status)
      VALUES ('${entryId}','${AGENCY}','${VISIT}','${PATIENT}','${CAREGIVER}',4,4,'pending_review');
    INSERT INTO visit_financials(id,agency_id,scheduled_visit_id,visit_time_entry_id,patient_id,
      caregiver_member_id,status,pay_rate,pay_unit_type,pay_amount,bill_rate,bill_unit_type,bill_amount)
      VALUES ('${financialId}','${AGENCY}','${VISIT}','${entryId}','${PATIENT}','${CAREGIVER}',
        'pending',0,'hour',0,0,'hour',0);`)

  await db.exec(`UPDATE patient_service_contracts SET contract_name='Synthetic contract' WHERE id='${contractId}'`)
  expect(await readTimeBillingApprovalDetails({scheduledVisitId:VISIT,kind:'caregiver'})).toMatchObject({error:null,data:{status:'pending',rate:20,unit:'hour',effectiveStart:'2026-01-01',rateServiceType:'non_skilled',issue:null}})
  expect(await readTimeBillingApprovalDetails({scheduledVisitId:VISIT,kind:'client'})).toMatchObject({error:null,data:{status:'pending',rate:40,contractId,contractName:'Synthetic contract',issue:null}})
  await db.exec(`INSERT INTO patient_service_contracts(id,agency_id,patient_id,bill_rate,bill_unit_type,service_type,contract_type,status,effective_date)
    VALUES ('${id(10)}','${AGENCY}','${PATIENT}',60,'hour','non_skilled','billing','active','2026-01-01')`)
  expect(await readTimeBillingApprovalDetails({scheduledVisitId:VISIT,kind:'client'})).toMatchObject({data:{rate:null,issue:expect.stringMatching(/several billing contracts/i)}})
  await db.exec(`UPDATE scheduled_visits SET contract_id='${contractId}' WHERE id='${VISIT}'`)
  expect(await readTimeBillingApprovalDetails({scheduledVisitId:VISIT,kind:'client'})).toMatchObject({data:{rate:40,contractId,issue:null}})
  expect(await decideTimeBillingVisit(approvalInput)).toEqual({ ok: true })
  await db.exec(`UPDATE caregiver_pay_rates SET pay_rate=99; UPDATE patient_service_contracts SET bill_rate=99`)
  expect(await readTimeBillingApprovalDetails({scheduledVisitId:VISIT,kind:'caregiver'})).toMatchObject({data:{status:'approved',rate:20,amount:80}})
  expect(await readTimeBillingApprovalDetails({scheduledVisitId:VISIT,kind:'client'})).toMatchObject({data:{status:'approved',rate:40,amount:160}})
  const approvedPage = await fetchTimeBillingRows({ month: 10, year: 2026, status: 'approved' })
  expect(approvedPage.data).toMatchObject({ counts: { pending: 0, approved: 1, voided: 0 }, approvedHours: 4,
    rows: [expect.objectContaining({ scheduledVisitId: VISIT, actualHours: 4, billableHours: 4 })] })
  const approved = await db.query<{
    previous_pay_rate:number;current_pay_rate:number;previous_bill_rate:number;current_bill_rate:number;
    current_pay_amount:number;current_bill_amount:number;previous_financial_status:string;current_financial_status:string
  }>(`SELECT previous_pay_rate,current_pay_rate,previous_bill_rate,current_bill_rate,
    current_pay_amount,current_bill_amount,previous_financial_status,current_financial_status
    FROM visit_adjustment_history WHERE current_financial_status='approved' LIMIT 1`)
  expect({
    ...approved.rows[0],
    previous_pay_rate: Number(approved.rows[0].previous_pay_rate),
    current_pay_rate: Number(approved.rows[0].current_pay_rate),
    previous_bill_rate: Number(approved.rows[0].previous_bill_rate),
    current_bill_rate: Number(approved.rows[0].current_bill_rate),
    current_pay_amount: Number(approved.rows[0].current_pay_amount),
    current_bill_amount: Number(approved.rows[0].current_bill_amount),
  }).toMatchObject({
    previous_pay_rate: 0, current_pay_rate: 20, previous_bill_rate: 0, current_bill_rate: 40,
    current_pay_amount: 80, current_bill_amount: 160,
    previous_financial_status: 'pending', current_financial_status: 'approved',
  })

  expect(await decideTimeBillingVisit({ ...approvalInput, decision: 'voided', note: 'Synthetic void review.' }))
    .toEqual({ ok: true })
  const voided = await db.query<{previous_financial_status:string;current_financial_status:string}>(`
    SELECT previous_financial_status,current_financial_status FROM visit_adjustment_history
    WHERE current_financial_status='voided' LIMIT 1`)
  expect(voided.rows[0]).toEqual({ previous_financial_status: 'approved', current_financial_status: 'voided' })
  const voidedPage = await fetchTimeBillingRows({ month: 10, year: 2026, status: 'voided' })
  expect(voidedPage.data).toMatchObject({ counts: { pending: 0, approved: 0, voided: 1 }, approvedHours: 0,
    rows: [expect.objectContaining({ scheduledVisitId: VISIT, status: 'voided' })] })
  expect(await readTimeBillingApprovalDetails({scheduledVisitId:VISIT,kind:'caregiver'})).toMatchObject({data:{status:'voided',rate:20,amount:80}})
})

test('Hours Approval pages monthly results with exact filtered totals and keeps incomplete data out', async () => {
  await db.exec(`
    INSERT INTO scheduled_visits(id,agency_id,patient_id,caregiver_member_id,service_type,status,
      visit_date,scheduled_start_time,scheduled_end_time,scheduled_end_date,mileage_miles)
    SELECT ('a0000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
      CASE WHEN n=154 THEN '${OTHER}'::uuid ELSE '${AGENCY}'::uuid END, '${PATIENT}', '${CAREGIVER}',
      'skilled', 'completed', '2026-10-22', '23:45:45', '00:15:05', '2026-10-23', 12
    FROM generate_series(100,155) n;
    INSERT INTO visit_time_entries(agency_id,scheduled_visit_id,clock_in_location_exception)
      SELECT agency_id,id,'timed_out' FROM scheduled_visits WHERE status = 'completed';
    INSERT INTO visit_financials(agency_id,scheduled_visit_id,status,approved_billable_hours)
      SELECT agency_id,id,CASE WHEN id='${id(153)}' THEN 'voided' WHEN id='${id(152)}' THEN 'approved' ELSE 'pending' END,
        CASE WHEN id='${id(152)}' THEN 2.75 ELSE NULL END
      FROM scheduled_visits WHERE status = 'completed' AND id <> '${id(155)}';
    INSERT INTO visit_approvals(agency_id,scheduled_visit_id,visit_time_entry_id,approval_status,approved_billable_hours)
      SELECT agency_id,scheduled_visit_id,id,'approved',
        CASE WHEN scheduled_visit_id='${id(152)}' THEN 8 ELSE NULL END
      FROM visit_time_entries WHERE scheduled_visit_id IN ('${id(152)}','${id(153)}');
  `)
  const month = { month: 10, year: 2026 }
  const first = (await fetchTimeBillingRows(month)).data
  const last = (await fetchTimeBillingRows({ ...month, page: 9 })).data
  expect(first).toMatchObject({ counts: { pending: 52, approved: 1, voided: 1 }, approvedHours: 2.75, totalMileage: 12, page: 0 })
  expect(first?.rows).toHaveLength(50)
  expect(first?.rows[0]).toMatchObject({ billableHours: 0.5, date: '2026-10-22', clockInLocationException: 'timed_out' })
  expect(last).toMatchObject({ page: 1, rows: [expect.objectContaining({ id: id(150) }), expect.objectContaining({ id: id(151) })] })
  expect((await fetchTimeBillingRows({ ...month, search: 'missing' })).data?.counts).toEqual({ pending: 0, approved: 0, voided: 0 })
  expect((await fetchTimeBillingRows({ ...month, search: 'Synthetic Client', dateFrom: '2026-10-22', status: 'approved' })).data?.rows)
    .toEqual([expect.objectContaining({ id: id(152), billableHours: 2.75 })])
  expect((await fetchTimeBillingFilterOptions(month)).data).toEqual({
    clients: [{ id: PATIENT, name: 'Synthetic Client' }], caregivers: [{ id: CAREGIVER, name: 'Synthetic Caregiver' }],
  })
  const audit = await db.query<{ result_count: number }>(`SELECT (details->>'result_count')::integer AS result_count
    FROM audit_log WHERE details->>'operation'='read_time_billing_dashboard' ORDER BY ctid`)
  expect(audit.rows.map(row => row.result_count)).toEqual([50, 2, 0, 1])
})
