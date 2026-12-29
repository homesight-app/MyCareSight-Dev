/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { getSession } from '@/lib/auth'
import { decideTimeBillingVisit } from '@/lib/repositories/visit-financial-writes'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))

let db: PGlite
let failAudit = false

jest.mock('postgres', () => {
  type Executor = Pick<PGlite, 'query'>
  const makeTag = (executor: () => Executor) => (strings: TemplateStringsArray, ...values: unknown[]) => {
    const fragment = {
      strings, values,
      then(resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) {
        const params: unknown[] = []
        const compile = (part: { strings: readonly string[]; values: unknown[] }): string =>
          part.strings.reduce((text, chunk, index) => {
            if (index === part.values.length) return text + chunk
            const value = part.values[index]
            if (value && typeof value === 'object' && 'strings' in value && 'values' in value) {
              return text + chunk + compile(value as typeof part)
            }
            params.push(value)
            return text + chunk + '$' + params.length
          }, '')
        const query = compile(fragment)
        if (failAudit && query.includes('INSERT INTO public.audit_log')) {
          return Promise.reject(new Error('synthetic audit outage')).then(resolve, reject)
        }
        return executor().query(query, params).then(result => result.rows).then(resolve, reject)
      },
    }
    return fragment
  }
  const pool = Object.assign(makeTag(() => db), {
    begin: async (fn: (tx: ReturnType<typeof makeTag>) => Promise<unknown>) => db.transaction(async tx => {
      await tx.exec('SET LOCAL ROLE mycaresight_app')
      return fn(makeTag(() => tx))
    }),
  })
  return { __esModule: true, default: () => pool }
})

const id = (n: number) => `60000000-0000-4000-8000-${n.toString().padStart(12, '0')}`
const USER=id(1), AGENCY=id(2), FOREIGN=id(3), CONTRACT_ONE=id(4), CONTRACT_TWO=id(5), FOREIGN_CONTRACT=id(6), VISIT=id(7)

beforeAll(async () => {
  db = new PGlite()
  await db.exec('CREATE ROLE mycaresight_app LOGIN NOSUPERUSER NOBYPASSRLS')
}, 60000)

