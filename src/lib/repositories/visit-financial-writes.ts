import 'server-only'

import { z } from 'zod'
import sql, { withActorContext } from '@/db'
import { getSession } from '@/lib/auth'
import { pickCaregiverPayRateForVisit, type CaregiverPayRateRow } from '@/lib/caregiver-pay-rates'
import { calcAmount, resolvePayrollBillingState, round2 } from '@/lib/payroll-calculations'
import { timeBillingDecisionSchema, timeBillingApprovalDetailsSchema, type TimeBillingDecisionInput } from '@/lib/schemas/time-billing'
import { assertAgencyCapability } from '@/lib/feature-access'

type Manager = { id:string; role:'company_owner'|'care_coordinator'; agencyId:string }
type Visit = { id:string; agency_id:string; patient_id:string; caregiver_member_id:string|null; visit_date:string; contract_date:string; service_timezone:string; pay_date:string; status:string; contract_id:string|null; service_type:string|null; mileage_miles:number|null }
type TimeEntry = { id:string; actual_hours:number|null; billable_hours:number|null }
type Approval = { id:string; pay_rate:number|null; bill_rate:number|null }
type Financial = {
  id:string; status:string; visit_approval_id:string|null; contract_id:string|null; billing_code_id:string|null
  pay_rate:number; pay_unit_type:string; pay_amount:number; bill_rate:number; bill_unit_type:string; bill_amount:number
  approved_actual_hours:number|null; approved_billable_hours:number|null; service_type:string|null
}
type Contract = { id:string; billing_code_id:string|null; bill_rate:number|null; bill_unit_type:string; contract_name:string|null; effective_date:string; end_date:string|null; bill_mileage:boolean|null; mileage_bill_rate_per_mile:number|null }

export type TimeBillingApprovalDetails = {
  kind: 'caregiver' | 'client'
  subjectId: string
  visitDate: string
  effectiveOn: string
  serviceType: string
  status: 'pending' | 'approved' | 'voided'
  rate: number | null
  unit: string | null
  amount: number | null
  effectiveStart: string | null
  effectiveEnd: string | null
  rateServiceType: string | null
  contractId: string | null
  contractName: string | null
  issue: string | null
}

export type TimeBillingDecisionResult = { ok?:true; error?:string }
class AccessError extends Error {}
const message=(error:unknown)=>error instanceof AccessError?error.message:'Unable to save the billing decision. No changes were saved.'

async function currentManager<T>(run:(actor:Manager)=>Promise<T>):Promise<T>{
  const session=await getSession()
  if(!session||!z.uuid().safeParse(session.user.id).success) throw new AccessError('You must be signed in.')
  return withActorContext(session.user.id,async()=>{
    const [row]=await sql<{id:string;role:string;agency_id:string|null}[]>`
      SELECT profile.id,profile.role,profile.agency_id FROM public.user_profiles profile
      JOIN public.user_agency_roles membership ON membership.user_id=profile.id
       AND membership.agency_id=profile.agency_id AND membership.role=profile.role AND membership.status='active'
      WHERE profile.id=${session.user.id}::uuid AND profile.is_active=true
       AND profile.role IN ('company_owner','care_coordinator') LIMIT 1`
    if(!row?.agency_id) throw new AccessError('An active agency management membership is required.')
    const actor={id:row.id,role:row.role as Manager['role'],agencyId:row.agency_id}
    await sql`SELECT set_config('app.current_user_role',${actor.role},true),set_config('app.current_agency_id',${actor.agencyId},true)`
    await assertAgencyCapability(actor.agencyId, 'care_operations')
    return run(actor)
  })
}

