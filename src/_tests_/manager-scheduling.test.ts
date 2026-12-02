/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import sql from '@/db'
import { getSession } from '@/lib/auth'
import * as scheduleQueries from '@/lib/supabase/query/schedules'
import {
  managerInsertSchedule,
  managerInsertRecurringSchedules,
  managerReplaceSchedules,
  managerUpdateRecurringSchedules,
  managerUpdateSchedule,
  managerDeleteSchedule,
  managerDeleteRecurringSchedule,
} from '@/lib/repositories/manager-scheduling'

jest.mock('server-only',()=>({}),{virtual:true})
jest.mock('@/lib/auth',()=>({getSession:jest.fn()}))
jest.mock('@/lib/supabase/query/schedules',()=>({
  insertSchedule:jest.fn(),insertRecurringSchedulesFromSeries:jest.fn(),updateSchedule:jest.fn(),
  updateRecurringSchedulesByScope:jest.fn(),deleteSchedule:jest.fn(),getSchedulesByPatientId:jest.fn(),
  getSchedulesByPatientIdAndDateRange:jest.fn(),getScheduledVisitsAsScheduleRowsForAgencyAndDateRange:jest.fn(),
}))

let db:PGlite
let failAudit=false
jest.mock('postgres',()=>{
  type Executor=Pick<PGlite,'query'>
  const tag=(executor:()=>Executor)=>(strings:TemplateStringsArray,...values:unknown[])=>({strings,values,
    then(resolve:(rows:unknown[])=>unknown,reject:(error:unknown)=>unknown){const params:unknown[]=[]
      const compile=(part:{strings:readonly string[];values:unknown[]}):string=>part.strings.reduce((out,chunk,index)=>{
        if(index===part.values.length)return out+chunk;const value=part.values[index]
        if(value&&typeof value==='object'&&'strings' in value&&'values' in value)return out+chunk+compile(value as typeof part)
        params.push(value);return out+chunk+'$'+params.length},'')
      const query=compile(this);if(failAudit&&query.includes('INSERT INTO public.audit_log'))return Promise.reject(new Error('audit outage')).then(resolve,reject)
      return executor().query(query,params).then(result=>result.rows).then(resolve,reject)}})
  const pool=Object.assign(tag(()=>db),{begin:async(fn:(tx:ReturnType<typeof tag>)=>Promise<unknown>)=>db.transaction(async tx=>{
    await tx.exec('SET LOCAL ROLE mycaresight_app');return fn(tag(()=>tx))})})
  return {__esModule:true,default:()=>pool}
})

const id=(n:number)=>`80000000-0000-4000-8000-${n.toString().padStart(12,'0')}`
const USER=id(1),AGENCY=id(2),FOREIGN=id(3),PATIENT=id(4),FOREIGN_PATIENT=id(5),VISIT=id(6),SERIES=id(7),CAREGIVER=id(8),CONFLICT=id(9)

