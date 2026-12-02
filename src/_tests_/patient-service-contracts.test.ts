/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getSession } from '@/lib/auth'
import {
  createServiceContract,
  deleteContract,
  readServiceContracts,
  updateContractDetails,
  readWeeklyHours, createWeeklyHours, setContractStatus, readActiveWeeklyHours,
} from '@/lib/repositories/patient-service-contracts'
import { readClientContractPage, readClientContractForEdit } from '@/lib/repositories/client-contract-list'
import { patientServiceContractUiPhase } from '@/lib/patient-service-contract-effective'
import { listClientContractsAction, saveClientContractAction, changeClientContractAction } from '@/app/actions/client-contracts'
import { revalidatePath } from 'next/cache'
import { readClientNavigation } from '@/lib/repositories/client-navigation'
import { withCareOperationsManager } from '@/lib/repositories/visit-financial-reads'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('next/cache',()=>({revalidatePath:jest.fn(),revalidateTag:jest.fn()}))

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

const id = (n: number) => `70000000-0000-4000-8000-${n.toString().padStart(12, '0')}`
const USER=id(1), AGENCY=id(2), FOREIGN=id(3), PATIENT=id(4), FOREIGN_PATIENT=id(5), CODE=id(6)

beforeAll(async () => {
  db = new PGlite()
  await db.exec('CREATE ROLE mycaresight_app LOGIN NOSUPERUSER NOBYPASSRLS')
}, 60000)

beforeEach(async () => {
  jest.clearAllMocks()
  failAudit = false
  await db.exec(`
    RESET ROLE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;
    GRANT USAGE ON SCHEMA public TO mycaresight_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO mycaresight_app;
    CREATE TABLE user_profiles(id uuid PRIMARY KEY,role text,agency_id uuid,is_active boolean);
    CREATE TABLE user_agency_roles(user_id uuid,agency_id uuid,role text,status text);
    CREATE TABLE patients(id uuid PRIMARY KEY,agency_id uuid NOT NULL,first_name text DEFAULT 'Synthetic',last_name text DEFAULT 'Client');
    CREATE TABLE billing_codes(id uuid PRIMARY KEY);
    CREATE TABLE agencies(id uuid PRIMARY KEY,plan_id uuid);
    CREATE TABLE capability_catalog(key text PRIMARY KEY,is_active boolean);
    CREATE TABLE plan_capabilities(plan_id uuid,capability_key text,PRIMARY KEY(plan_id,capability_key));
    CREATE TABLE patient_service_contracts(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid NOT NULL,patient_id uuid NOT NULL,
      contract_name text,contract_type text NOT NULL,service_type text NOT NULL,billing_code_id uuid,
      bill_rate numeric,bill_unit_type text NOT NULL DEFAULT 'hour',weekly_hours_limit numeric,
      effective_date date NOT NULL,end_date date,status text NOT NULL DEFAULT 'active',note text,
      created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
      bill_mileage boolean NOT NULL DEFAULT false,mileage_bill_rate_per_mile numeric);
    CREATE TABLE audit_log(id uuid DEFAULT gen_random_uuid(),agency_id uuid,table_name text,record_id uuid,
      action text,performed_by_user_id uuid,details jsonb);
    CREATE TABLE scheduled_visits(id uuid,agency_id uuid,contract_id uuid);
    CREATE TABLE visit_series(id uuid,agency_id uuid,contract_id uuid);
    CREATE TABLE visit_financials(contract_id uuid,agency_id uuid,snapshot jsonb);
  `)
  await db.query("INSERT INTO user_profiles VALUES($1,'company_owner',$2,true)",[USER,AGENCY])
  await db.query("INSERT INTO user_agency_roles VALUES($1,$2,'company_owner','active')",[USER,AGENCY])
  await db.query('INSERT INTO patients VALUES($1,$3),($2,$4)',[PATIENT,FOREIGN_PATIENT,AGENCY,FOREIGN])
  await db.query('INSERT INTO billing_codes VALUES($1)',[CODE])
  await db.query('INSERT INTO agencies VALUES($1,$2)',[AGENCY,CODE])
  await db.exec("INSERT INTO capability_catalog VALUES('care_operations',true),('client_management',true)")
  await db.query("INSERT INTO plan_capabilities VALUES($1,'care_operations'),($1,'client_management')",[CODE])
  jest.mocked(getSession).mockResolvedValue({user:{id:USER},profile:{role:'admin',agency_id:FOREIGN}} as Awaited<ReturnType<typeof getSession>>)
})