beforeEach(async () => {
  failAudit = false
  await db.exec(`
    RESET ROLE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;
    GRANT USAGE ON SCHEMA public TO mycaresight_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO mycaresight_app;
    CREATE TABLE user_profiles(id uuid PRIMARY KEY,role text,agency_id uuid,is_active boolean);
    CREATE TABLE user_agency_roles(user_id uuid,agency_id uuid,role text,status text);
    CREATE TABLE feature_plans(id uuid PRIMARY KEY);
    CREATE TABLE agencies(id uuid PRIMARY KEY,plan_id uuid);
    CREATE TABLE capability_catalog(key text PRIMARY KEY,is_active boolean);
    CREATE TABLE plan_capabilities(plan_id uuid,capability_key text);

    CREATE TABLE patient_service_contracts(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,service_type text,contract_type text,status text,effective_date date,end_date date,billing_code_id uuid,bill_rate numeric,bill_unit_type text,contract_name text,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),bill_mileage boolean,mileage_bill_rate_per_mile numeric);
    CREATE TABLE scheduled_visits(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,caregiver_member_id uuid,visit_date date,status text,contract_id uuid,scheduled_start_time time,service_type text DEFAULT 'skilled',visit_timezone text,mileage_miles numeric,updated_at timestamptz DEFAULT now());
    CREATE TABLE agency_configurations(agency_id uuid,mileage_reimbursement_enabled boolean,mileage_reimbursement_start_date date,mileage_rate_per_mile numeric);
    CREATE TABLE caregiver_pay_rates(caregiver_member_id uuid,agency_id uuid,pay_rate numeric,unit_type text,service_type text,effective_start date,effective_end date);
    CREATE TABLE visit_time_entries(id uuid PRIMARY KEY,scheduled_visit_id uuid,actual_hours numeric,billable_hours numeric,entry_status text,adjustment_comment text,updated_at timestamptz);
    CREATE TABLE visit_approvals(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,scheduled_visit_id uuid,visit_time_entry_id uuid UNIQUE,patient_id uuid,caregiver_member_id uuid,approved_by_user_id uuid,approval_status text,approved_actual_hours numeric,approved_billable_hours numeric,approval_comment text,pay_rate numeric,bill_rate numeric,approved_at timestamptz,updated_at timestamptz);
    CREATE TABLE visit_financials(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,scheduled_visit_id uuid UNIQUE,visit_time_entry_id uuid,visit_approval_id uuid,patient_id uuid,caregiver_member_id uuid,contract_id uuid,billing_code_id uuid,pay_rate numeric,pay_unit_type text,pay_amount numeric,bill_rate numeric,bill_unit_type text,bill_amount numeric,approved_actual_hours numeric,approved_billable_hours numeric,calculation_basis jsonb,service_type text,status text,coordinator_note text,updated_at timestamptz);
    CREATE TABLE visit_adjustment_history(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,visit_time_entry_id uuid,changed_by_user_id uuid,reason text,previous_actual_hours numeric,current_actual_hours numeric,previous_billable_hours numeric,current_billable_hours numeric,note text,previous_pay_rate numeric,current_pay_rate numeric,previous_bill_rate numeric,current_bill_rate numeric,previous_pay_amount numeric,current_pay_amount numeric,previous_bill_amount numeric,current_bill_amount numeric,previous_financial_status text,current_financial_status text);
    CREATE TABLE audit_log(id uuid DEFAULT gen_random_uuid(),agency_id uuid,table_name text,record_id uuid,
      action text,performed_by_user_id uuid,details jsonb);
    INSERT INTO feature_plans VALUES('${id(50)}');
    INSERT INTO agencies VALUES('${AGENCY}','${id(50)}');
    INSERT INTO capability_catalog VALUES('care_operations',true),('client_management',true);
    INSERT INTO plan_capabilities VALUES('${id(50)}','care_operations'),('${id(50)}','client_management');
  `)
  await db.query("INSERT INTO user_profiles VALUES($1,'company_owner',$2,true)",[USER,AGENCY])
  await db.query("INSERT INTO user_agency_roles VALUES($1,$2,'company_owner','active')",[USER,AGENCY])

  await db.query("INSERT INTO patient_service_contracts(id,agency_id,patient_id,service_type,contract_type,status,effective_date,bill_rate,bill_unit_type) VALUES($1,$4,$6,'skilled','Private Pay','active','2026-01-01',40,'hour'),($2,$4,$6,'skilled','Private Pay','active','2026-02-01',80,'hour'),($3,$5,$7,'skilled','Private Pay','active','2026-01-01',100,'hour')",[CONTRACT_ONE,CONTRACT_TWO,FOREIGN_CONTRACT,AGENCY,FOREIGN,id(8),id(9)])
  await db.query("INSERT INTO scheduled_visits(id,agency_id,patient_id,caregiver_member_id,visit_date,status,contract_id) VALUES($1,$2,$3,$4,'2026-03-01','completed',$5)",[VISIT,AGENCY,id(8),id(10),CONTRACT_ONE])
  await db.query("INSERT INTO caregiver_pay_rates VALUES($1,$2,20,'hour','skilled','2020-01-01',NULL)",[id(10),AGENCY])
  await db.query('INSERT INTO visit_time_entries(id,scheduled_visit_id,actual_hours,billable_hours) VALUES($1,$2,2,2)',[id(11),VISIT])
  await db.query("INSERT INTO visit_financials(agency_id,scheduled_visit_id,visit_time_entry_id,patient_id,caregiver_member_id,contract_id,status) VALUES($1,$2,$3,$4,$5,$6,'pending')",[AGENCY,VISIT,id(11),id(8),id(10),CONTRACT_ONE])
  jest.mocked(getSession).mockResolvedValue({user:{id:USER},profile:{role:'admin',agency_id:FOREIGN}} as Awaited<ReturnType<typeof getSession>>)
})

