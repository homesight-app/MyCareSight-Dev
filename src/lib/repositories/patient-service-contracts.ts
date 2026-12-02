import 'server-only'
import sql from '@/db'
import { normalizeDatabaseRow } from '@/lib/database-date-contract'
import { withClientContractManager } from './client-contract-access'
import { assertAgencyCapability } from '@/lib/feature-access'
import { withCareOperationsManager } from '@/lib/repositories/visit-financial-reads'
import { contractIdSchema,serviceContractCreateSchema,serviceContractDetailsSchema,weeklyHoursCreateSchema } from '@/lib/schemas/patient-service-contracts'
export type PatientServiceContractRow = {
  id:string;patient_id:string;contract_name:string|null;contract_type:string;
  service_type:'non_skilled'|'skilled';billing_code_id:string|null;bill_rate:number|null;
  bill_unit_type:'hour'|'visit'|'15_min_unit';weekly_hours_limit:number|null;
  effective_date:string;end_date:string|null;status:string;note:string|null;
  created_at:string;updated_at?:string;bill_mileage?:boolean;mileage_bill_rate_per_mile?:number|null
}
export type PatientContractedHoursRow = {id:string;patient_id:string;total_hours:number;effective_date:string;
  end_date:string|null;note:string|null;created_at:string;updated_at:string}

type Result<T>={data:T|null;error:null|{message:string}}
type Actor={id:string;agencyId:string}
class ContractError extends Error{}
const fail=<T>(error:unknown):Result<T>=>({data:null,error:{message:error instanceof ContractError?error.message:'Unable to save the service contract.'}})
const mapWeekly=(r:PatientServiceContractRow):PatientContractedHoursRow=>({id:r.id,patient_id:r.patient_id,
  total_hours:Number(r.weekly_hours_limit??0),effective_date:r.effective_date,end_date:r.end_date,note:r.note,
  created_at:r.created_at,updated_at:r.updated_at??r.created_at})