async function loadVisit(actor:Manager,id:string,lock:boolean):Promise<Visit>{
  const timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone
  const [visit]=await sql<Visit[]>`SELECT id,agency_id,patient_id,caregiver_member_id,visit_date::text,
    (((visit_date+coalesce(scheduled_start_time,'00:00'::time)) AT TIME ZONE 'UTC' AT TIME ZONE coalesce(visit_timezone,${timeZone}))::date)::text AS contract_date,
    coalesce(visit_timezone,${timeZone}) AS service_timezone,
    coalesce(((visit_date+coalesce(scheduled_start_time,'00:00'::time)) AT TIME ZONE 'UTC' AT TIME ZONE visit_timezone)::date,visit_date)::text AS pay_date,status,contract_id,service_type,mileage_miles
    FROM public.scheduled_visits WHERE id=${id}::uuid AND agency_id=${actor.agencyId}::uuid ${lock ? sql`FOR UPDATE` : sql``}`
  if(!visit) throw new AccessError('Visit not found.')
  if(visit.status!=='completed') throw new AccessError('Complete the visit before reviewing its time and billing.')
  return visit
}

async function lockedVisit(actor:Manager,id:string):Promise<Visit>{
  const visit=await loadVisit(actor,id,true)
  if(!visit.caregiver_member_id) throw new AccessError('Assign a caregiver before changing billing status.')
  return visit
}

async function lockedTimeEntry(visit:Visit):Promise<TimeEntry>{
  const [existing]=await sql<TimeEntry[]>`SELECT id,actual_hours,billable_hours FROM public.visit_time_entries
    WHERE scheduled_visit_id=${visit.id}::uuid FOR UPDATE`
  if(existing) return existing
  throw new AccessError('No time entry exists for this visit. Correct the visit before billing review.')
}

async function payRate(visit:Visit,serviceType:string){
  const rows=await sql<CaregiverPayRateRow[]>`SELECT caregiver_member_id,pay_rate,unit_type,service_type,
    effective_start::text,effective_end::text FROM public.caregiver_pay_rates
    WHERE agency_id=${visit.agency_id}::uuid AND caregiver_member_id=${visit.caregiver_member_id}::uuid
      AND effective_start<=${visit.pay_date}::date AND (effective_end IS NULL OR effective_end>${visit.pay_date}::date)`
  const selected=pickCaregiverPayRateForVisit(visit.caregiver_member_id!,serviceType,visit.pay_date,rows)
  return selected ? {...selected,rate:Number(selected.pay_rate ?? 0)} : null
}

async function billContract(visit:Visit,serviceType:string,previousContractId:string|null,lock=true):Promise<Contract|null>{
  const selectedId=visit.contract_id??previousContractId
  if(visit.contract_id&&previousContractId&&visit.contract_id!==previousContractId){
    throw new AccessError('The visit and financial contract links disagree. Review the visit before approval.')
  }
  const rows=await sql<Contract[]>`SELECT id,billing_code_id,bill_rate,bill_unit_type,contract_name,effective_date::text,end_date::text,bill_mileage,mileage_bill_rate_per_mile
    FROM public.patient_service_contracts
    WHERE agency_id=${visit.agency_id}::uuid AND patient_id=${visit.patient_id}::uuid
      AND service_type=${serviceType} AND contract_type<>'weekly_hours' AND status<>'inactive'
      AND (${selectedId}::uuid IS NULL OR id=${selectedId}::uuid)
      AND effective_date<=${visit.contract_date}::date AND (end_date IS NULL OR end_date>=${visit.contract_date}::date)
    ORDER BY id LIMIT 2 ${lock ? sql`FOR SHARE` : sql``}`
  if(!selectedId&&rows.length>1)throw new AccessError('Several billing contracts cover this legacy visit. Its contract association must be reviewed before approval.')
  return rows[0]??null
}

function validRate(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(Number(value)) && Number(value) >= 0
}