afterAll(async () => { await db?.close() })

const decision=()=>({scheduledVisitId:VISIT,actualHours:2,billableHours:2,note:'',serviceType:'skilled' as const,decision:'approved' as const})
test('approval uses the explicitly selected older contract rather than a newer same-service peer',async()=>{
  expect(await decideTimeBillingVisit(decision())).toEqual({ok:true})
  const row=(await db.query<{contract_id:string;bill_rate:number;bill_amount:number;status:string}>('SELECT contract_id,bill_rate,bill_amount,status FROM visit_financials')).rows[0]
  expect(row.contract_id).toBe(CONTRACT_ONE);expect(Number(row.bill_rate)).toBe(40);expect(Number(row.bill_amount)).toBe(80);expect(row.status).toBe('approved')
  await db.query('UPDATE patient_service_contracts SET bill_rate=999 WHERE id=$1',[CONTRACT_TWO])
  expect((await decideTimeBillingVisit(decision())).error).toContain('pending')
  expect((await db.query<{contract_id:string;bill_rate:number;bill_amount:number;status:string}>('SELECT contract_id,bill_rate,bill_amount,status FROM visit_financials')).rows[0]).toEqual(row)
})
test('an existing financial association is retained when a legacy visit has no selected contract',async()=>{
  await db.exec('UPDATE scheduled_visits SET contract_id=NULL')
  expect(await decideTimeBillingVisit(decision())).toEqual({ok:true})
  expect((await db.query<{contract_id:string}>('SELECT contract_id FROM visit_financials')).rows[0].contract_id).toBe(CONTRACT_ONE)
})
test('ambiguous unlinked legacy visits require review instead of selecting the latest contract',async()=>{
  await db.exec('UPDATE scheduled_visits SET contract_id=NULL;UPDATE visit_financials SET contract_id=NULL')
  expect((await decideTimeBillingVisit(decision())).error).toContain('Several billing contracts')
  expect((await db.query<{status:string}>('SELECT status FROM visit_financials')).rows[0].status).toBe('pending')
  expect((await db.query('SELECT * FROM visit_approvals')).rows).toEqual([])
})
test('one unambiguous legacy contract can still be resolved',async()=>{
  await db.exec('UPDATE scheduled_visits SET contract_id=NULL;UPDATE visit_financials SET contract_id=NULL')
  await db.query("UPDATE patient_service_contracts SET status='inactive' WHERE id=$1",[CONTRACT_TWO])
  expect(await decideTimeBillingVisit(decision())).toEqual({ok:true})
})
test.each(['foreign','patient','service','dates','inactive','disagreement'])('rejects invalid selected contract: %s',async mode=>{
  if(mode==='foreign')await db.query('UPDATE scheduled_visits SET contract_id=$1;',[FOREIGN_CONTRACT])
  if(mode==='patient')await db.query('UPDATE patient_service_contracts SET patient_id=$1 WHERE id=$2',[id(99),CONTRACT_ONE])
  if(mode==='service')await db.query("UPDATE patient_service_contracts SET service_type='non_skilled' WHERE id=$1",[CONTRACT_ONE])
  if(mode==='dates')await db.query("UPDATE patient_service_contracts SET end_date='2026-02-01' WHERE id=$1",[CONTRACT_ONE])
  if(mode==='inactive')await db.query("UPDATE patient_service_contracts SET status='inactive' WHERE id=$1",[CONTRACT_ONE])
  if(mode==='disagreement')await db.query('UPDATE visit_financials SET contract_id=$1',[CONTRACT_TWO])
  expect((await decideTimeBillingVisit(decision())).error).toBeTruthy()
  expect((await db.query<{status:string}>('SELECT status FROM visit_financials')).rows[0].status).toBe('pending')
  expect((await db.query('SELECT * FROM visit_adjustment_history')).rows).toEqual([])
})
test('audit failure rolls approval, rates, amounts and history back together',async()=>{
  failAudit=true
  expect((await decideTimeBillingVisit(decision())).error).toBeTruthy()
  expect((await db.query('SELECT status,bill_rate FROM visit_financials')).rows[0]).toEqual({status:'pending',bill_rate:null})
  expect((await db.query('SELECT * FROM visit_adjustment_history')).rows).toEqual([])
  expect((await db.query('SELECT * FROM visit_approvals')).rows).toEqual([])
})
test('removed active membership or Care Operations denies approval',async()=>{
  await db.exec("UPDATE user_agency_roles SET status='pending'")
  expect((await decideTimeBillingVisit(decision())).error).toContain('active agency')
  await db.exec("UPDATE user_agency_roles SET status='active';DELETE FROM plan_capabilities WHERE capability_key='care_operations'")
  expect((await decideTimeBillingVisit(decision())).error).toBeTruthy()
})