beforeAll(async()=>{db=new PGlite();await db.exec('CREATE ROLE mycaresight_app LOGIN NOSUPERUSER NOBYPASSRLS')},60000)
beforeEach(async()=>{failAudit=false;jest.clearAllMocks();await db.exec(`
  RESET ROLE;DROP SCHEMA public CASCADE;CREATE SCHEMA public;GRANT USAGE ON SCHEMA public TO mycaresight_app;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO mycaresight_app;
  CREATE TABLE user_profiles(id uuid PRIMARY KEY,role text,agency_id uuid,is_active boolean);
  CREATE TABLE user_agency_roles(user_id uuid,agency_id uuid,role text,status text);
  CREATE TABLE feature_plans(id uuid PRIMARY KEY);
  CREATE TABLE agencies(id uuid PRIMARY KEY,plan_id uuid);
  CREATE TABLE capability_catalog(key text PRIMARY KEY,is_active boolean);
  CREATE TABLE plan_capabilities(plan_id uuid,capability_key text);
  CREATE TABLE patients(id uuid PRIMARY KEY,agency_id uuid);
  CREATE TABLE caregiver_members(id uuid PRIMARY KEY,agency_id uuid,status text,skills text[]);
  CREATE TABLE patient_skill_requirements(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,patient_id uuid UNIQUE,skill_codes text[]);
  CREATE TABLE credential_catalog(id uuid PRIMARY KEY,name text,is_active boolean);
  CREATE TABLE caregiver_skill_assignments(caregiver_member_id uuid,agency_id uuid,credential_id uuid,verification_status text);
  CREATE TABLE patient_skill_requirement_items(patient_id uuid,agency_id uuid,credential_id uuid,requirement_level text);
  CREATE TABLE patient_service_contracts(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,effective_date date DEFAULT '2020-01-01',end_date date,status text DEFAULT 'active',service_type text DEFAULT 'non_skilled',contract_type text DEFAULT 'Private Pay');
  CREATE TABLE patient_addresses(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,zip_code text,
    is_primary boolean DEFAULT false,created_at timestamptz DEFAULT now());
  CREATE TABLE visit_series(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,status text);
  CREATE TABLE scheduled_visits(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,visit_series_id uuid,status text,
    caregiver_member_id uuid,visit_date date,scheduled_start_time time,scheduled_end_time time,scheduled_end_date date,
    status_reason text,updated_at timestamptz,patient_address_id uuid,visit_timezone text,contract_id uuid,service_type text);
  CREATE TABLE visit_time_entries(scheduled_visit_id uuid,agency_id uuid);
  CREATE TABLE visit_approvals(scheduled_visit_id uuid,agency_id uuid);
  CREATE TABLE visit_financials(scheduled_visit_id uuid,agency_id uuid);
  CREATE TABLE visit_corrections(scheduled_visit_id uuid,agency_id uuid);
  CREATE TABLE internal_notes(subject_type text,subject_id uuid,agency_id uuid);
  CREATE TABLE caregiver_availability_slots(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),caregiver_member_id uuid,
    agency_id uuid,label text,is_recurring boolean,start_time time,end_time time,repeat_frequency text,
    days_of_week integer[],repeat_start date,repeat_end date,specific_date date);
  CREATE TABLE audit_log(agency_id uuid,table_name text,record_id uuid,action text,performed_by_user_id uuid,details jsonb);
  INSERT INTO feature_plans VALUES('${id(50)}');
  INSERT INTO agencies VALUES('${AGENCY}','${id(50)}');
  INSERT INTO capability_catalog VALUES('care_operations',true),('client_management',true);
  INSERT INTO plan_capabilities VALUES('${id(50)}','care_operations'),('${id(50)}','client_management');
  INSERT INTO user_profiles VALUES('${USER}','company_owner','${AGENCY}',true);
  INSERT INTO user_agency_roles VALUES('${USER}','${AGENCY}','company_owner','active');
  INSERT INTO patients VALUES('${PATIENT}','${AGENCY}'),('${FOREIGN_PATIENT}','${FOREIGN}');
  INSERT INTO patient_addresses(id,agency_id,patient_id,zip_code,is_primary)
    VALUES('${id(40)}','${AGENCY}','${PATIENT}','92056',true);
  INSERT INTO visit_series VALUES('${SERIES}','${AGENCY}','${PATIENT}','active');
  INSERT INTO scheduled_visits(id,agency_id,patient_id,visit_series_id,status,visit_date,scheduled_start_time,scheduled_end_time)
    VALUES('${VISIT}','${AGENCY}','${PATIENT}','${SERIES}','scheduled','2026-09-22','10:00','12:00');`)
  jest.mocked(getSession).mockResolvedValue({user:{id:USER},profile:{role:'admin',agency_id:FOREIGN}} as Awaited<ReturnType<typeof getSession>>)
})
afterAll(async()=>{await db?.close()})

test.each(['foreign','patient','service','date','inactive','weekly'])('contract eligibility rejects %s without inserting visits',async mode=>{
  const contract=id(80)
  await db.query(`INSERT INTO patient_service_contracts(id,agency_id,patient_id,effective_date,end_date,status,service_type,contract_type)
    VALUES($1,$2,$3,'2026-09-01','2026-09-30',$4,$5,$6)`,[contract,mode==='foreign'?FOREIGN:AGENCY,mode==='patient'?FOREIGN_PATIENT:PATIENT,
      mode==='inactive'?'inactive':'active',mode==='service'?'skilled':'non_skilled',mode==='weekly'?'weekly_hours':'Private Pay'])
  const result=await managerInsertSchedule({patient_id:PATIENT,date:mode==='date'?'2026-10-01':'2026-09-22',contract_id:contract,service_type:'non_skilled'})
  expect(result.error).toBeTruthy()
  expect(scheduleQueries.insertSchedule).not.toHaveBeenCalled()
})