afterAll(async () => { await db?.close() })

const contract = (patient_id=PATIENT) => ({
  patient_id,contract_name:'Current plan',contract_type:'billing',service_type:'non_skilled' as const,
  billing_code_id:null,bill_rate:42,bill_unit_type:'hour' as const,weekly_hours_limit:20,
  effective_date:'2026-01-01',end_date:null,note:null,bill_mileage:false,mileage_bill_rate_per_mile:null,
})

test.each(['non_skilled','skilled'] as const)('same-service %s contracts stay independently active through create, edit, activate and reads',async service_type=>{
  const first=await createServiceContract({...contract(),service_type,end_date:'2030-12-31'})
  const second=await createServiceContract({...contract(),service_type,contract_name:'Second independent plan',effective_date:'2026-02-01',weekly_hours_limit:29,bill_rate:80})
  expect(first.error).toBeNull();expect(second.error).toBeNull()
  const page=await readClientContractPage({patientId:PATIENT,asOf:'2026-03-01',phase:'current'})
  expect(page.totalCount).toBe(2)
  expect(page.rows.every(row=>row.phase==='current'&&row.status==='active')).toBe(true)
  expect(page.rows.find(row=>row.id===first.data!.id)).toMatchObject({end_date:'2030-12-31'})
  expect(page.rows.map(row=>Number(row.weekly_hours_limit)).sort()).toEqual([20,29])
  const before=(await db.query('SELECT * FROM patient_service_contracts ORDER BY id')).rows
  await readServiceContracts(PATIENT);await readClientContractPage({patientId:PATIENT,asOf:'2026-03-01'})
  expect((await db.query('SELECT * FROM patient_service_contracts ORDER BY id')).rows).toEqual(before)
  expect((await setContractStatus(first.data!.id,'inactive')).error).toBeNull()
  expect((await setContractStatus(first.data!.id,'active')).error).toBeNull()
  expect((await updateContractDetails(second.data!.id,{weekly_hours_limit:31})).error).toBeNull()
  expect((await readServiceContracts(PATIENT)).data!.map(row=>row.status)).toEqual(['active','active'])
  expect((await readServiceContracts(PATIENT)).data!.find(row=>row.id===first.data!.id)?.end_date).toBe('2030-12-31')
})

test('future/expired contracts do not rewrite peers or revive previously inactive rows',async()=>{
  const first=await createServiceContract(contract())
  await setContractStatus(first.data!.id,'inactive')
  await createServiceContract({...contract(),effective_date:'2999-01-01'})
  await createServiceContract({...contract(),effective_date:'2020-01-01',end_date:'2020-12-31'})
  const rows=(await readServiceContracts(PATIENT)).data!
  expect(rows.find(row=>row.id===first.data!.id)).toMatchObject({status:'inactive',end_date:null})
  const page=await readClientContractPage({patientId:PATIENT,asOf:'2026-03-01'})
  expect(page.rows.filter(row=>row.phase==='future')).toHaveLength(1)
  expect(page.rows.filter(row=>row.phase==='ended')).toHaveLength(2)
})