test('the requested billing service type cannot replace the recorded visit service type',async()=>{
  expect((await decideTimeBillingVisit({...decision(),serviceType:'non_skilled'})).error).toContain('recorded visit')
  expect((await db.query<{status:string}>('SELECT status FROM visit_financials')).rows[0].status).toBe('pending')
})

test('contract eligibility follows the existing schedule calendar date across a UTC midnight',async()=>{
  const original=Intl.DateTimeFormat.prototype.resolvedOptions
  const zone=jest.spyOn(Intl.DateTimeFormat.prototype,'resolvedOptions').mockImplementation(function(this:Intl.DateTimeFormat){return {...original.call(this),timeZone:'America/Los_Angeles'}})
  try{
    await db.exec("UPDATE scheduled_visits SET visit_date='2026-03-02',scheduled_start_time='06:00'")
    await db.query("UPDATE patient_service_contracts SET end_date='2026-03-01' WHERE id=$1",[CONTRACT_ONE])
    expect(await decideTimeBillingVisit(decision())).toEqual({ok:true})
    expect((await db.query<{contract_id:string}>('SELECT contract_id FROM visit_financials')).rows[0].contract_id).toBe(CONTRACT_ONE)
  }finally{zone.mockRestore()}
})

test('approval saves edited mileage and its reimbursement and contract charges in the same transaction',async()=>{
  await db.exec(`INSERT INTO agency_configurations VALUES('${AGENCY}',true,'2026-01-01',0.5);
    UPDATE patient_service_contracts SET bill_mileage=true,mileage_bill_rate_per_mile=1.25 WHERE id='${CONTRACT_ONE}';`)
  expect(await decideTimeBillingVisit({...decision(),mileageMiles:12})).toEqual({ok:true})
  const [financial]=(await db.query<{calculation_basis:{mileage:unknown}}>('SELECT calculation_basis FROM visit_financials')).rows
  expect(financial.calculation_basis.mileage).toMatchObject({miles:12,payAmount:6,billAmount:15})
  expect(Number((await db.query<{mileage_miles:number}>('SELECT mileage_miles FROM scheduled_visits')).rows[0].mileage_miles)).toBe(12)
  expect(await decideTimeBillingVisit({...decision(),decision:'voided'})).toEqual({ok:true})
  expect((await db.query<{calculation_basis:{mileage:unknown}}>('SELECT calculation_basis FROM visit_financials')).rows[0].calculation_basis.mileage).toEqual(financial.calculation_basis.mileage)
})

test('an enabled mileage payment requires a configured rate when mileage is positive',async()=>{
  await db.exec(`INSERT INTO agency_configurations VALUES('${AGENCY}',true,'2026-01-01',NULL)`)
  expect((await decideTimeBillingVisit({...decision(),mileageMiles:12})).error).toMatch(/mileage rate/i)
  expect((await db.query<{status:string}>('SELECT status FROM visit_financials')).rows[0].status).toBe('pending')
})