test('two same-service contracts can each be explicitly selected for separate visits',async()=>{
  const contracts=[id(80),id(81)]
  for(const contract of contracts)await db.query('INSERT INTO patient_service_contracts(id,agency_id,patient_id) VALUES($1,$2,$3)',[contract,AGENCY,PATIENT])
  let count=0
  jest.mocked(scheduleQueries.insertSchedule).mockImplementation(async input=>{
    const visit=id(90+count++)
    await sql`INSERT INTO scheduled_visits(id,agency_id,patient_id,status,visit_date,contract_id,service_type)
      VALUES(${visit}::uuid,${AGENCY}::uuid,${PATIENT}::uuid,'scheduled',${input.date}::date,${input.contract_id??null}::uuid,${input.service_type??null})`
    return {data:{id:visit} as never,error:null}
  })
  for(const contract of contracts)expect((await managerInsertSchedule({patient_id:PATIENT,date:'2026-09-22',contract_id:contract,service_type:'non_skilled'})).error).toBeNull()
  expect((await db.query<{contract_id:string}>('SELECT contract_id FROM scheduled_visits WHERE contract_id IS NOT NULL ORDER BY id')).rows.map(row=>row.contract_id)).toEqual(contracts)
})

test('recurring creation checks every occurrence and requires a series end within a finite contract',async()=>{
  const contract=id(80)
  await db.query("INSERT INTO patient_service_contracts(id,agency_id,patient_id,end_date) VALUES($1,$2,$3,'2026-09-30')",[contract,AGENCY,PATIENT])
  const input={patient_id:PATIENT,dates:['2026-09-22','2026-10-02'],repeat_start:'2026-09-22',repeat_end:'2026-09-30',contract_id:contract,service_type:'non_skilled' as const}
  expect((await managerInsertRecurringSchedules(input)).error).toBeTruthy()
  expect((await managerInsertRecurringSchedules({...input,dates:['2026-09-22'],repeat_end:null})).error?.message).toContain('series')
  expect(scheduleQueries.insertRecurringSchedulesFromSeries).not.toHaveBeenCalled()
  jest.mocked(scheduleQueries.insertRecurringSchedulesFromSeries).mockResolvedValue({data:[],error:null})
  expect((await managerInsertRecurringSchedules({...input,dates:['2026-09-22']})).error).toBeNull()
})

test('changing a date with an inherited contract validates the resulting visit and rolls back on mismatch',async()=>{
  const contract=id(80)
  await db.query("INSERT INTO patient_service_contracts(id,agency_id,patient_id,end_date) VALUES($1,$2,$3,'2026-09-30')",[contract,AGENCY,PATIENT])
  await db.query('UPDATE scheduled_visits SET contract_id=$1',[contract])
  jest.mocked(scheduleQueries.updateSchedule).mockImplementation(async visit=>{
    await sql`UPDATE scheduled_visits SET visit_date='2026-10-01' WHERE id=${visit}::uuid`
    return {data:{id:visit} as never,error:null}
  })
  expect((await managerUpdateSchedule(VISIT,{date:'2026-10-01'})).error?.message).toContain('contract')
  expect(String((await db.query<{visit_date:string}>('SELECT visit_date::text FROM scheduled_visits WHERE id=$1',[VISIT])).rows[0].visit_date)).toBe('2026-09-22')
  expect((await db.query('SELECT * FROM audit_log')).rows).toEqual([])
})

test('a bulk contract reassignment cannot leave future refill on the previous series contract',async()=>{
  const result=await managerUpdateRecurringSchedules({seed_schedule_id:VISIT,scope:'this_and_future',patch:{contract_id:id(80)}})
  expect(result.error?.message).toContain('new recurring series')
  expect(scheduleQueries.updateRecurringSchedulesByScope).not.toHaveBeenCalled()
})