test('creating another contract rolls back fully on audit failure without closing the first',async()=>{
  const first=await createServiceContract(contract());failAudit=true
  expect((await createServiceContract({...contract(),effective_date:'2026-02-01'})).error).toBeTruthy()
  expect((await db.query('SELECT id,status,end_date FROM patient_service_contracts')).rows).toEqual([{id:first.data!.id,status:'active',end_date:null}])
})

test.each(['scheduled_visits','visit_series','visit_financials'])('linked %s preserves the contract identity on delete',async table=>{
  const created=await createServiceContract(contract())
  await db.query(`INSERT INTO ${table}(agency_id,contract_id) VALUES($1,$2)`,[AGENCY,created.data!.id])
  expect((await deleteContract(created.data!.id)).error?.message).toContain('linked')
  expect((await db.query('SELECT id FROM patient_service_contracts')).rows).toEqual([{id:created.data!.id}])
})

test('overall client cap stays separate from concurrent billing contract limits',async()=>{
  await createWeeklyHours({patient_id:PATIENT,total_hours:40,effective_date:'2026-01-01'})
  await createWeeklyHours({patient_id:PATIENT,total_hours:45,effective_date:'2026-02-01'})
  await createServiceContract(contract());await createServiceContract({...contract(),weekly_hours_limit:30})
  expect(Number((await readActiveWeeklyHours(PATIENT,'2026-03-01'))!.total_hours)).toBe(45)
  expect((await readServiceContracts(PATIENT)).data).toHaveLength(2)
})

test('creates and reads an agency-scoped contract with identifier-only audits', async () => {
  const created=await createServiceContract(contract())
  expect(created.error).toBeNull()
  expect(created.data?.status).toBe('active')
  const read=await readServiceContracts(PATIENT)
  expect(read.data).toHaveLength(1)
  const audits=await db.query<{details:unknown}>('SELECT details FROM audit_log ORDER BY action')
  expect(audits.rows).toHaveLength(2)
  expect(JSON.stringify(audits.rows)).not.toContain('Current plan')
  expect(JSON.stringify(audits.rows)).not.toContain('42')
})

test('Client Management alone manages service contracts without gaining Care Operations',async()=>{
  await db.exec("DELETE FROM plan_capabilities WHERE capability_key='care_operations'")
  const created=await createServiceContract(contract())
  expect(created.error).toBeNull()
  expect(created.data?.billing_code_id).toBeNull()
  expect((await readServiceContracts(PATIENT)).data).toHaveLength(1)
  expect((await readClientContractPage({patientId:PATIENT,asOf:'2026-11-01'})).totalCount).toBe(1)
  expect((await readClientContractForEdit(PATIENT,created.data!.id)).id).toBe(created.data!.id)
  expect((await updateContractDetails(created.data!.id,{contract_name:'Synthetic edited'})).error).toBeNull()
  expect((await setContractStatus(created.data!.id,'inactive')).error).toBeNull()
  expect((await readWeeklyHours(PATIENT)).error).toBeTruthy()
  expect((await createWeeklyHours({patient_id:PATIENT,total_hours:5,effective_date:'2026-01-01'})).error).toBeTruthy()
  await expect(withCareOperationsManager(async()=>true)).rejects.toThrow()
  expect((await deleteContract(created.data!.id)).error).toBeNull()
})

test('new billing-code assignment is rejected while editing preserves a legacy code',async()=>{
  expect((await createServiceContract({...contract(),billing_code_id:CODE})).error?.message).toContain('not enabled')
  const created=await createServiceContract(contract())
  await db.query('UPDATE patient_service_contracts SET billing_code_id=$1 WHERE id=$2',[CODE,created.data!.id])
  await db.exec("DELETE FROM plan_capabilities WHERE capability_key='care_operations'")
  const result=await saveClientContractAction({...contract(),id:created.data!.id,billing_code_id:CODE,contract_name:'Legacy edited'})
  expect(result.success).toBe(true)
  expect((await db.query('SELECT billing_code_id FROM patient_service_contracts WHERE id=$1',[created.data!.id])).rows[0]).toEqual({billing_code_id:CODE})
})

