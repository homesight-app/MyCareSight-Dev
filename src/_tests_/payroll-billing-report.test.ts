/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { getSession } from '@/lib/auth'
import { fetchPayrollReportPage } from '@/lib/payroll-billing-report'
import { createFinancialExport, downloadFinancialExport, readFinancialExportHistory, csvCell } from '@/lib/repositories/financial-exports'
import { payrollReportQuerySchema } from '@/lib/schemas/financial-maintenance'

jest.mock('server-only',()=>({}),{virtual:true})
jest.mock('@/lib/auth',()=>({getSession:jest.fn()}))
let db:PGlite
jest.mock('postgres',()=>{
  const tag=(executor:()=>Pick<PGlite,'query'>)=>(strings:TemplateStringsArray,...values:unknown[])=>{
    const fragment={strings,values,then(resolve:(rows:unknown[])=>unknown,reject:(error:unknown)=>unknown){
      const params:unknown[]=[]
      const compile=(part:{strings:readonly string[];values:unknown[]}):string=>part.strings.reduce((text,chunk,index)=>{
        if(index===part.values.length)return text+chunk
        const value=part.values[index]
        if(value&&typeof value==='object'&&'strings'in value&&'values'in value)return text+chunk+compile(value as typeof part)
        params.push(value);return text+chunk+'$'+params.length
      },'')
      return executor().query(compile(fragment),params).then(r=>r.rows).then(resolve,reject)
    }}
    return fragment
  }
  const pool=Object.assign(tag(()=>db),{begin:async(fn:(tx:ReturnType<typeof tag>)=>Promise<unknown>)=>db.transaction(async tx=>{await tx.exec('SET LOCAL ROLE mycaresight_app');return fn(tag(()=>tx))})})
  return {__esModule:true,default:()=>pool}
})
const id=(n:number)=>`98000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const A=id(1), B=id(2), user=id(3), worker=id(4), patient=id(5), contract=id(6), plan=id(7)
const range={dateFrom:'2026-12-20',dateTo:'2026-12-26'}
const read=(args:Record<string,unknown>={})=>fetchPayrollReportPage(A,payrollReportQuerySchema.parse({...range,...args}))
const request=(n:number,kind:'payroll'|'billing'='payroll')=>({kind,...range,requestId:id(n),acknowledgeLegacy:true,acknowledgePending:true,acknowledgeAdjustments:true})
async function confirmExport(input:ReturnType<typeof request>){
  const review=await createFinancialExport(input)
  if(!review.preview)return review
  return createFinancialExport({...input,previewToken:review.preview.token})
}

beforeAll(async()=>{
  db=new PGlite()
  await db.exec(`CREATE ROLE mycaresight_app LOGIN NOBYPASSRLS; CREATE ROLE mycaresight_schema_owner NOLOGIN;
    GRANT USAGE,CREATE ON SCHEMA public TO mycaresight_schema_owner; GRANT USAGE ON SCHEMA public TO mycaresight_app;
    CREATE TABLE agencies(id uuid PRIMARY KEY,plan_id uuid); CREATE TABLE user_profiles(id uuid PRIMARY KEY,role text,agency_id uuid,is_active boolean);
    CREATE TABLE user_agency_roles(user_id uuid,agency_id uuid,role text,status text);
    CREATE TABLE capability_catalog(key text PRIMARY KEY,is_active boolean); CREATE TABLE plan_capabilities(plan_id uuid,capability_key text);
    CREATE TABLE agency_configurations(agency_id uuid PRIMARY KEY,work_week_start integer DEFAULT 0,allow_weekends boolean DEFAULT true,weekend_rate_multiplier numeric,overtime_threshold_weekly numeric DEFAULT 40,overtime_threshold_daily numeric,overtime_rate_multiplier numeric DEFAULT 1.5,holidays jsonb DEFAULT '[]',mileage_reimbursement_enabled boolean DEFAULT false,mileage_reimbursement_start_date date,mileage_rate_per_mile numeric);
    CREATE TABLE patients(id uuid PRIMARY KEY,agency_id uuid,first_name text,last_name text);
    CREATE TABLE caregiver_members(id uuid PRIMARY KEY,agency_id uuid,first_name text,last_name text,employee_id text);
    CREATE TABLE patient_service_contracts(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,bill_mileage boolean,mileage_bill_rate_per_mile numeric);
    CREATE TABLE scheduled_visits(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,caregiver_member_id uuid,visit_type text,visit_timezone text,visit_date date,scheduled_start_time time,scheduled_end_time time,scheduled_end_date date,mileage_miles numeric,status text,UNIQUE(agency_id,id));
    CREATE TABLE visit_time_entries(id uuid PRIMARY KEY,agency_id uuid,scheduled_visit_id uuid,adjusted_start_time timestamptz,adjusted_end_time timestamptz,clock_in_time timestamptz,clock_out_time timestamptz,caregiver_member_id uuid);
    CREATE TABLE visit_approvals(id uuid PRIMARY KEY,agency_id uuid,visit_time_entry_id uuid,scheduled_visit_id uuid,approval_status text);
    CREATE TABLE visit_financials(id uuid PRIMARY KEY,agency_id uuid,scheduled_visit_id uuid,contract_id uuid,billing_code_id uuid,service_type text,approved_actual_hours numeric,approved_billable_hours numeric,pay_rate numeric,pay_unit_type text,pay_amount numeric,bill_rate numeric,bill_unit_type text,bill_amount numeric,calculation_basis jsonb,status text);
    CREATE TABLE audit_log(agency_id uuid,table_name text,record_id uuid,action text,performed_by_user_id uuid,details jsonb);
    CREATE FUNCTION public.visit_financial_manager_can_read(target uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT target::text=current_setting('app.current_agency_id',true) AND current_setting('app.current_user_role',true) IN ('company_owner','care_coordinator') $$;
    GRANT SELECT,INSERT ON ALL TABLES IN SCHEMA public TO mycaresight_app; GRANT REFERENCES ON agencies,scheduled_visits TO mycaresight_schema_owner;
    ALTER TABLE visit_time_entries OWNER TO mycaresight_schema_owner;
    INSERT INTO agencies VALUES('${A}','${plan}'),('${B}','${plan}'); INSERT INTO user_profiles VALUES('${user}','company_owner','${A}',true);
    INSERT INTO user_agency_roles VALUES('${user}','${A}','company_owner','active');
    INSERT INTO capability_catalog VALUES('care_operations',true),('client_management',true),('analytics_reporting',true);
    INSERT INTO plan_capabilities VALUES('${plan}','care_operations'),('${plan}','client_management'),('${plan}','analytics_reporting');
    INSERT INTO agency_configurations(agency_id) VALUES('${A}');
    INSERT INTO patients VALUES('${patient}','${A}','Synthetic','Client'); INSERT INTO caregiver_members VALUES('${worker}','${A}','Synthetic','Caregiver','EMP001');
    INSERT INTO patient_service_contracts VALUES('${contract}','${A}','${patient}',true,1);
  `)
  await db.transaction(async tx=>{await tx.exec('SET LOCAL ROLE mycaresight_schema_owner');await tx.exec(readFileSync('scripts/migrations/074-financial-export-history.sql','utf8'))})
  const result=await db.query<Record<string,boolean>>(readFileSync('scripts/migrations/074-verify-financial-export-history.sql','utf8'))
  expect(Object.values(result.rows[0]).every(Boolean)).toBe(true)
  await db.transaction(async tx=>{await tx.exec('SET LOCAL ROLE mycaresight_schema_owner');await tx.exec(readFileSync('scripts/migrations/075-payroll-worked-time-index.sql','utf8'))})
  expect((await db.query<Record<string,boolean>>(readFileSync('scripts/migrations/075-verify-payroll-worked-time-index.sql','utf8'))).rows[0].indexed_worked_time).toBe(true)
  jest.mocked(getSession).mockResolvedValue({user:{id:user}} as Awaited<ReturnType<typeof getSession>>)
},60000)
afterAll(async()=>{await db?.close()})
beforeEach(async()=>{
  await db.exec("TRUNCATE financial_export_items,financial_export_batches,visit_financials,visit_approvals,visit_time_entries,scheduled_visits; UPDATE agency_configurations SET weekend_rate_multiplier=NULL,overtime_threshold_daily=NULL,overtime_threshold_weekly=40,mileage_rate_per_mile=0,holidays='[]'; UPDATE patient_service_contracts SET mileage_bill_rate_per_mile=1")
  await visit(100,'2026-12-21',2,{unit:'visit',rate:50,miles:10})
  await visit(101,'2026-12-22',2,{unit:'15_min_unit',rate:10})
})

async function visit(n:number,date:string,actual:number,options:{unit?:string;rate?:number;status?:string;start?:string;end?:string;endDate?:string;miles?:number}={}){
  const v=id(n), entry=id(n+1000), rate=options.rate??20, unit=options.unit??'hour', status=options.status??'approved', start=options.start??'08:00', end=options.end??`${String(8+actual).padStart(2,'0')}:00`, endDate=options.endDate??date
  const amount=unit==='visit'?rate:unit==='15_min_unit'?rate*actual*4:rate*actual
  const mileage={miles:options.miles??0,payAmount:(options.miles??0)*0.5,billAmount:options.miles??0}
  await db.query('INSERT INTO scheduled_visits VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[v,A,patient,worker,'Synthetic service','UTC',date,start,end,endDate,options.miles??0,'completed'])
  await db.query('INSERT INTO visit_time_entries VALUES($1,$2,$3,NULL,NULL,$4,$5,$6)',[entry,A,v,`${date}T${start}:00Z`,`${endDate}T${end}:00Z`,worker])
  await db.query('INSERT INTO visit_approvals VALUES($1,$2,$3,$4,$5)',[id(n+2000),A,entry,v,status==='approved'?'approved':'needs_update'])
  await db.query('INSERT INTO visit_financials VALUES($1,$2,$3,$4,NULL,$5,$6,$6,$7,$8,$9,40,\'hour\',$10,$11,$12)',[id(n+3000),A,v,contract,'non_skilled',actual,rate,unit,amount,actual*40,JSON.stringify({mileage}),status])
}

test('approved visit and quarter-hour amounts reconcile, mileage is frozen, and report pages aggregate on the server',async()=>{
  const data=await read()
  expect(data.rows).toEqual(expect.arrayContaining([expect.objectContaining({id:id(100),payAmount:55,billAmount:90}),expect.objectContaining({id:id(101),payAmount:80})]))
  await db.exec('UPDATE agency_configurations SET mileage_rate_per_mile=10; UPDATE patient_service_contracts SET mileage_bill_rate_per_mile=20;')
  expect((await read()).totals).toMatchObject({payAmount:135,billAmount:170,visitCount:2})
  expect((await read({view:'payroll'})).rows).toEqual([expect.objectContaining({id:worker,payAmount:135,visitCount:2})])
  expect((await read({view:'billing'})).rows).toEqual([expect.objectContaining({id:patient,billAmount:170,visitCount:2})])
  expect((await read({search:'missing'})).rows).toHaveLength(0)
})

test('daily and weekly premiums include weekend work, exclude pending, and preserve approved hours',async()=>{
  await db.exec('UPDATE agency_configurations SET weekend_rate_multiplier=1.25,overtime_threshold_daily=6,overtime_threshold_weekly=12')
  await visit(102,'2026-12-20',8)
  await visit(103,'2026-12-23',8)
  await visit(104,'2026-12-24',8,{status:'pending'})
  const data=await read()
  expect(data.totals.actualHours).toBe(20)
  expect(data.totals.pendingCount).toBe(1)
  expect(data.totals.otHours).toBe(10)
  expect(data.totals.regHours+data.totals.otHours+data.totals.weekendHours+data.totals.holidayHours).toBe(20)
  expect((await read({dateFrom:'2026-12-23',dateTo:'2026-12-23'})).totals.otHours).toBe(8)
})

test('exports are append-only and idempotent, separate recipients, and retain exact reversals',async()=>{
  const first=await confirmExport(request(900))
  expect(first.batch).toBeDefined()
  expect((await createFinancialExport(request(900))).batch?.id).toBe(first.batch?.id)
  expect((await createFinancialExport(request(901))).error).toMatch(/no new or changed/i)
  const csv=await downloadFinancialExport(first.batch?.id)
  expect(csv?.csv).toContain('EMP001');expect(csv?.csv).not.toContain('Synthetic Client')
  const billing=await confirmExport(request(902,'billing'))
  expect(billing.batch).toBeDefined()
  expect((await downloadFinancialExport(billing.batch?.id))?.csv).not.toContain('EMP001')
  await db.query("UPDATE visit_financials SET status='voided' WHERE scheduled_visit_id=$1",[id(101)])
  const adjustment=await confirmExport(request(903))
  expect(adjustment.batch?.adjustmentCount).toBeGreaterThan(0)
  expect((await downloadFinancialExport(adjustment.batch?.id))?.csv).toContain('Reversal')
  expect(await downloadFinancialExport(first.batch?.id)).toEqual(csv)
  expect((await readFinancialExportHistory(0)).data?.totalCount).toBe(3)
  expect(csvCell('=1+1')).toBe('"\'=1+1"')
  expect(csvCell(-5)).toBe('"-5"')
})

test('pages a larger range without overlapping rows; aggregates reflect all matches',async()=>{
  await db.exec(`INSERT INTO scheduled_visits
    SELECT ('98000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'${A}','${patient}','${worker}','Synthetic service','UTC','2026-11-01','08:00','09:00','2026-11-01',0,'completed' FROM generate_series(400,519) n;
    INSERT INTO visit_time_entries SELECT gen_random_uuid(),agency_id,id,NULL,NULL,'2026-11-01 08:00Z','2026-11-01 09:00Z',caregiver_member_id FROM scheduled_visits WHERE visit_date='2026-11-01';
    INSERT INTO visit_approvals SELECT gen_random_uuid(),agency_id,id,scheduled_visit_id,'approved' FROM visit_time_entries WHERE clock_in_time='2026-11-01 08:00Z';
    INSERT INTO visit_financials SELECT gen_random_uuid(),agency_id,id,'${contract}',NULL,'non_skilled',1,1,20,'hour',20,40,'hour',40,'{"mileage":{"miles":0,"payAmount":0,"billAmount":0}}','approved' FROM scheduled_visits WHERE visit_date='2026-11-01';`)
  const query={dateFrom:'2026-11-01',dateTo:'2026-11-01'}
  const pages=await Promise.all([0,1,2].map(page=>read({...query,page})))
  expect(pages.map(page=>page.rows.length)).toEqual([50,50,20])
  expect(new Set(pages.flatMap(page=>page.rows.map(row=>row.id))).size).toBe(120)
  expect(pages[0].totals).toMatchObject({visitCount:120,actualHours:120,billAmount:4800})
  expect(pages[2].totals).toEqual(pages[0].totals)
})

test('exports require approval warnings and a fresh preview, and history is tenant scoped',async()=>{
  await visit(104,'2026-12-24',8,{status:'pending'})
  expect(await createFinancialExport({...request(920),acknowledgePending:false})).toMatchObject({confirmation:'pending',count:1})
  const review=await createFinancialExport(request(920))
  expect(review.preview).toBeDefined()
  await db.query('UPDATE visit_financials SET pay_amount=55 WHERE scheduled_visit_id=$1',[id(100)])
  const refreshed=await createFinancialExport({...request(920),previewToken:review.preview?.token})
  expect(refreshed.preview?.token).not.toBe(review.preview?.token)
  expect(refreshed.batch).toBeUndefined()
  const saved=await createFinancialExport({...request(920),previewToken:refreshed.preview?.token})
  expect(saved.batch).toBeDefined()
  await db.query('UPDATE user_profiles SET agency_id=$1 WHERE id=$2',[B,user])
  await db.query("INSERT INTO user_agency_roles VALUES($1,$2,'company_owner','active')",[user,B])
  try {
    expect(await downloadFinancialExport(saved.batch?.id)).toBeNull()
    expect((await readFinancialExportHistory(0)).data?.totalCount).toBe(0)
  } finally {await db.query('UPDATE user_profiles SET agency_id=$1 WHERE id=$2',[A,user])}
})

test('incomplete approved hours in an adjacent affected work week block payroll preparation',async()=>{
  await visit(105,'2026-12-20',2)
  await db.query('UPDATE visit_financials SET approved_actual_hours=NULL WHERE scheduled_visit_id=$1',[id(105)])
  const day={dateFrom:'2026-12-21',dateTo:'2026-12-21'}
  expect((await read(day)).totals).toMatchObject({incompleteCount:0,incompleteWeekCount:1})
  expect((await createFinancialExport({...request(930),...day})).error).toMatch(/financial snapshot/i)
})

test('overtime includes corrected actual work scheduled outside the surrounding date buffer',async()=>{
  await db.exec('UPDATE agency_configurations SET overtime_threshold_weekly=4')
  await visit(110,'2026-09-01',4)
  await db.query("UPDATE visit_time_entries SET adjusted_start_time='2026-12-20 08:00Z',adjusted_end_time='2026-12-20 12:00Z' WHERE scheduled_visit_id=$1",[id(110)])
  const report=await read()
  expect(report.totals).toMatchObject({visitCount:2,actualHours:4,otHours:4})
  expect(report.rows).not.toEqual(expect.arrayContaining([expect.objectContaining({id:id(110)})]))
})

test('late approval reconciles earlier exported visits from the same work week without exporting other new visits',async()=>{
  await db.exec('UPDATE agency_configurations SET overtime_threshold_weekly=4')
  const december22={...request(940),dateFrom:'2026-12-22',dateTo:'2026-12-22'}
  const first=await confirmExport(december22)
  expect(first.batch?.amount).toBe(80)
  await visit(111,'2026-12-20',4)
  const late=await confirmExport({...request(941),dateFrom:'2026-12-20',dateTo:'2026-12-20'})
  expect(late.batch).toMatchObject({itemCount:2,adjustmentCount:1,amount:120})
  const csv=await downloadFinancialExport(late.batch?.id)
  expect(csv?.csv).toContain(id(101))
  expect(csv?.csv).not.toContain(id(100))
  expect((await createFinancialExport({...request(942),dateFrom:'2026-12-22',dateTo:'2026-12-22'})).error).toMatch(/no new or changed/i)
})

test('the higher holiday or weekend premium applies once when both match',async()=>{
  await db.exec(`UPDATE agency_configurations SET weekend_rate_multiplier=2,holidays='[{"date":"2026-12-20","rate_multiplier":1.5}]'`)
  await visit(112,'2026-12-20',2)
  const result=(await read()).rows.find(row=>row.id===id(112))
  expect(result).toMatchObject({weekendHours:2,holidayHours:0,weekendPay:80,payAmount:80})
})

test('an incomplete mileage snapshot is excluded and blocks transfer instead of substituting a current rate',async()=>{
  await db.query(`UPDATE visit_financials SET calculation_basis='{"mileage":{"miles":10,"payAmount":5}}' WHERE scheduled_visit_id=$1`,[id(100)])
  expect((await read()).totals).toMatchObject({visitCount:1,incompleteCount:1})
  expect((await createFinancialExport(request(943))).error).toMatch(/financial snapshot/i)
})

test('a voided earlier payroll item is reversed when another visit in its work week is exported',async()=>{
  const first=await confirmExport({...request(944),dateFrom:'2026-12-22',dateTo:'2026-12-22'})
  expect(first.batch?.amount).toBe(80)
  await db.query("UPDATE scheduled_visits SET status='missed' WHERE id=$1",[id(101)])
  await db.query("UPDATE visit_financials SET status='voided' WHERE scheduled_visit_id=$1",[id(101)])
  const later=await confirmExport({...request(945),dateFrom:'2026-12-21',dateTo:'2026-12-21'})
  expect(later.batch).toMatchObject({itemCount:2,adjustmentCount:1,amount:-25})
  expect((await downloadFinancialExport(later.batch?.id))?.csv).toContain('Reversal')
})