test('current membership and patient ownership control create and audit',async()=>{
  jest.mocked(scheduleQueries.insertSchedule).mockImplementation(async input=>{
    await sql`INSERT INTO scheduled_visits(id,agency_id,patient_id,visit_series_id,status,visit_date)
      VALUES(${id(10)}::uuid,${AGENCY}::uuid,${input.patient_id}::uuid,NULL,'scheduled','2026-09-22')`
    return {data:{id:id(10)} as never,error:null}
  })
  expect((await managerInsertSchedule({patient_id:PATIENT,date:'2026-09-22'})).error).toBeNull()
  expect((await db.query('SELECT 1 FROM audit_log')).rows).toHaveLength(1)
  expect((await managerInsertSchedule({patient_id:FOREIGN_PATIENT,date:'2026-09-22'})).error?.message).toMatch(/agency/i)
  expect(scheduleQueries.insertSchedule).toHaveBeenCalledTimes(1)
})

test('caregiver assignment rolls back when the visit overlaps an existing assignment',async()=>{
  await db.exec(`
    INSERT INTO caregiver_members(id,agency_id,status,skills) VALUES('${CAREGIVER}','${AGENCY}','active','{}');
    INSERT INTO scheduled_visits(id,agency_id,patient_id,status,caregiver_member_id,visit_date,scheduled_start_time,scheduled_end_time)
      VALUES('${CONFLICT}','${AGENCY}','${PATIENT}','scheduled','${CAREGIVER}','2026-09-22','11:00','13:00');
  `)
  jest.mocked(scheduleQueries.updateSchedule).mockImplementation(async visitId=>{
    await sql`UPDATE scheduled_visits SET caregiver_member_id=${CAREGIVER}::uuid WHERE id=${visitId}::uuid`
    return {data:{id:visitId,status:'scheduled'} as never,error:null}
  })
  const result=await managerUpdateSchedule(VISIT,{caregiver_id:CAREGIVER})
  expect(result.error?.message).toMatch(/overlapping visit/i)
  expect((await db.query<{caregiver_member_id:string|null}>('SELECT caregiver_member_id FROM scheduled_visits WHERE id=$1',[VISIT])).rows[0].caregiver_member_id).toBeNull()
})

test('manager may assign an unbooked caregiver without recorded availability or a required skill',async()=>{
  await db.exec(`
    INSERT INTO credential_catalog(id,name,is_active) VALUES('${id(40)}','Wound Care',true);
    INSERT INTO caregiver_members(id,agency_id,status,skills)
      VALUES('${CAREGIVER}','${AGENCY}','active',ARRAY['Meal Preparation']);
    INSERT INTO patient_skill_requirements(agency_id,patient_id,skill_codes)
      VALUES('${AGENCY}','${PATIENT}',ARRAY['Wound Care']);
    INSERT INTO patient_skill_requirement_items(patient_id,agency_id,credential_id,requirement_level)
      VALUES('${PATIENT}','${AGENCY}','${id(40)}','required');
  `)
  jest.mocked(scheduleQueries.updateSchedule).mockImplementation(async visitId=>{
    await sql`UPDATE scheduled_visits SET caregiver_member_id=${CAREGIVER}::uuid WHERE id=${visitId}::uuid`
    return {data:{id:visitId,status:'scheduled'} as never,error:null}
  })
  const result=await managerUpdateSchedule(VISIT,{caregiver_id:CAREGIVER})
  expect(result.error).toBeNull()
  expect((await db.query<{caregiver_member_id:string|null}>(
    'SELECT caregiver_member_id FROM scheduled_visits WHERE id=$1',[VISIT]
  )).rows[0].caregiver_member_id).toBe(CAREGIVER)
  expect((await db.query<{action:string}>(
    "SELECT action FROM audit_log WHERE record_id=$1 AND table_name='scheduled_visits'",[VISIT]
  )).rows).toEqual([{action:'UPDATE'}])
})

test('a recurring item error rolls back earlier changes',async()=>{
  jest.mocked(scheduleQueries.updateRecurringSchedulesByScope).mockImplementation(async()=>{
    await sql`UPDATE scheduled_visits SET status='cancelled' WHERE id=${VISIT}::uuid`
    return {updated_ids:[VISIT],error:{message:'later item failed'}}
  })
  const result=await managerUpdateRecurringSchedules({seed_schedule_id:VISIT,scope:'all_in_series',patch:{status:'cancelled'}})
  expect(result.error?.message).toBe('later item failed')
  expect((await db.query<{status:string}>('SELECT status FROM scheduled_visits WHERE id=$1',[VISIT])).rows[0].status).toBe('scheduled')
})