test('Client Management cannot use contract endpoints to access legacy weekly-hours operations',async()=>{
  const legacy=await createWeeklyHours({patient_id:PATIENT,total_hours:5,effective_date:'2026-01-01'})
  expect(legacy.error).toBeNull()
  await db.exec("DELETE FROM plan_capabilities WHERE capability_key='care_operations'")
  await expect(readClientContractForEdit(PATIENT,legacy.data!.id)).rejects.toThrow()
  expect((await updateContractDetails(legacy.data!.id,{note:'Synthetic'})).error).toBeTruthy()
  expect((await setContractStatus(legacy.data!.id,'inactive')).error).toBeTruthy()
  expect((await deleteContract(legacy.data!.id)).error).toBeTruthy()
})

test('rejects cross-agency patients and inactive memberships', async () => {
  expect((await createServiceContract(contract(FOREIGN_PATIENT))).error?.message).toMatch(/agency/i)
  await db.exec("UPDATE user_agency_roles SET status='invited'")
  expect((await createServiceContract(contract())).error).not.toBeNull()
  expect((await db.query('SELECT 1 FROM patient_service_contracts')).rows).toHaveLength(0)
})

test('detail and rate changes are atomic when audit insertion fails', async () => {
  const created=await createServiceContract(contract())
  failAudit=true
  const result=await updateContractDetails(created.data!.id,{contract_name:'Changed',bill_rate:99})
  expect(result.error).not.toBeNull()
  const row=(await db.query<{contract_name:string;bill_rate:number}>('SELECT contract_name,bill_rate FROM patient_service_contracts')).rows[0]
  expect(row.contract_name).toBe('Current plan')
  expect(Number(row.bill_rate)).toBe(42)
})

test('delete rolls back when its audit cannot be written', async () => {
  const created=await createServiceContract(contract())
  failAudit=true
  expect((await deleteContract(created.data!.id)).error).not.toBeNull()
  expect((await db.query('SELECT 1 FROM patient_service_contracts')).rows).toHaveLength(1)
})

test.each(['care-only','none'])('%s cannot read or mutate contracts through old or new entry points', async mode => {
  const created=await createServiceContract(contract())
  if(mode!=='care-only')await db.exec("DELETE FROM plan_capabilities WHERE capability_key='care_operations'")
  if(mode!=='client-only')await db.exec("DELETE FROM plan_capabilities WHERE capability_key='client_management'")
  expect((await readServiceContracts(PATIENT)).error).toBeTruthy()
  expect((await readWeeklyHours(PATIENT)).error).toBeTruthy()
  expect(await readActiveWeeklyHours(PATIENT,'2026-02-01')).toBeNull()
  expect((await createServiceContract(contract())).error).toBeTruthy()
  expect((await createWeeklyHours({patient_id:PATIENT,total_hours:5,effective_date:'2026-01-01'})).error).toBeTruthy()
  expect((await updateContractDetails(created.data!.id,{bill_rate:99})).error).toBeTruthy()
  expect((await setContractStatus(created.data!.id,'inactive')).error).toBeTruthy()
  expect((await deleteContract(created.data!.id)).error).toBeTruthy()
  await expect(readClientContractPage({patientId:PATIENT,asOf:'2026-02-01'})).rejects.toThrow()
  await expect(readClientContractForEdit(PATIENT,created.data!.id)).rejects.toThrow()
  expect(Number((await db.query<{bill_rate:number}>('SELECT bill_rate FROM patient_service_contracts')).rows[0].bill_rate)).toBe(42)
})