async function patient(actor:Actor,id:string,lock=true){
  const [row]=await sql<{id:string}[]>`SELECT id FROM public.patients WHERE id=${id}::uuid AND agency_id=${actor.agencyId}::uuid ${lock?sql`FOR UPDATE`:sql``}`
  if(!row)throw new ContractError('Patient not found in your agency.')
}
async function lockContractPatient(actor:Actor,id:string){
  const [target]=await sql<{patient_id:string}[]>`SELECT patient_id FROM public.patient_service_contracts
    WHERE id=${id}::uuid AND agency_id=${actor.agencyId}::uuid LIMIT 1`
  if(!target)throw new ContractError('Contract not found in your agency.')
  await patient(actor,target.patient_id)
}
async function audit(actor:Actor,id:string|null,action:string,operation:string){
  await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
    VALUES(${actor.agencyId}::uuid,'patient_service_contracts',${id}::uuid,${action},${actor.id}::uuid,
      ${JSON.stringify({operation})}::jsonb)`
}
async function rows(actor:Actor,patientId:string,weekly:boolean){
  const data=await sql<PatientServiceContractRow[]>`SELECT id,patient_id,contract_name,contract_type,service_type,billing_code_id,
    bill_rate,bill_unit_type,weekly_hours_limit,effective_date::text,end_date::text,status,note,created_at::text,
    updated_at::text,bill_mileage,mileage_bill_rate_per_mile FROM public.patient_service_contracts
    WHERE agency_id=${actor.agencyId}::uuid AND patient_id=${patientId}::uuid
      AND (${weekly} = (contract_type = 'weekly_hours')) ORDER BY effective_date DESC,created_at DESC,id DESC LIMIT 501`
  if(data.length>500)throw new ContractError('Too many contracts for the scheduling editor. Use the paginated Service Contracts list to review them.')
  return data
}

export async function readServiceContracts(patientId:string):Promise<Result<PatientServiceContractRow[]>>{
  if(!contractIdSchema.safeParse(patientId).success)return {data:null,error:{message:'Invalid patient.'}}
  try{return await withClientContractManager(async actor=>{await patient(actor,patientId,false);const data=await rows(actor,patientId,false)
    await audit(actor,patientId,'READ','read_service_contracts');return {data,error:null}})}catch(e){return fail(e)}
}
export async function readWeeklyHours(patientId:string):Promise<Result<PatientContractedHoursRow[]>>{
  if(!contractIdSchema.safeParse(patientId).success)return {data:null,error:{message:'Invalid patient.'}}
  try{return await withCareOperationsManager(async actor=>{await patient(actor,patientId);const data=(await rows(actor,patientId,true)).map(mapWeekly)
    await audit(actor,patientId,'READ','read_weekly_hours');return {data,error:null}})}catch(e){return fail(e)}
}

export async function createServiceContract(input:unknown):Promise<Result<PatientServiceContractRow>>{
  const parsed=serviceContractCreateSchema.safeParse(input);if(!parsed.success)return {data:null,error:{message:parsed.error.issues[0]?.message??'Invalid contract.'}}
  try{return await withClientContractManager(async actor=>{const d=parsed.data;
    if(d.contract_type==='weekly_hours')await assertAgencyCapability(actor.agencyId,'care_operations')
    if(d.billing_code_id)throw new ContractError('Billing code assignment is not enabled yet.')
    await patient(actor,d.patient_id)
    // Only the separate overall weekly-hours timeline replaces an earlier cap.
    // Billing contracts are independent and may overlap, including the same service/type.
    let end=d.end_date??null
    if(d.contract_type==='weekly_hours'){
    const [next]=await sql<{effective_date:string}[]>`SELECT effective_date::text FROM public.patient_service_contracts
      WHERE agency_id=${actor.agencyId}::uuid AND patient_id=${d.patient_id}::uuid AND contract_type=${d.contract_type}
      AND service_type=${d.service_type} AND effective_date>${d.effective_date}::date ORDER BY effective_date LIMIT 1`
    end=d.end_date&&next?.effective_date?(d.end_date<next.effective_date?d.end_date:next.effective_date):(d.end_date??next?.effective_date??null)
    await sql`UPDATE public.patient_service_contracts SET end_date=${d.effective_date}::date,updated_at=now()
      WHERE id=(SELECT id FROM public.patient_service_contracts WHERE agency_id=${actor.agencyId}::uuid
       AND patient_id=${d.patient_id}::uuid AND contract_type=${d.contract_type} AND service_type=${d.service_type}
       AND effective_date<${d.effective_date}::date AND (end_date IS NULL OR end_date>${d.effective_date}::date)
       ORDER BY effective_date DESC LIMIT 1)`
    }
    const status=d.contract_type==='weekly_hours'?'active':d.effective_date>new Date().toISOString().slice(0,10)?'scheduled':'active'
    const [created]=await sql<PatientServiceContractRow[]>`INSERT INTO public.patient_service_contracts
      (agency_id,patient_id,contract_name,contract_type,service_type,billing_code_id,bill_rate,bill_unit_type,
       weekly_hours_limit,effective_date,end_date,status,note,bill_mileage,mileage_bill_rate_per_mile)
      VALUES(${actor.agencyId}::uuid,${d.patient_id}::uuid,${d.contract_name??null},${d.contract_type},${d.service_type},
       ${d.billing_code_id??null}::uuid,${d.bill_rate??null},${d.bill_unit_type},${d.weekly_hours_limit??null},
       ${d.effective_date}::date,${end}::date,${status},${d.note??null},${d.bill_mileage??false},${d.mileage_bill_rate_per_mile??null}) RETURNING *`
    if(!created)throw new Error('insert failed')
    await audit(actor,created.id,'INSERT','create_service_contract')
    return {data:normalizeDatabaseRow(created,{dates:['effective_date','end_date'],timestamps:['created_at','updated_at']}),error:null}
  })}catch(e){return fail(e)}
}

export async function createWeeklyHours(input:unknown):Promise<Result<PatientContractedHoursRow>>{
  const p=weeklyHoursCreateSchema.safeParse(input);if(!p.success)return {data:null,error:{message:p.error.issues[0]?.message??'Invalid weekly hours.'}}
  const {total_hours,...data}=p.data
  const result=await createServiceContract({...data,contract_name:null,contract_type:'weekly_hours',service_type:'non_skilled',
    billing_code_id:null,bill_rate:null,bill_unit_type:'hour',weekly_hours_limit:total_hours,bill_mileage:false,mileage_bill_rate_per_mile:null})
  return result.data?{data:mapWeekly(result.data),error:null}:{data:null,error:result.error}
}

export async function updateContractDetails(id:string,input:unknown,expectedPatientId?:string):Promise<Result<PatientServiceContractRow>>{
  const pid=contractIdSchema.safeParse(id),p=serviceContractDetailsSchema.safeParse(input)
  if(!pid.success||!p.success)return {data:null,error:{message:p.success?'Invalid contract.':p.error.issues[0]?.message??'Invalid contract.'}}
  try{return await withClientContractManager(async actor=>{
    const [target]=await sql<{patient_id:string}[]>`SELECT patient_id FROM public.patient_service_contracts
      WHERE id=${id}::uuid AND agency_id=${actor.agencyId}::uuid LIMIT 1`
    if(!target || (expectedPatientId!==undefined && expectedPatientId!==target.patient_id))throw new ContractError('Contract not found in your agency.')
    // Same lock order as creation/list mutations: patient, then its contract timeline.
    await patient(actor,target.patient_id)
    const [old]=await sql<PatientServiceContractRow[]>`SELECT id,patient_id,contract_name,contract_type,service_type,billing_code_id,bill_rate,bill_unit_type,
      weekly_hours_limit,effective_date::text,end_date::text,status,note,created_at::text,updated_at::text,
      bill_mileage,mileage_bill_rate_per_mile FROM public.patient_service_contracts
      WHERE agency_id=${actor.agencyId}::uuid AND patient_id=${target.patient_id}::uuid AND id=${id}::uuid FOR UPDATE`
    if(!old)throw new ContractError('Contract not found in your agency.')
    if(old.contract_type==='weekly_hours')await assertAgencyCapability(actor.agencyId,'care_operations')
    const d={...old,...Object.fromEntries(Object.entries(p.data).filter(([,value])=>value!==undefined))} as PatientServiceContractRow
    if((old.contract_type==='weekly_hours')!==(d.contract_type==='weekly_hours'))throw new ContractError('Legacy weekly-hours records cannot change contract type.')
    const effective=p.data.effective_date??String(old.effective_date).slice(0,10)
    const end=p.data.end_date===undefined?(old.end_date?String(old.end_date).slice(0,10):null):p.data.end_date
    if(end&&end<effective)throw new ContractError('End date cannot precede effective date.')
    const status=d.status==='inactive'?'inactive':effective>new Date().toISOString().slice(0,10)?'scheduled':'active'
    const [saved]=await sql<PatientServiceContractRow[]>`UPDATE public.patient_service_contracts SET
      contract_name=${d.contract_name??null},contract_type=${d.contract_type},service_type=${d.service_type},
      bill_unit_type=${d.bill_unit_type},weekly_hours_limit=${d.weekly_hours_limit??null},effective_date=${effective}::date,
      bill_rate=${d.bill_rate??null},end_date=${end}::date,note=${d.note??null},
      status=${status},bill_mileage=${d.bill_mileage??false},mileage_bill_rate_per_mile=${d.mileage_bill_rate_per_mile??null},updated_at=now()
      WHERE id=${id}::uuid AND agency_id=${actor.agencyId}::uuid RETURNING *`
    if(!saved)throw new ContractError('Contract not found in your agency.')
    // Other contracts' date boundaries and frozen visit financials are never rewritten.
    await audit(actor,id,'UPDATE','update_service_contract')
    return {data:normalizeDatabaseRow(saved,{dates:['effective_date','end_date'],timestamps:['created_at','updated_at']}),error:null}
  })}catch(e){return fail(e)}
}

export async function setContractStatus(id:string,status:'active'|'inactive'):Promise<Result<null>>{
  if(!contractIdSchema.safeParse(id).success||!['active','inactive'].includes(status))return {data:null,error:{message:'Invalid contract status.'}}
  try{return await withClientContractManager(async actor=>{await lockContractPatient(actor,id);const [c]=await sql<{patient_id:string;service_type:string;contract_type:string;effective_date:string}[]>`
    SELECT patient_id,service_type,contract_type,effective_date::text FROM public.patient_service_contracts WHERE id=${id}::uuid AND agency_id=${actor.agencyId}::uuid FOR UPDATE`
    if(!c)throw new ContractError('Contract not found in your agency.');
    if(c.contract_type==='weekly_hours')await assertAgencyCapability(actor.agencyId,'care_operations')
    const next=status==='active'&&c.contract_type!=='weekly_hours'&&c.effective_date>new Date().toISOString().slice(0,10)?'scheduled':status
    await sql`UPDATE public.patient_service_contracts SET status=${next},updated_at=now() WHERE id=${id}::uuid AND agency_id=${actor.agencyId}::uuid`
    await audit(actor,id,'UPDATE','set_service_contract_status');return {data:null,error:null}})}catch(e){return fail(e)}
}

export async function deleteContract(id:string,weeklyOnly=false):Promise<Result<null>>{
  if(!contractIdSchema.safeParse(id).success)return {data:null,error:{message:'Invalid contract.'}}
  try{return await withClientContractManager(async actor=>{await lockContractPatient(actor,id);const [row]=await sql<{contract_type:string;patient_id:string}[]>`SELECT contract_type,patient_id FROM public.patient_service_contracts
    WHERE id=${id}::uuid AND agency_id=${actor.agencyId}::uuid FOR UPDATE`;if(!row||(weeklyOnly&&row.contract_type!=='weekly_hours'))throw new ContractError('Contract not found in your agency.')
    if(row.contract_type==='weekly_hours')await assertAgencyCapability(actor.agencyId,'care_operations')
    if(row.contract_type!=='weekly_hours'){
      const [linked]=await sql<{used:boolean}[]>`SELECT
        EXISTS(SELECT 1 FROM public.scheduled_visits WHERE agency_id=${actor.agencyId}::uuid AND contract_id=${id}::uuid)
        OR EXISTS(SELECT 1 FROM public.visit_series WHERE agency_id=${actor.agencyId}::uuid AND contract_id=${id}::uuid)
        OR EXISTS(SELECT 1 FROM public.visit_financials WHERE agency_id=${actor.agencyId}::uuid AND contract_id=${id}::uuid) AS used`
      if(linked?.used)throw new ContractError('This contract is linked to visits or billing. Keep it for history; set its status or end date instead.')
    }
    await sql`DELETE FROM public.patient_service_contracts WHERE id=${id}::uuid AND agency_id=${actor.agencyId}::uuid`;
    await audit(actor,id,'DELETE','delete_service_contract');return {data:null,error:null}})}catch(e){return fail(e)}
}

export async function readActiveWeeklyHours(patientId:string,date:string):Promise<PatientContractedHoursRow|null>{
  if(!contractIdSchema.safeParse(patientId).success||!/^\d{4}-\d{2}-\d{2}$/.test(date))return null
  try{return await withCareOperationsManager(async actor=>{await patient(actor,patientId)
    const [row]=await sql<PatientServiceContractRow[]>`SELECT id,patient_id,contract_name,contract_type,service_type,billing_code_id,
      bill_rate,bill_unit_type,weekly_hours_limit,effective_date::text,end_date::text,status,note,created_at::text,
      updated_at::text,bill_mileage,mileage_bill_rate_per_mile FROM public.patient_service_contracts
      WHERE agency_id=${actor.agencyId}::uuid AND patient_id=${patientId}::uuid AND contract_type='weekly_hours'
      AND effective_date<=${date}::date AND (end_date IS NULL OR end_date>=${date}::date)
      ORDER BY effective_date DESC LIMIT 1`
    await audit(actor,row?.id??patientId,'READ','read_active_weekly_hours');return row?mapWeekly(row):null})}catch{return null}
}