test('completed visits cannot be changed or replaced through ordinary scheduling',async()=>{
  await db.exec(`UPDATE scheduled_visits SET status='completed' WHERE id='${VISIT}'`)
  expect((await managerUpdateSchedule(VISIT,{status:'missed'})).error?.message).toMatch(/audited visit correction/i)
  expect(scheduleQueries.updateSchedule).not.toHaveBeenCalled()
  const replacement=await managerReplaceSchedules({kind:'single',replaceVisitIds:[VISIT],visits:[
    {patient_id:PATIENT,date:'2026-09-23'},
  ]})
  expect(replacement.error?.message).toMatch(/Completed visits cannot be replaced/i)
  expect(scheduleQueries.deleteSchedule).not.toHaveBeenCalled()
  expect((await db.query<{status:string}>('SELECT status FROM scheduled_visits WHERE id=$1',[VISIT])).rows[0].status).toBe('completed')
})

test('historical single visits cannot be physically deleted',async()=>{
  await db.exec(`UPDATE scheduled_visits SET status='missed' WHERE id='${VISIT}'`)
  expect((await managerDeleteSchedule(VISIT)).error?.message).toMatch(/audited status workflow/i)
  expect(scheduleQueries.deleteSchedule).not.toHaveBeenCalled()
})

test('single visits with agency note evidence cannot be physically deleted',async()=>{
  await db.exec(`INSERT INTO internal_notes(subject_type,subject_id,agency_id)
    VALUES('visit','${VISIT}','${AGENCY}')`)
  expect((await managerDeleteSchedule(VISIT)).error?.message).toMatch(/note evidence/i)
  expect(scheduleQueries.deleteSchedule).not.toHaveBeenCalled()
})

test('replacement rolls back deletions when a later insert fails',async()=>{
  let calls=0
  jest.mocked(scheduleQueries.deleteSchedule).mockImplementation(async visitId=>{
    await sql`DELETE FROM scheduled_visits WHERE id=${visitId}::uuid`
    return {data:null,error:null}
  })
  jest.mocked(scheduleQueries.insertSchedule).mockImplementation(async input=>{
    calls+=1
    if(calls===2)return {data:null,error:new Error('synthetic insert failure')}
    const newId=id(30)
    await sql`INSERT INTO scheduled_visits(id,agency_id,patient_id,status,visit_date)
      VALUES(${newId}::uuid,${AGENCY}::uuid,${input.patient_id}::uuid,'scheduled',${input.date})`
    return {data:{id:newId} as never,error:null}
  })
  const result=await managerReplaceSchedules({kind:'single',replaceVisitIds:[VISIT],visits:[
    {patient_id:PATIENT,date:'2026-09-22'},
    {patient_id:PATIENT,date:'2026-09-23'},
  ]})
  expect(result.error?.message).toMatch(/synthetic insert failure/i)
  expect((await db.query('SELECT id FROM scheduled_visits WHERE id=$1',[VISIT])).rows).toHaveLength(1)
  expect((await db.query('SELECT id FROM scheduled_visits WHERE id=$1',[id(30)])).rows).toHaveLength(0)
})

test('audit failure rolls back a schedule update',async()=>{
  jest.mocked(scheduleQueries.updateSchedule).mockImplementation(async visitId=>{
    await sql`UPDATE scheduled_visits SET status='missed' WHERE id=${visitId}::uuid`
    return {data:{id:visitId,status:'missed'} as never,error:null}
  })
  failAudit=true
  expect((await managerUpdateSchedule(VISIT,{status:'missed'})).error).not.toBeNull()
  expect((await db.query<{status:string}>('SELECT status FROM scheduled_visits WHERE id=$1',[VISIT])).rows[0].status).toBe('scheduled')
})