test('contract pagination, server search/filter/sort and summaries remain bounded and omit notes',async()=>{
  // Existing legacy rows remain supported; the new UI creates limits on billing contracts only.
  await db.query(`INSERT INTO patient_service_contracts(agency_id,patient_id,contract_type,service_type,weekly_hours_limit,effective_date)
    VALUES($1,$2,'weekly_hours','non_skilled',10,'2026-01-01')`,[AGENCY,PATIENT])
  await db.query(`INSERT INTO patient_service_contracts(agency_id,patient_id,contract_name,contract_type,service_type,bill_rate,weekly_hours_limit,effective_date,note)
    SELECT $1,$2,'Synthetic '||lpad(n::text,2,'0'),'Private Pay',CASE WHEN n%2=0 THEN 'skilled' ELSE 'non_skilled' END,n,20,'2026-01-01','Synthetic private note' FROM generate_series(1,60) n`,[AGENCY,PATIENT])
  const query={patientId:PATIENT,asOf:'2026-02-01',sort:'name',dir:'asc'}
  const first=await readClientContractPage(query),second=await readClientContractPage({...query,page:1}),last=await readClientContractPage({...query,page:2})
  expect(first.rows).toHaveLength(25);expect(second.rows).toHaveLength(25);expect(last.rows).toHaveLength(10)
  expect(new Set([...first.rows,...second.rows,...last.rows].map(r=>r.id)).size).toBe(60)
  expect(first.totalCount).toBe(60);expect(first.summary).toHaveLength(0)
  expect(JSON.stringify(first)).not.toContain('Synthetic private note')
  const filtered=await readClientContractPage({...query,search:'Synthetic 1',serviceType:'skilled'})
  expect(filtered.totalCount).toBe(5)
  expect(filtered.rows.map(r=>r.contract_name)).toEqual(['Synthetic 10','Synthetic 12','Synthetic 14','Synthetic 16','Synthetic 18'])
  const empty=await readClientContractPage({...query,page:50})
  expect(empty.rows).toEqual([]);expect(empty.totalCount).toBe(60)
  expect((await readWeeklyHours(PATIENT)).data).toHaveLength(1)
  await expect(readClientContractPage({...query,sort:'note;DROP TABLE patients'})).rejects.toThrow()
})

test('phases match the existing full-history helper even with filters/pages, future/inactive/tied rows',async()=>{
  const variants=[
    {name:'Earlier',effective:'2026-01-01',status:'active'}, {name:'Winner',effective:'2026-02-01',status:'active'},
    {name:'Future',effective:'2026-06-01',status:'scheduled'}, {name:'Voided',effective:'2026-03-01',status:'inactive'},
  ]
  for(const v of variants)await db.query(`INSERT INTO patient_service_contracts(agency_id,patient_id,contract_name,contract_type,service_type,effective_date,status) VALUES($1,$2,$3,'Private Pay','non_skilled',$4,$5)`,[AGENCY,PATIENT,v.name,v.effective,v.status])
  const all=(await readServiceContracts(PATIENT)).data!
  const page=await readClientContractPage({patientId:PATIENT,asOf:'2026-04-01',search:'Earlier'})
  expect(page.rows).toHaveLength(1)
  expect(page.rows[0].phase).toBe(patientServiceContractUiPhase(all.find(r=>r.contract_name==='Earlier')!,all,'2026-04-01'))
  const unfiltered=await readClientContractPage({patientId:PATIENT,asOf:'2026-04-01'})
  for(const r of unfiltered.rows)expect(r.phase).toBe(patientServiceContractUiPhase(all.find(x=>x.id===r.id)!,all,'2026-04-01'))
})

test('list/editor enforce client scope under forced RLS and audit failure cannot yield a payload',async()=>{
  const created=await createServiceContract(contract())
  await db.exec(`ALTER TABLE patient_service_contracts ENABLE ROW LEVEL SECURITY;ALTER TABLE patient_service_contracts FORCE ROW LEVEL SECURITY;
    CREATE POLICY scope ON patient_service_contracts TO mycaresight_app USING(agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid)`)
  await expect(readClientContractPage({patientId:FOREIGN_PATIENT,asOf:'2026-02-01'})).rejects.toThrow()
  await expect(readClientContractForEdit(FOREIGN_PATIENT,created.data!.id)).rejects.toThrow()
  expect((await readClientContractForEdit(PATIENT,created.data!.id)).note).toBeNull()
  failAudit=true
  await expect(readClientContractPage({patientId:PATIENT,asOf:'2026-02-01'})).rejects.toThrow()
})