/** One authorized visit, using the same effective-date and matching rules as approval. */
export async function readTimeBillingApprovalDetails(input: unknown): Promise<{data:TimeBillingApprovalDetails|null;error:string|null}> {
  const parsed=timeBillingApprovalDetailsSchema.safeParse(input)
  if(!parsed.success) return {data:null,error:'Invalid approval details request.'}
  try {
    const data=await currentManager(async actor=>{
      const visit=await loadVisit(actor,parsed.data.scheduledVisitId,false)
      const kind=parsed.data.kind
      const subjectId=kind==='caregiver'?visit.caregiver_member_id:visit.patient_id
      if(!subjectId) throw new AccessError('This visit does not have an assigned caregiver.')
      const [saved]=await sql<(Pick<Financial,'id'|'status'|'service_type'|'contract_id'|'pay_rate'|'pay_unit_type'|'pay_amount'|'bill_rate'|'bill_unit_type'|'bill_amount'> & {
        approval_status: string | null
        legacy_pay_rate: number | null
        legacy_bill_rate: number | null
        has_financial: boolean
        has_time_entry: boolean
      })[]>`
        SELECT financial.id,financial.status,financial.service_type,financial.contract_id,
          financial.pay_rate,financial.pay_unit_type,financial.pay_amount,financial.bill_rate,financial.bill_unit_type,financial.bill_amount,
          financial.id IS NOT NULL AS has_financial,entry.id IS NOT NULL AS has_time_entry,
          approval.approval_status,approval.pay_rate AS legacy_pay_rate,approval.bill_rate AS legacy_bill_rate
        FROM public.scheduled_visits visit
        LEFT JOIN public.visit_time_entries entry ON entry.scheduled_visit_id=visit.id AND entry.agency_id=visit.agency_id
        LEFT JOIN public.visit_approvals approval ON approval.visit_time_entry_id=entry.id AND approval.agency_id=visit.agency_id AND approval.scheduled_visit_id=visit.id
        LEFT JOIN public.visit_financials financial ON financial.scheduled_visit_id=visit.id AND financial.agency_id=visit.agency_id
        WHERE visit.id=${visit.id}::uuid AND visit.agency_id=${actor.agencyId}::uuid`
      const status=resolvePayrollBillingState(saved?.status,saved?.approval_status)
      const serviceType=(status==='pending'?visit.service_type:saved?.service_type??visit.service_type)??'non_skilled'
      const details:TimeBillingApprovalDetails={kind,subjectId,visitDate:visit.visit_date,
        effectiveOn:kind==='caregiver'?visit.pay_date:visit.contract_date,serviceType,status,
        rate:null,unit:null,amount:null,effectiveStart:null,effectiveEnd:null,rateServiceType:null,
        contractId:null,contractName:null,issue:null}
      if(status!=='pending') {
        const hasSnapshot=saved?.status==='approved'||saved?.status==='voided'
        const rate=kind==='caregiver'?(hasSnapshot?saved.pay_rate:saved?.legacy_pay_rate):(hasSnapshot?saved.bill_rate:saved?.legacy_bill_rate)
        details.rate=validRate(rate)?Number(rate):null
        if(hasSnapshot) {
          details.unit=kind==='caregiver'?saved.pay_unit_type:saved.bill_unit_type
          const amount=kind==='caregiver'?saved.pay_amount:saved.bill_amount
          details.amount=amount!=null&&Number.isFinite(Number(amount))?Number(amount):null
          if(kind==='client') details.contractId=saved.contract_id
        }
      } else if(kind==='caregiver') {
        const pay=await payRate(visit,serviceType)
        if(pay&&validRate(pay.rate)) {
          details.rate=pay.rate
          details.unit=pay.unit_type??'hour'
          details.effectiveStart=pay.effective_start
          details.effectiveEnd=pay.effective_end
          details.rateServiceType=pay.service_type
        } else details.issue='No valid caregiver pay rate matches the visit date and service type. Set an applicable pay rate before approval.'
      } else {
        try {
          const contract=await billContract(visit,serviceType,saved?.contract_id??null,false)
          if(contract) {
            details.contractId=contract.id
            details.contractName=contract.contract_name
            details.effectiveStart=contract.effective_date
            details.effectiveEnd=contract.end_date
            details.unit=contract.bill_unit_type
            if(validRate(contract.bill_rate)) details.rate=Number(contract.bill_rate)
          }
          if(details.rate===null) details.issue='No valid client billing contract matches the visit date, service type and contract association. Review the service contract before approval.'
        } catch(error) {
          if(!(error instanceof AccessError)) throw error
          details.issue=error.message
        }
      }
      if(status==='pending') {
        if(!visit.caregiver_member_id) details.issue='Assign a caregiver before approval.'
        else if(!saved?.has_time_entry) details.issue='No time entry exists for this visit. Correct the visit before billing review.'
        else if(!saved.has_financial) details.issue='No pending financial record exists for this visit.'
      }
      await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
        VALUES(${actor.agencyId}::uuid,'visit_financials',${saved?.id??null}::uuid,'READ',${actor.id}::uuid,
          ${JSON.stringify({operation:'read_time_billing_approval_details',kind,scheduled_visit_id:visit.id,resource_id:subjectId})}::jsonb)`
      return details
    })
    return {data,error:null}
  } catch(error) {
    return {data:null,error:error instanceof AccessError?error.message:'Unable to load approval details. Please try again.'}
  }
}

async function audit(actor:Manager,visit:Visit,entryId:string,approvalId:string,financialId:string,
  decision:string,hoursChanged:boolean,notePresent:boolean){
  const details=JSON.stringify({operation:'time_billing_decision',decision,scheduled_visit_id:visit.id,
    visit_time_entry_id:entryId,hours_changed:hoursChanged,note_present:notePresent})
  await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details) VALUES
    (${actor.agencyId}::uuid,'visit_time_entries',${entryId}::uuid,'UPDATE',${actor.id}::uuid,${details}::jsonb),
    (${actor.agencyId}::uuid,'visit_approvals',${approvalId}::uuid,'UPDATE',${actor.id}::uuid,${details}::jsonb),
    (${actor.agencyId}::uuid,'visit_financials',${financialId}::uuid,'UPDATE',${actor.id}::uuid,${details}::jsonb)`
}

export async function decideTimeBillingVisit(input:TimeBillingDecisionInput):Promise<TimeBillingDecisionResult>{
  const parsed=timeBillingDecisionSchema.safeParse(input)
  if(!parsed.success) return {error:parsed.error.issues[0]?.message??'Invalid billing decision.'}
  const data=parsed.data
  try{
    await currentManager(async actor=>{
      const visit=await lockedVisit(actor,data.scheduledVisitId)
      if(data.serviceType!==(visit.service_type??'non_skilled'))throw new AccessError('The billing service type must match the recorded visit. Review the visit before approval.')
      const entry=await lockedTimeEntry(visit)
      const [approval]=await sql<Approval[]>`SELECT id,pay_rate,bill_rate FROM public.visit_approvals
        WHERE visit_time_entry_id=${entry.id}::uuid FOR UPDATE`
      const [financial]=await sql<Financial[]>`SELECT id,status,visit_approval_id,contract_id,billing_code_id,pay_rate,
        pay_unit_type,pay_amount,bill_rate,bill_unit_type,bill_amount,approved_actual_hours,
        approved_billable_hours,service_type FROM public.visit_financials
        WHERE scheduled_visit_id=${visit.id}::uuid FOR UPDATE`
      if(!financial) throw new AccessError('No pending financial record exists for this visit.')
      if(data.decision==='approved'&&financial.status!=='pending'){
        throw new AccessError('Only a pending financial record can be approved.')
      }
      if(data.decision==='voided'&&financial.status==='voided'){
        throw new AccessError('This financial record is already voided.')
      }
      const previousActual=financial?.approved_actual_hours??entry.actual_hours
      const previousBillable=financial?.approved_billable_hours??entry.billable_hours
      const hoursChanged=(previousActual!==null&&round2(Number(previousActual))!==data.actualHours)
        ||(previousBillable!==null&&round2(Number(previousBillable))!==data.billableHours)
      if(data.decision==='approved'&&hoursChanged&&!data.note) throw new AccessError('Add a note when changing hours.')
      let approvalId:string
      let financialId:string

      if(data.decision==='approved'){
        const [pay,contract]=await Promise.all([payRate(visit,data.serviceType),billContract(visit,data.serviceType,financial.contract_id)])
        if(!pay||!validRate(pay.rate)){
          throw new AccessError('Set a valid caregiver pay rate before approval.')
        }
        if(!contract||!validRate(contract.bill_rate)){
          throw new AccessError('Set a valid client billing contract before approval.')
        }
        const frozenPay=Number(pay.rate)
        const frozenBill=Number(contract.bill_rate)
        const payUnit=pay.unit_type??'hour'
        const billUnit=contract.bill_unit_type
        const payAmount=round2(calcAmount(data.actualHours,Number(frozenPay),payUnit))
        const billAmount=round2(calcAmount(data.billableHours,Number(frozenBill),billUnit))
        const [config]=await sql<{mileage_reimbursement_enabled:boolean;mileage_reimbursement_start_date:string|null;mileage_rate_per_mile:number|null}[]>`
          SELECT mileage_reimbursement_enabled,mileage_reimbursement_start_date::text,mileage_rate_per_mile
          FROM public.agency_configurations WHERE agency_id=${visit.agency_id}::uuid`
        const miles=Number((data.mileageMiles===undefined?visit.mileage_miles:data.mileageMiles)??0)
        if(!Number.isFinite(miles)||miles<0||miles>100000)throw new AccessError('Enter valid mileage before approval.')
        const reimbursesMileage=config?.mileage_reimbursement_enabled&&(!config.mileage_reimbursement_start_date||visit.contract_date>=config.mileage_reimbursement_start_date)
        if (miles>0 && ((reimbursesMileage&&config?.mileage_rate_per_mile==null)||(contract.bill_mileage&&contract.mileage_bill_rate_per_mile==null&&config?.mileage_rate_per_mile==null))) {
          throw new AccessError('Set the applicable agency or client contract mileage rate before approval.')
        }
        const agencyMileageRate=Number(config?.mileage_rate_per_mile??0)
        const mileagePayRate=reimbursesMileage?agencyMileageRate:0
        const mileageBillRate=contract.bill_mileage?Number(contract.mileage_bill_rate_per_mile??agencyMileageRate):0
        if(!validRate(mileagePayRate)||!validRate(mileageBillRate))throw new AccessError('Review the agency and contract mileage rates before approval.')
        const mileage={miles,payRate:mileagePayRate,billRate:mileageBillRate,payAmount:round2(miles*mileagePayRate),billAmount:round2(miles*mileageBillRate)}
        if(data.mileageMiles!==undefined&&data.mileageMiles!==visit.mileage_miles){
          await sql`UPDATE public.scheduled_visits SET mileage_miles=${data.mileageMiles},updated_at=now() WHERE id=${visit.id}::uuid AND agency_id=${visit.agency_id}::uuid`
          await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details) VALUES(${visit.agency_id}::uuid,'scheduled_visits',${visit.id}::uuid,'UPDATE',${actor.id}::uuid,${JSON.stringify({operation:'approve_visit_mileage'})}::jsonb)`
        }
        const [history]=await sql<{id:string}[]>`INSERT INTO public.visit_adjustment_history
          (agency_id,visit_time_entry_id,changed_by_user_id,reason,previous_actual_hours,current_actual_hours,
           previous_billable_hours,current_billable_hours,note,
           previous_pay_rate,current_pay_rate,previous_bill_rate,current_bill_rate,
           previous_pay_amount,current_pay_amount,previous_bill_amount,current_bill_amount,
           previous_financial_status,current_financial_status)
          VALUES(${visit.agency_id}::uuid,${entry.id}::uuid,${actor.id}::uuid,
            ${financial?'coordinator_time_billing_update':'coordinator_time_billing_initial'},${previousActual},${data.actualHours},
            ${previousBillable},${data.billableHours},${data.note||null},
            ${financial?.pay_rate ?? null},${frozenPay},${financial?.bill_rate ?? null},${frozenBill},
            ${financial?.pay_amount ?? null},${payAmount},${financial?.bill_amount ?? null},${billAmount},
            ${financial?.status ?? null},'approved') RETURNING id`
        const [savedApproval]=await sql<{id:string}[]>`INSERT INTO public.visit_approvals
          (agency_id,scheduled_visit_id,visit_time_entry_id,patient_id,caregiver_member_id,approved_by_user_id,
           approval_status,approved_actual_hours,approved_billable_hours,approval_comment,pay_rate,bill_rate,approved_at)
          VALUES(${visit.agency_id}::uuid,${visit.id}::uuid,${entry.id}::uuid,${visit.patient_id}::uuid,
            ${visit.caregiver_member_id}::uuid,${actor.id}::uuid,'approved',${data.actualHours},${data.billableHours},
            ${data.note||null},${frozenPay},${frozenBill},now())
          ON CONFLICT(visit_time_entry_id) DO UPDATE SET approved_by_user_id=EXCLUDED.approved_by_user_id,
            approval_status='approved',approved_actual_hours=EXCLUDED.approved_actual_hours,
            approved_billable_hours=EXCLUDED.approved_billable_hours,approval_comment=EXCLUDED.approval_comment,
            pay_rate=EXCLUDED.pay_rate,bill_rate=EXCLUDED.bill_rate,
            approved_at=now(),updated_at=now()
          RETURNING id`
        if(!history||!savedApproval) throw new Error('Approval records were not created')
        approvalId=savedApproval.id
        const [savedFinancial]=await sql<{id:string}[]>`INSERT INTO public.visit_financials
          (agency_id,scheduled_visit_id,visit_time_entry_id,visit_approval_id,patient_id,caregiver_member_id,
           contract_id,billing_code_id,pay_rate,pay_unit_type,pay_amount,bill_rate,bill_unit_type,bill_amount,
           approved_actual_hours,approved_billable_hours,calculation_basis,service_type,status,coordinator_note)
          VALUES(${visit.agency_id}::uuid,${visit.id}::uuid,${entry.id}::uuid,${savedApproval.id}::uuid,
            ${visit.patient_id}::uuid,${visit.caregiver_member_id}::uuid,${contract?.id??null}::uuid,
            ${contract?.billing_code_id??null}::uuid,${frozenPay},${payUnit},${payAmount},${frozenBill},${billUnit},
            ${billAmount},${data.actualHours},${data.billableHours},
            ${JSON.stringify({source:'coordinator_approval',adjustment_history_id:history.id,mileage,service_date:visit.contract_date,service_timezone:visit.service_timezone})}::jsonb,
            ${data.serviceType},'approved',${data.note||null})
          ON CONFLICT(scheduled_visit_id) DO UPDATE SET visit_approval_id=EXCLUDED.visit_approval_id,
            contract_id=EXCLUDED.contract_id,billing_code_id=EXCLUDED.billing_code_id,pay_rate=EXCLUDED.pay_rate,
            pay_unit_type=EXCLUDED.pay_unit_type,pay_amount=EXCLUDED.pay_amount,bill_rate=EXCLUDED.bill_rate,
            bill_unit_type=EXCLUDED.bill_unit_type,bill_amount=EXCLUDED.bill_amount,
            approved_actual_hours=EXCLUDED.approved_actual_hours,approved_billable_hours=EXCLUDED.approved_billable_hours,
            calculation_basis=EXCLUDED.calculation_basis,service_type=EXCLUDED.service_type,status='approved',
            coordinator_note=EXCLUDED.coordinator_note,updated_at=now() RETURNING id`
        if(!savedFinancial) throw new Error('Financial record was not created')
        financialId=savedFinancial.id
        await sql`UPDATE public.visit_time_entries SET actual_hours=${data.actualHours},billable_hours=${data.billableHours},
          entry_status='approved',adjustment_comment=${data.note||null},updated_at=now() WHERE id=${entry.id}::uuid`
      }else{
        const previousPay=Number(financial?.pay_rate??approval?.pay_rate??0)
        const previousBill=Number(financial?.bill_rate??approval?.bill_rate??0)
        const [history]=await sql<{id:string}[]>`INSERT INTO public.visit_adjustment_history
          (agency_id,visit_time_entry_id,changed_by_user_id,reason,previous_actual_hours,current_actual_hours,
           previous_billable_hours,current_billable_hours,note,
           previous_pay_rate,current_pay_rate,previous_bill_rate,current_bill_rate,
           previous_pay_amount,current_pay_amount,previous_bill_amount,current_bill_amount,
           previous_financial_status,current_financial_status)
          VALUES(${visit.agency_id}::uuid,${entry.id}::uuid,${actor.id}::uuid,'coordinator_void_billing',
            ${previousActual},NULL,${previousBillable},NULL,${data.note||null},
            ${previousPay},${previousPay},${previousBill},${previousBill},
            ${financial?.pay_amount ?? null},${financial?.pay_amount ?? null},
            ${financial?.bill_amount ?? null},${financial?.bill_amount ?? null},
            ${financial?.status ?? null},'voided') RETURNING id`
        const [savedApproval]=await sql<{id:string}[]>`INSERT INTO public.visit_approvals
          (agency_id,scheduled_visit_id,visit_time_entry_id,patient_id,caregiver_member_id,approved_by_user_id,
           approval_status,approved_actual_hours,approved_billable_hours,approval_comment,pay_rate,bill_rate,approved_at)
          VALUES(${visit.agency_id}::uuid,${visit.id}::uuid,${entry.id}::uuid,${visit.patient_id}::uuid,
            ${visit.caregiver_member_id}::uuid,${actor.id}::uuid,'rejected',${previousActual},${previousBillable},
            ${data.note?`Voided: ${data.note}`:'Voided for billing.'},${previousPay},${previousBill},now())
          ON CONFLICT(visit_time_entry_id) DO UPDATE SET approved_by_user_id=EXCLUDED.approved_by_user_id,
            approval_status='rejected',approval_comment=EXCLUDED.approval_comment,approved_at=now(),updated_at=now()
          RETURNING id`
        if(!history||!savedApproval) throw new Error('Void records were not created')
        approvalId=savedApproval.id
        const [savedFinancial]=await sql<{id:string}[]>`INSERT INTO public.visit_financials
          (agency_id,scheduled_visit_id,visit_time_entry_id,visit_approval_id,patient_id,caregiver_member_id,
           contract_id,billing_code_id,pay_rate,pay_unit_type,pay_amount,bill_rate,bill_unit_type,bill_amount,
           approved_actual_hours,approved_billable_hours,calculation_basis,service_type,status,coordinator_note)
          VALUES(${visit.agency_id}::uuid,${visit.id}::uuid,${entry.id}::uuid,${savedApproval.id}::uuid,
            ${visit.patient_id}::uuid,${visit.caregiver_member_id}::uuid,${financial?.contract_id??null}::uuid,
            ${financial?.billing_code_id??null}::uuid,${previousPay},${financial?.pay_unit_type??'hour'},
            ${financial?.pay_amount??0},${previousBill},${financial?.bill_unit_type??'hour'},${financial?.bill_amount??0},
            ${previousActual},${previousBillable},${JSON.stringify({source:'coordinator_void',adjustment_history_id:history.id})}::jsonb,
            ${financial?.service_type??data.serviceType},'voided',${data.note||null})
          ON CONFLICT(scheduled_visit_id) DO UPDATE SET visit_approval_id=EXCLUDED.visit_approval_id,status='voided',
            coordinator_note=EXCLUDED.coordinator_note,calculation_basis=coalesce(visit_financials.calculation_basis,'{}'::jsonb)||EXCLUDED.calculation_basis,updated_at=now()
          RETURNING id`
        if(!savedFinancial) throw new Error('Financial record was not created')
        financialId=savedFinancial.id
        await sql`UPDATE public.visit_time_entries SET entry_status='pending_review',updated_at=now() WHERE id=${entry.id}::uuid`
      }
      await audit(actor,visit,entry.id,approvalId,financialId,data.decision,hoursChanged,Boolean(data.note))
    })
    return {ok:true}
  }catch(error){return {error:message(error)}}
}