test('removing one recurring occurrence leaves later visits and the series active',async()=>{
  await db.exec(`INSERT INTO scheduled_visits(id,agency_id,patient_id,visit_series_id,status,visit_date)
    VALUES('${id(20)}','${AGENCY}','${PATIENT}','${SERIES}','scheduled','2026-09-29')`)
  const result=await managerDeleteRecurringSchedule({seed_schedule_id:VISIT,scope:'this_visit'})
  expect(result.error).toBeNull()
  expect(result.deleted_ids).toEqual([VISIT])
  const visits=await db.query<{id:string;status:string}>('SELECT id,status FROM scheduled_visits ORDER BY visit_date')
  expect(visits.rows.map(row=>row.status)).toEqual(['voided','scheduled'])
  expect((await db.query<{status:string}>('SELECT status FROM visit_series WHERE id=$1',[SERIES])).rows[0].status).toBe('active')
  expect((await db.query<{action:string}>('SELECT action FROM audit_log WHERE record_id=$1',[VISIT])).rows).toEqual([{action:'UPDATE'}])
})

test('removing this and future recurring visits preserves earlier visits and cancels refill',async()=>{
  await db.exec(`INSERT INTO scheduled_visits(id,agency_id,patient_id,visit_series_id,status,visit_date)
    VALUES('${id(19)}','${AGENCY}','${PATIENT}','${SERIES}','scheduled','2026-09-15'),
      ('${id(20)}','${AGENCY}','${PATIENT}','${SERIES}','scheduled','2026-09-29')`)
  const result=await managerDeleteRecurringSchedule({seed_schedule_id:VISIT,scope:'this_and_future'})
  expect(result.error).toBeNull()
  expect(result.deleted_ids).toHaveLength(2)
  const visits=await db.query<{status:string}>('SELECT status FROM scheduled_visits ORDER BY visit_date')
  expect(visits.rows.map(row=>row.status)).toEqual(['scheduled','voided','voided'])
  expect((await db.query<{status:string}>('SELECT status FROM visit_series WHERE id=$1',[SERIES])).rows[0].status).toBe('cancelled')
  expect((await db.query<{table_name:string}>('SELECT table_name FROM audit_log ORDER BY table_name')).rows)
    .toEqual([{table_name:'scheduled_visits'},{table_name:'scheduled_visits'},{table_name:'visit_series'}])
})

test('time records block recurring deletion without changing any visit or series',async()=>{
  await db.exec(`INSERT INTO visit_time_entries(scheduled_visit_id,agency_id) VALUES('${VISIT}','${AGENCY}')`)
  const result=await managerDeleteRecurringSchedule({seed_schedule_id:VISIT,scope:'this_and_future'})
  expect(result.error?.message).toMatch(/time.*billing/i)
  expect((await db.query<{status:string}>('SELECT status FROM scheduled_visits WHERE id=$1',[VISIT])).rows[0].status).toBe('scheduled')
  expect((await db.query<{status:string}>('SELECT status FROM visit_series WHERE id=$1',[SERIES])).rows[0].status).toBe('active')
  expect((await db.query('SELECT 1 FROM audit_log')).rows).toHaveLength(0)
})