test('shared validation rejects billing assignments and edits persist service type and weekly hours',async()=>{
  const invalid=await saveClientContractAction({...contract(),billing_code_id:CODE})
  expect(invalid.success).toBe(false)
  if(!invalid.success&&'fieldErrors' in invalid)expect(invalid.fieldErrors?.billing_code_id).toBeDefined()
  expect((await db.query('SELECT 1 FROM patient_service_contracts')).rows).toHaveLength(0)
  const created=await saveClientContractAction(contract())
  expect(created.success).toBe(true)
  if(!created.success)throw Error('Synthetic creation failed')
  const edited=await saveClientContractAction({...contract(),id:created.data.id,service_type:'skilled',weekly_hours_limit:100,bill_rate:55})
  expect(edited.success).toBe(true)
  const row=(await db.query<{service_type:string;weekly_hours_limit:number;bill_rate:number}>('SELECT service_type,weekly_hours_limit,bill_rate FROM patient_service_contracts')).rows[0]
  expect(row.service_type).toBe('skilled');expect(Number(row.weekly_hours_limit)).toBe(100);expect(Number(row.bill_rate)).toBe(55)
  expect(revalidatePath).toHaveBeenCalledWith('/pages/agency/care-visits')
  expect(revalidatePath).toHaveBeenCalledWith('/pages/agency/reports/payroll-billing')
})

test('actions suppress provider errors and cannot report successful changes after access is removed',async()=>{
  const created=await createServiceContract(contract())
  await db.exec("DELETE FROM plan_capabilities WHERE capability_key='client_management'")
  expect((await listClientContractsAction({patientId:PATIENT,asOf:'2026-02-01'})).success).toBe(false)
  expect((await changeClientContractAction(created.data!.id,'delete')).success).toBe(false)
  expect(revalidatePath).not.toHaveBeenCalled()
  expect((await db.query('SELECT 1 FROM patient_service_contracts')).rows).toHaveLength(1)
})

test('013 installs forced RLS, exact policies, scoped grants, and the timeline index', async () => {
  await db.exec(`
    ALTER TABLE visit_financials ENABLE ROW LEVEL SECURITY;
    CREATE POLICY visit_financials_manager_update ON visit_financials FOR UPDATE TO mycaresight_app USING (true) WITH CHECK (true);
    CREATE FUNCTION visit_financial_manager_can_read(uuid) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT true';
    GRANT INSERT ON audit_log TO mycaresight_app;
    GRANT SELECT,INSERT,UPDATE,DELETE ON patient_service_contracts TO mycaresight_app;
  `)
  const migration=readFileSync(join(process.cwd(),'scripts/migrations/013-patient-service-contract-access.sql'),'utf8')
  await db.exec(migration)
  const [state]=((await db.query<{forced:boolean;policies:number;agency_update:boolean;index_ready:boolean}>(`
    SELECT c.relrowsecurity AND c.relforcerowsecurity forced,
      (SELECT count(*)::integer FROM pg_policies WHERE schemaname='public' AND tablename='patient_service_contracts') policies,
      has_column_privilege('mycaresight_app','public.patient_service_contracts','agency_id','UPDATE') agency_update,
      to_regclass('public.patient_service_contracts_agency_patient_timeline_idx') IS NOT NULL index_ready
    FROM pg_class c WHERE c.oid='public.patient_service_contracts'::regclass`)).rows)
  expect(state).toEqual({forced:true,policies:4,agency_update:false,index_ready:true})
})