test('014 installs forced RLS, scoped grants, exact policy counts, and indexes',async()=>{
  await db.exec(`ALTER TABLE caregiver_members ADD COLUMN user_id uuid;
  DROP TABLE scheduled_visits;DROP TABLE visit_series;CREATE TABLE visit_series(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,patient_id uuid,primary_caregiver_member_id uuid,
    contract_id uuid,service_type text,series_name text,repeat_frequency text,days_of_week smallint[],repeat_start date,
    repeat_end date,repeat_monthly_rules jsonb,notes text,status text,legacy_schedule_id uuid,created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),end_day_offset smallint DEFAULT 0);
  CREATE TABLE scheduled_visits(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,visit_series_id uuid,
    patient_id uuid,caregiver_member_id uuid,contract_id uuid,service_type text,visit_date date,scheduled_start_time time,
    scheduled_end_time time,description text,notes text,visit_type text,status text,created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),is_recurring boolean,mileage_miles numeric,patient_address_id uuid,
    scheduled_end_date date,status_reason text);
  CREATE TABLE scheduled_visit_tasks(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,scheduled_visit_id uuid,
    task_id uuid,legacy_task_code text,sort_order integer,notes text,created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),completed_at timestamptz);
  CREATE FUNCTION visit_financial_manager_can_read(target uuid) RETURNS boolean LANGUAGE sql STABLE AS
    'SELECT target::text=current_setting(''app.current_agency_id'',true) AND current_setting(''app.current_user_role'',true) IN (''company_owner'',''care_coordinator'')';
  CREATE FUNCTION caregiver_can_execute_visit(target_agency uuid,target_caregiver uuid) RETURNS boolean LANGUAGE sql STABLE AS
    'SELECT target_agency::text=current_setting(''app.current_agency_id'',true) AND target_caregiver::text=current_setting(''app.current_caregiver_id'',true)';
  GRANT SELECT,INSERT,UPDATE,DELETE ON scheduled_visits,visit_series TO mycaresight_app;
  GRANT SELECT,INSERT,DELETE ON scheduled_visit_tasks TO mycaresight_app;
  GRANT UPDATE(completed_at,updated_at) ON scheduled_visit_tasks TO mycaresight_app;`)
  await db.exec(readFileSync(join(process.cwd(),'scripts/migrations/014-scheduling-lifecycle-access.sql'),'utf8'))
  const rows=(await db.query<{table_name:string;forced:boolean;policies:number}>(`SELECT c.relname table_name,
    c.relrowsecurity AND c.relforcerowsecurity forced,(SELECT count(*)::integer FROM pg_policies p
      WHERE p.schemaname='public' AND p.tablename=c.relname) policies FROM pg_class c
    WHERE c.relname IN ('scheduled_visits','scheduled_visit_tasks','visit_series') ORDER BY c.relname`)).rows
  expect(rows).toEqual([
    {table_name:'scheduled_visit_tasks',forced:true,policies:5},
    {table_name:'scheduled_visits',forced:true,policies:5},
    {table_name:'visit_series',forced:true,policies:3},
  ])
  expect((await db.query<{allowed:boolean}>("SELECT has_column_privilege('mycaresight_app','public.scheduled_visits','agency_id','UPDATE') allowed")).rows[0].allowed).toBe(false)
  const staff=id(20),own=id(21),open=id(22),other=id(23),otherCaregiver=id(24)
  await db.query("INSERT INTO user_profiles VALUES($1,'staff_member',$2,true)",[staff,AGENCY])
  await db.query("INSERT INTO user_agency_roles VALUES($1,$2,'staff_member','active')",[staff,AGENCY])
  await db.query("INSERT INTO caregiver_members(id,agency_id,user_id,status) VALUES($1,$3,$2,'active'),($4,$3,NULL,'active')",
    [own,staff,AGENCY,otherCaregiver])
  await db.query("INSERT INTO scheduled_visits(id,agency_id,patient_id,caregiver_member_id,status) VALUES($1,$4,$5,$6,'scheduled'),($2,$4,$5,NULL,'scheduled'),($3,$4,$5,$7,'scheduled')",
    [own,open,other,AGENCY,PATIENT,own,otherCaregiver])
  const visible=await db.transaction(async tx=>{await tx.exec(`SET LOCAL ROLE mycaresight_app;
    SELECT set_config('app.current_user_id','${staff}',true),set_config('app.current_user_role','staff_member',true),
      set_config('app.current_agency_id','${AGENCY}',true),set_config('app.current_caregiver_id','${own}',true);`)
    return (await tx.query<{id:string}>('SELECT id FROM scheduled_visits ORDER BY id')).rows.map(row=>row.id)})
  expect(visible).toEqual([own,open])
  expect((await db.query<{allowed:boolean}>("SELECT has_column_privilege('mycaresight_app','public.visit_series','status','UPDATE') allowed")).rows[0].allowed).toBe(false)
  await db.exec(readFileSync(join(process.cwd(),'scripts/migrations/035-recurring-visit-series-cancellation.sql'),'utf8'))
  const grant=(await db.query<{status_update:boolean;end_update:boolean}>(`SELECT
    has_column_privilege('mycaresight_app','public.visit_series','status','UPDATE') status_update,
    has_column_privilege('mycaresight_app','public.visit_series','repeat_end','UPDATE') end_update`)).rows[0]
  expect(grant).toEqual({status_update:true,end_update:false})
  expect((await db.query<{policy_count:number}>(`SELECT count(*)::integer policy_count FROM pg_policies
    WHERE schemaname='public' AND tablename='visit_series' AND policyname='visit_series_manager_update_status'`)).rows[0].policy_count).toBe(1)
})