test('contract list computes current status without row locks or modifying stored contracts',async()=>{
  await db.query(`INSERT INTO patient_service_contracts(agency_id,patient_id,contract_type,service_type,effective_date,status)
    VALUES($1,$2,'Private Pay','non_skilled','2020-01-01','scheduled')`,[AGENCY,PATIENT])
  const page=await readClientContractPage({patientId:PATIENT,asOf:'2026-11-30'})
  expect(page.rows[0]).toMatchObject({status:'active',phase:'current'})
  expect((await db.query('SELECT status FROM patient_service_contracts')).rows[0]).toEqual({status:'scheduled'})
  expect((await db.query("SELECT count(*)::int n FROM audit_log WHERE details->>'operation'='list_client_contracts'")).rows[0]).toEqual({n:1})
})

test('full contract edits retain identity/code, validate date order and leave other date boundaries and financial snapshots alone',async()=>{
  const created=await createServiceContract(contract())
  await db.query("INSERT INTO visit_financials(contract_id,snapshot) VALUES($1,'{\"syntheticRate\":42}')",[created.data!.id])
  const change={...contract(),id:created.data!.id,contract_type:'Insurance',service_type:'skilled',bill_unit_type:'visit',
    weekly_hours_limit:33,effective_date:'2020-02-01',end_date:'2030-01-01',status:'inactive',bill_rate:70,note:'Synthetic edit',bill_mileage:true,mileage_bill_rate_per_mile:1.5}
  const result=await saveClientContractAction(change)
  expect(result.success).toBe(true)
  if(!result.success)throw Error('Synthetic edit failed')
  expect(result.data).toMatchObject({id:created.data!.id,patient_id:PATIENT,billing_code_id:null,contract_type:'Insurance',
    service_type:'skilled',bill_unit_type:'visit',effective_date:'2020-02-01',end_date:'2030-01-01',status:'inactive',note:'Synthetic edit'})
  expect(Number(result.data.weekly_hours_limit)).toBe(33)
  expect((await db.query('SELECT snapshot FROM visit_financials')).rows[0]).toEqual({snapshot:{syntheticRate:42}})
  expect((await saveClientContractAction({...change,effective_date:'2031-01-01'})).success).toBe(false)
  expect((await saveClientContractAction({...change,patient_id:FOREIGN_PATIENT})).success).toBe(false)
})

test('client navigation is tenant-scoped, stable and bounded; unopened picker loads no client list',async()=>{
  await db.query(`INSERT INTO patients(id,agency_id,first_name,last_name)
    SELECT gen_random_uuid(),$1,'Synthetic',lpad(n::text,4,'0') FROM generate_series(1,125)n`,[AGENCY])
  const neighbors=await readClientNavigation({patientId:PATIENT})
  expect(neighbors.rows).toEqual([]);expect(neighbors.totalCount).toBe(0)
  const a=await readClientNavigation({patientId:PATIENT,includeList:true}),b=await readClientNavigation({patientId:PATIENT,includeList:true,page:1})
  expect(a.rows).toHaveLength(50);expect(b.rows).toHaveLength(50);expect(a.totalCount).toBe(126)
  expect(new Set([...a.rows,...b.rows].map(r=>r.id)).size).toBe(100)
  expect(a.rows[0].id).not.toBe(FOREIGN_PATIENT)
  expect(Object.keys(a.rows[0]).sort()).toEqual(['first_name','id','last_name'])
  const found=await readClientNavigation({patientId:PATIENT,includeList:true,search:'0125'})
  expect(found.rows).toHaveLength(1)
  await expect(readClientNavigation({patientId:FOREIGN_PATIENT})).rejects.toThrow()
  failAudit=true
  await expect(readClientNavigation({patientId:PATIENT})).rejects.toThrow()
  failAudit=false
  await db.exec("UPDATE user_agency_roles SET status='pending'")
  await expect(readClientNavigation({patientId:PATIENT})).rejects.toThrow()
})
