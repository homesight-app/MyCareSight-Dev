import 'server-only'

import sql from '@/db'
import { withCareOperationsManager } from '@/lib/repositories/visit-financial-reads'
import * as schedules from '@/lib/supabase/query/schedules'
import { resolveVisitTimezoneFromZip } from '@/lib/visit-location-timezone'
import { isCompletePatientAddress, type PatientAddressData } from '@/lib/schemas/patient-address'
import { addCalendarDays, todayPacificDate } from '@/lib/pct-week-horizon'
import { writeRecurringVisitTemplate } from '@/lib/repositories/recurring-visit-templates'
import { refreshMovedManagedCarePlanTasks, refreshScheduledCarePlanTasks, type ManagedVisitSchedule, type TaskAssignmentMode } from '@/lib/repositories/recurring-care-plan-tasks'
import {
  enforceWeeklyScheduleLimits, lockScheduleClientByVisit, readWeeklyScheduleChanges, WeeklyScheduleReviewRequired,
} from '@/lib/repositories/weekly-scheduling-limits'
import type { WeeklyScheduleLimitReview, WeeklyScheduleOverride } from '@/lib/schemas/weekly-scheduling-limits'
import {
  recurringScheduleCreateSchema,
  recurringScheduleUpdateSchema,
  recurringScheduleDeleteSchema,
  scheduleCreateSchema,
  scheduleDateRangeSchema,
  scheduleIdSchema,
  scheduleReplacementSchema,
  type ScheduleReplacementInput,
  scheduleUpdateSchema,
} from '@/lib/schemas/scheduling'

class SchedulingError extends Error {}
type WithWeeklyReview<T> = T & { limitReview?: WeeklyScheduleLimitReview }
const asError = (error:unknown) => new Error(error instanceof SchedulingError
  ? error.message : 'Unable to complete the scheduling request.')

const scheduleFailure = (error: unknown) => error instanceof WeeklyScheduleReviewRequired
  ? { error: { message: error.message }, limitReview: error.limitReview }
  : { error: asError(error) }

function affectsWeeklyHours(patch: Parameters<typeof schedules.updateSchedule>[1]) {
  if (['cancelled', 'missed'].includes(patch.status ?? '')) return false
  return [patch.date, patch.start_time, patch.end_time, patch.end_date, patch.contract_id, patch.status]
    .some(value => value !== undefined)
}

async function audit(actor:{id:string;agencyId:string},recordId:string|null,action:string,operation:string,count?:number){
  await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
    VALUES(${actor.agencyId}::uuid,'scheduled_visits',${recordId}::uuid,${action},${actor.id}::uuid,
      ${JSON.stringify({operation,...(count===undefined?{}:{count})})}::jsonb)`
}
async function requirePatient(actor:{agencyId:string},patientId:string){
  const [row]=await sql`SELECT id FROM public.patients WHERE id=${patientId}::uuid AND agency_id=${actor.agencyId}::uuid FOR UPDATE`
  if(!row)throw new SchedulingError('Patient not found in your agency.')
}
async function requireVisit(actor:{agencyId:string},visitId:string){
  const [row]=await sql<(ManagedVisitSchedule & {patient_id:string;visit_series_id:string|null;caregiver_member_id:string|null;status:string;patient_address_id:string|null;visit_timezone:string|null;contract_id:string|null;mileage_miles:number|null})[]>`SELECT id,patient_id,visit_series_id,caregiver_member_id,status,visit_date,patient_address_id,visit_timezone,contract_id,mileage_miles,
      scheduled_start_time,scheduled_end_time,scheduled_end_date,service_type,care_plan_managed_tasks
    FROM public.scheduled_visits WHERE id=${visitId}::uuid AND agency_id=${actor.agencyId}::uuid FOR UPDATE`
  if(!row)throw new SchedulingError('Visit not found in your agency.')
  return row
}
/** Resolve and persist the location under the existing client lock. */
async function resolveNewVisitLocation(actor:{agencyId:string}, patientId:string, addressId?:string|null) {
  const [address] = await sql<(PatientAddressData & {id:string})[]>`SELECT id,label,street_address,city,state,zip_code,is_primary
    FROM public.patient_addresses WHERE agency_id=${actor.agencyId}::uuid AND patient_id=${patientId}::uuid
      AND (${addressId ?? null}::uuid IS NULL AND is_primary OR id=${addressId ?? null}::uuid)
    LIMIT 1`
  if (!address && addressId) throw new SchedulingError('Address does not belong to this patient.')
  if (!address || !isCompletePatientAddress(address)) {
    throw new SchedulingError('Select a complete visit location or add the client’s primary address first.')
  }
  const timezone=resolveVisitTimezoneFromZip(address.zip_code)
  if (!timezone) throw new SchedulingError('The selected visit location does not have a supported time zone. Correct its ZIP code in the client address.')
  return { patient_address_id:address.id, timezone }
}
async function validateSelectedCareTasks(actor:{agencyId:string},patientId:string,serviceType:string,selected:string[]|undefined) {
  const codes=Array.from(new Set(selected??[])).sort()
  if (!codes.length) throw new SchedulingError('Select at least one care plan task for the series.')
  const rows=await sql<{code:string}[]>`SELECT DISTINCT CASE WHEN service_type='skilled' THEN task_id::text ELSE legacy_task_code END AS code
    FROM public.patient_care_plan_tasks WHERE agency_id=${actor.agencyId}::uuid AND patient_id=${patientId}::uuid AND service_type=${serviceType}
      AND (CASE WHEN service_type='skilled' THEN task_id::text ELSE legacy_task_code END)=ANY(${codes}::text[])`
  if(rows.length!==codes.length) throw new SchedulingError('One or more selected tasks are no longer in the client’s care plan. Refresh and review the selection.')
  return codes
}
async function applyScheduleTimezone(actor:{agencyId:string},visitIds:string[],timezone:string|null){
  if(!timezone||visitIds.length===0)return
  await sql`UPDATE public.scheduled_visits SET visit_timezone=${timezone},updated_at=now()
    WHERE agency_id=${actor.agencyId}::uuid AND id=ANY(${visitIds}::uuid[])`
}
async function assertNoVisitEvidence(actor:{agencyId:string},visitIds:string[]){
  const clean=Array.from(new Set(visitIds.filter(Boolean)))
  if(clean.length===0)return
  const [linked]=await sql<{has_links:boolean}[]>`SELECT
    EXISTS(SELECT 1 FROM public.visit_time_entries
      WHERE agency_id=${actor.agencyId}::uuid AND scheduled_visit_id=ANY(${clean}::uuid[]))
    OR EXISTS(SELECT 1 FROM public.visit_approvals
      WHERE agency_id=${actor.agencyId}::uuid AND scheduled_visit_id=ANY(${clean}::uuid[]))
    OR EXISTS(SELECT 1 FROM public.visit_financials
      WHERE agency_id=${actor.agencyId}::uuid AND scheduled_visit_id=ANY(${clean}::uuid[]))
    OR EXISTS(SELECT 1 FROM public.visit_corrections
      WHERE agency_id=${actor.agencyId}::uuid AND scheduled_visit_id=ANY(${clean}::uuid[]))
    OR EXISTS(SELECT 1 FROM public.internal_notes
      WHERE agency_id=${actor.agencyId}::uuid AND subject_type='visit' AND subject_id=ANY(${clean}::uuid[]))
    AS has_links`
  if(linked?.has_links)throw new SchedulingError('Visits with time, billing, correction, or note evidence cannot be deleted.')
}
async function validateLinks(actor:{agencyId:string},patientId:string,input:{
  caregiver_id?:string|null;contract_id?:string|null;patient_address_id?:string|null;
  date?:string;dates?:string[];service_type?:string|null;repeat_end?:string|null;repeat_start?:string|null;is_recurring?:boolean
}){
  if(input.caregiver_id){const [row]=await sql`SELECT id FROM public.caregiver_members
    WHERE id=${input.caregiver_id}::uuid AND agency_id=${actor.agencyId}::uuid AND status='active' FOR UPDATE`
    if(!row)throw new SchedulingError('An active caregiver was not found in your agency.')}
  if(input.contract_id){const [row]=await sql<{effective_date:string;end_date:string|null;status:string;service_type:string;contract_type:string}[]>`SELECT effective_date::text,end_date::text,status,service_type,contract_type FROM public.patient_service_contracts
    WHERE id=${input.contract_id}::uuid AND agency_id=${actor.agencyId}::uuid AND patient_id=${patientId}::uuid FOR SHARE`
    if(!row)throw new SchedulingError('Service contract does not belong to this patient.')
    const dates=input.dates??(input.date?[input.date]:[])
    if(row.contract_type==='weekly_hours'||row.status==='inactive'||(input.service_type&&row.service_type!==input.service_type)
      ||dates.some(date=>date<row.effective_date||(row.end_date!==null&&date>row.end_date))){
      throw new SchedulingError('Select an enabled billing contract matching the service and every visit date.')
    }
    if((input.dates||input.is_recurring)&&row.end_date&&(!input.repeat_end||input.repeat_end>row.end_date)){
      throw new SchedulingError('End this recurring series by the selected contract end date, or select a contract covering the full series.')
    }
  }
  if(input.patient_address_id){const [row]=await sql`SELECT id FROM public.patient_addresses
    WHERE id=${input.patient_address_id}::uuid AND agency_id=${actor.agencyId}::uuid AND patient_id=${patientId}::uuid LIMIT 1`
    if(!row)throw new SchedulingError('Address does not belong to this patient.')}
}

/** One scoped batch check after an update, including inherited contract/date values. */
async function assertVisitContractIntegrity(actor:{agencyId:string},ids:string[]){
  if(ids.length===0)return
  // Match schedules.ts/toLocalVisitParts, including local development outside UTC.
  const timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone
  const [invalid]=await sql`SELECT visit.id FROM public.scheduled_visits visit
    LEFT JOIN public.patient_service_contracts contract ON contract.id=visit.contract_id
      AND contract.agency_id=visit.agency_id AND contract.patient_id=visit.patient_id
    WHERE visit.agency_id=${actor.agencyId}::uuid AND visit.id=ANY(${ids}::uuid[])
      AND visit.contract_id IS NOT NULL AND visit.status NOT IN ('completed','cancelled','missed','voided')
      AND (contract.id IS NULL OR contract.contract_type='weekly_hours' OR contract.status='inactive'
        OR contract.service_type<>coalesce(visit.service_type,'non_skilled')
        OR NOT (((visit.visit_date+coalesce(visit.scheduled_start_time,'00:00'::time))
          AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone})::date
          BETWEEN contract.effective_date AND coalesce(contract.end_date,'infinity'::date)))
    LIMIT 1`
  if(invalid)throw new SchedulingError('The selected contract does not cover the service and dates of all affected visits. No changes were saved.')
}

async function lockCaregivers(actor:{agencyId:string},caregiverIds:string[]){
  const clean=Array.from(new Set(caregiverIds.filter(Boolean))).sort()
  if(clean.length===0)return
  const rows=await sql<{id:string}[]>`SELECT id FROM public.caregiver_members
    WHERE agency_id=${actor.agencyId}::uuid AND status='active' AND id=ANY(${clean}::uuid[])
    ORDER BY id FOR UPDATE`
  if(rows.length!==clean.length)throw new SchedulingError('One or more active caregivers were not found in your agency.')
}

async function assertAssignmentIntegrity(actor:{agencyId:string},visitIds:string[]){
  const clean=Array.from(new Set(visitIds.filter(Boolean)))
  if(clean.length===0)return
  const [missingTime]=await sql<{id:string}[]>`SELECT id FROM public.scheduled_visits
    WHERE agency_id=${actor.agencyId}::uuid AND id=ANY(${clean}::uuid[])
      AND caregiver_member_id IS NOT NULL
      AND status IN ('scheduled','in_progress','on_hold')
      AND (visit_date IS NULL OR scheduled_start_time IS NULL OR scheduled_end_time IS NULL)
    LIMIT 1`
  if(missingTime)throw new SchedulingError('Set a start and end time before assigning a caregiver.')

  const [conflict]=await sql<{id:string;conflict_id:string}[]>`SELECT visit.id, other.id AS conflict_id
    FROM public.scheduled_visits visit
    JOIN public.scheduled_visits other
      ON other.agency_id=visit.agency_id
     AND other.caregiver_member_id=visit.caregiver_member_id
     AND other.id<>visit.id
     AND other.status IN ('scheduled','in_progress','on_hold')
     AND (visit.visit_date + visit.scheduled_start_time)
          < (COALESCE(other.scheduled_end_date,other.visit_date) + other.scheduled_end_time)
     AND (COALESCE(visit.scheduled_end_date,visit.visit_date) + visit.scheduled_end_time)
          > (other.visit_date + other.scheduled_start_time)
    WHERE visit.agency_id=${actor.agencyId}::uuid AND visit.id=ANY(${clean}::uuid[])
      AND visit.caregiver_member_id IS NOT NULL
      AND visit.status IN ('scheduled','in_progress','on_hold')
    LIMIT 1`
  if(conflict)throw new SchedulingError('The caregiver is already assigned to an overlapping visit.')
}

async function assertPatientScheduleIntegrity(actor:{agencyId:string},patientId:string,visitIds:string[]){
  const clean=Array.from(new Set(visitIds.filter(Boolean)))
  if(clean.length===0)return
  const [conflict]=await sql<{id:string;conflict_id:string}[]>`SELECT visit.id,other.id conflict_id
    FROM public.scheduled_visits visit
    JOIN public.scheduled_visits other
      ON other.agency_id=visit.agency_id AND other.patient_id=visit.patient_id AND other.id<>visit.id
     AND other.status NOT IN ('missed','cancelled','voided')
     AND other.visit_date+COALESCE(other.scheduled_start_time,'00:00'::time)
          < COALESCE(visit.scheduled_end_date,visit.visit_date)+COALESCE(visit.scheduled_end_time,'23:59'::time)
     AND visit.visit_date+COALESCE(visit.scheduled_start_time,'00:00'::time)
          < COALESCE(other.scheduled_end_date,other.visit_date)+COALESCE(other.scheduled_end_time,'23:59'::time)
    WHERE visit.agency_id=${actor.agencyId}::uuid AND visit.patient_id=${patientId}::uuid
      AND visit.id=ANY(${clean}::uuid[])
    LIMIT 1`
  if(conflict)throw new SchedulingError('The client schedule changed and now overlaps another visit. Refresh and try again.')
}
const ensure = <T extends {error:unknown;data?:unknown}>(result:T):T => {
  if(result.error)throw new SchedulingError(result.error instanceof Error?result.error.message:
    typeof result.error==='object'&&result.error&&'message' in result.error?String(result.error.message):String(result.error))
  return result
}

export async function managerGetSchedulesByPatient(patientId:string){
  if(!scheduleIdSchema.safeParse(patientId).success)return {data:null,error:new Error('Invalid patient.')}
  try{return await withCareOperationsManager(async actor=>{await requirePatient(actor,patientId)
    const result=ensure(await schedules.getSchedulesByPatientId(patientId));await audit(actor,patientId,'READ','read_patient_schedules',result.data?.length??0);return result})
  }catch(error){return {data:null,error:asError(error)}}
}
export async function managerGetSchedulesByPatientAndRange(patientId:string,startDate:string,endDate:string){
  if(!scheduleIdSchema.safeParse(patientId).success||!scheduleDateRangeSchema.safeParse({startDate,endDate}).success)return {data:null,error:new Error('Invalid schedule range.')}
  try{return await withCareOperationsManager(async actor=>{await requirePatient(actor,patientId)
    const result=ensure(await schedules.getSchedulesByPatientIdAndDateRange(patientId,startDate,endDate));await audit(actor,patientId,'READ','read_patient_schedule_range',result.data?.length??0);return result})
  }catch(error){return {data:null,error:asError(error)}}
}
export async function managerGetSchedulesByAgencyAndRange(agencyId:string,startDate:string,endDate:string){
  if(!scheduleIdSchema.safeParse(agencyId).success||!scheduleDateRangeSchema.safeParse({startDate,endDate}).success)return {data:null,error:new Error('Invalid schedule range.')}
  try{return await withCareOperationsManager(async actor=>{if(actor.agencyId!==agencyId)throw new SchedulingError('Forbidden')
    const result=ensure(await schedules.getScheduledVisitsAsScheduleRowsForAgencyAndDateRange(agencyId,startDate,endDate));await audit(actor,null,'READ','read_agency_schedule_range',result.data?.length??0);return result})
  }catch(error){return {data:null,error:asError(error)}}
}
export async function managerGetSchedulesByIds(ids:string[]){
  const clean=Array.from(new Set(ids));if(clean.some(id=>!scheduleIdSchema.safeParse(id).success))return {data:null,error:new Error('Invalid visit.')}
  if(clean.length===0)return {data:[],error:null}
  try{return await withCareOperationsManager(async actor=>{const owned=await sql<{id:string}[]>`SELECT id FROM public.scheduled_visits
    WHERE id=ANY(${clean}::uuid[]) AND agency_id=${actor.agencyId}::uuid ORDER BY id`
    if(owned.length!==clean.length)throw new SchedulingError('One or more visits were not found in your agency.')
    const result=ensure(await schedules.getScheduledVisitsByIdsAsScheduleRows(clean));await audit(actor,null,'READ','read_schedules_by_id',result.data?.length??0);return result})
  }catch(error){return {data:null,error:asError(error)}}
}
export async function managerInsertSchedule(input:Parameters<typeof schedules.insertSchedule>[0], override?: WeeklyScheduleOverride):
  Promise<WithWeeklyReview<Awaited<ReturnType<typeof schedules.insertSchedule>>>> {
  const parsed=scheduleCreateSchema.safeParse(input);if(!parsed.success)return {data:null,error:new Error(parsed.error.issues[0]?.message??'Invalid schedule.')}
  try{return await withCareOperationsManager(async actor=>{await requirePatient(actor,parsed.data.patient_id);await validateLinks(actor,parsed.data.patient_id,parsed.data)
    const {patient_address_id,timezone}=await resolveNewVisitLocation(actor,parsed.data.patient_id,parsed.data.patient_address_id)
    const result=ensure(await schedules.insertSchedule({...parsed.data,patient_address_id}));if(result.data?.id){await applyScheduleTimezone(actor,[result.data.id],timezone);await assertVisitContractIntegrity(actor,[result.data.id]);await assertAssignmentIntegrity(actor,[result.data.id]);await enforceWeeklyScheduleLimits(actor,parsed.data.patient_id,[],[result.data.id],override)}await audit(actor,result.data?.id??null,'INSERT','create_schedule');return result})
  }catch(error){return {data:null,...scheduleFailure(error)}}
}
export async function managerInsertRecurringSchedules(input:Parameters<typeof schedules.insertRecurringSchedulesFromSeries>[0], override?: WeeklyScheduleOverride):
  Promise<WithWeeklyReview<Awaited<ReturnType<typeof schedules.insertRecurringSchedulesFromSeries>>>> {
  const parsed=recurringScheduleCreateSchema.safeParse(input);if(!parsed.success)return {data:null,error:new Error(parsed.error.issues[0]?.message??'Invalid recurring schedule.')}
  try{return await withCareOperationsManager(async actor=>{await requirePatient(actor,parsed.data.patient_id);await validateLinks(actor,parsed.data.patient_id,parsed.data)
    const {patient_address_id,timezone}=await resolveNewVisitLocation(actor,parsed.data.patient_id,parsed.data.patient_address_id)
    if(parsed.data.task_assignment_mode==='selected_care_plan') parsed.data.selected_care_plan_tasks=await validateSelectedCareTasks(actor,parsed.data.patient_id,parsed.data.service_type??'non_skilled',parsed.data.selected_care_plan_tasks)
    const result=ensure(await schedules.insertRecurringSchedulesFromSeries({...parsed.data,patient_address_id},timezone));const ids=(result.data??[]).map(row=>row.id);await applyScheduleTimezone(actor,ids,timezone);await assertVisitContractIntegrity(actor,ids);await assertAssignmentIntegrity(actor,ids);await enforceWeeklyScheduleLimits(actor,parsed.data.patient_id,[],ids,override);await audit(actor,null,'INSERT','create_recurring_schedules',result.data?.length??0);return result})
  }catch(error){return {data:null,...scheduleFailure(error)}}
}

export async function managerReplaceSchedules(input:ScheduleReplacementInput, override?: WeeklyScheduleOverride):
  Promise<WithWeeklyReview<{data:{createdIds:string[];replacedCount:number}|null;error:{message:string}|null}>> {
  const parsed=scheduleReplacementSchema.safeParse(input)
  if(!parsed.success)return {data:null,error:new Error(parsed.error.issues[0]?.message??'Invalid replacement schedule.')}
  try{return await withCareOperationsManager(async actor=>{
    const patientId=parsed.data.kind==='single'?parsed.data.visits[0]!.patient_id:parsed.data.visit.patient_id
    if(parsed.data.kind==='single'&&parsed.data.visits.some(visit=>visit.patient_id!==patientId)){
      throw new SchedulingError('All replacement visits must belong to the same client.')
    }
    await requirePatient(actor,patientId)
    if(parsed.data.kind==='single'){
      for(const visit of parsed.data.visits)await validateLinks(actor,patientId,visit)
    }else {
      await validateLinks(actor,patientId,parsed.data.visit)
      if(parsed.data.visit.task_assignment_mode==='selected_care_plan') parsed.data.visit.selected_care_plan_tasks=await validateSelectedCareTasks(actor,patientId,parsed.data.visit.service_type??'non_skilled',parsed.data.visit.selected_care_plan_tasks)
    }
    const requestedVisits=parsed.data.kind==='single'?parsed.data.visits:[parsed.data.visit]
    const locations=new Map<string|null,Awaited<ReturnType<typeof resolveNewVisitLocation>>>()
    for(const addressId of new Set(requestedVisits.map(visit=>visit.patient_address_id??null))) {
      locations.set(addressId,await resolveNewVisitLocation(actor,patientId,addressId))
    }
    const replaceIds=Array.from(new Set(parsed.data.replaceVisitIds))
    const before = await readWeeklyScheduleChanges(actor.agencyId, patientId, replaceIds)
    if(replaceIds.length){const owned=await sql<{id:string;status:string;visit_series_id:string|null}[]>`
      SELECT id,status,visit_series_id FROM public.scheduled_visits
      WHERE agency_id=${actor.agencyId}::uuid AND patient_id=${patientId}::uuid AND id=ANY(${replaceIds}::uuid[])
      ORDER BY id FOR UPDATE`
      if(owned.length!==replaceIds.length)throw new SchedulingError('One or more replacement visits were not found for this client.')
      if(owned.some(visit=>!['scheduled','unassigned','on_hold'].includes(visit.status))){
        throw new SchedulingError('Only scheduled, unassigned, or on-hold visits can be replaced. Use the visit correction workflow for historical visits.')
      }
      await assertNoVisitEvidence(actor,replaceIds)
      const recurringIds=owned.filter(visit=>visit.visit_series_id).map(visit=>visit.id)
      if(recurringIds.length){
        const voided=await sql<{id:string}[]>`UPDATE public.scheduled_visits SET status='voided',
          status_reason='Replaced recurring visit',updated_at=now()
          WHERE agency_id=${actor.agencyId}::uuid AND id=ANY(${recurringIds}::uuid[]) RETURNING id`
        if(voided.length!==recurringIds.length)throw new SchedulingError('Some recurring visits could not be replaced. Refresh and try again.')
        for(const visit of voided)await audit(actor,visit.id,'UPDATE','void_replaced_recurring_occurrence')
      }
      for(const visit of owned)if(!visit.visit_series_id)ensure(await schedules.deleteSchedule(visit.id))
    }
    let createdIds:string[]=[]
    if(parsed.data.kind==='recurring'){
      const {patient_address_id,timezone}=locations.get(parsed.data.visit.patient_address_id??null)!
      const result=ensure(await schedules.insertRecurringSchedulesFromSeries({...parsed.data.visit,patient_address_id},timezone))
      createdIds=(result.data??[]).map(row=>row.id)
      await applyScheduleTimezone(actor,createdIds,timezone)
    }else{
      for(const visit of parsed.data.visits){
        const {patient_address_id,timezone}=locations.get(visit.patient_address_id??null)!
        const result=ensure(await schedules.insertSchedule({...visit,patient_address_id}))
        if(result.data?.id){createdIds.push(result.data.id);await applyScheduleTimezone(actor,[result.data.id],timezone)}
      }
    }
    await assertVisitContractIntegrity(actor,createdIds)
    await assertPatientScheduleIntegrity(actor,patientId,createdIds)
    await assertAssignmentIntegrity(actor,createdIds)
    await enforceWeeklyScheduleLimits(actor,patientId,before,createdIds,override)
    await audit(actor,null,'REPLACE','replace_client_schedules',createdIds.length)
    return {data:{createdIds,replacedCount:replaceIds.length},error:null}
  })}catch(error){return {data:null,...scheduleFailure(error)}}
}
export async function managerUpdateSchedule(id:string,input:Parameters<typeof schedules.updateSchedule>[1],override?: WeeklyScheduleOverride):
  Promise<WithWeeklyReview<Awaited<ReturnType<typeof schedules.updateSchedule>>>> {
  const parsedId=scheduleIdSchema.safeParse(id),parsed=scheduleUpdateSchema.safeParse(input)
  if(!parsedId.success||!parsed.success)return {data:null,error:new Error(parsed.success?'Invalid visit.':parsed.error.issues[0]?.message??'Invalid visit.')}
  try{return await withCareOperationsManager(async actor=>{
    const checkHours = affectsWeeklyHours(parsed.data)
    const refreshTasks = parsed.data.refresh_care_plan_tasks === true
    if (checkHours || parsed.data.adl_codes !== undefined || parsed.data.service_type !== undefined || parsed.data.patient_address_id !== undefined || refreshTasks) await lockScheduleClientByVisit(actor.agencyId, id)
    const visit=await requireVisit(actor,id)
    if (refreshTasks) {
      if (!visit.visit_series_id || parsed.data.adl_codes !== undefined) {
        throw new SchedulingError('Choose either the recurring care plan or a manual checklist for this visit.')
      }
      const [series] = await sql`SELECT id FROM public.visit_series
        WHERE id=${visit.visit_series_id}::uuid AND agency_id=${actor.agencyId}::uuid
          AND task_assignment_mode IN ('care_plan','selected_care_plan') AND status='active'`
      if (!series) throw new SchedulingError('This visit does not follow an active recurring care plan.')
    }
    if(parsed.data.status==='completed'||(visit.status==='completed'&&parsed.data.status!==undefined)){
      throw new SchedulingError('Use the audited visit correction workflow to change a completed visit.')
    }
    if(visit.status==='completed'&&[
      'date','start_time','end_time','end_date','caregiver_id','service_type','contract_id',
    ].some(field=>parsed.data[field as keyof typeof parsed.data]!==undefined)){
      throw new SchedulingError('Completed visit time, caregiver, and billing links require an audited correction.')
    }
    const changedLocation = parsed.data.patient_address_id !== undefined && parsed.data.patient_address_id !== visit.patient_address_id
    if (changedLocation && !parsed.data.patient_address_id) throw new SchedulingError('Select a saved visit location. An assigned location cannot be cleared.')
    const location = parsed.data.patient_address_id && (changedLocation || !visit.visit_timezone)
      ? await resolveNewVisitLocation(actor,visit.patient_id,parsed.data.patient_address_id) : undefined
    await validateLinks(actor,visit.patient_id,{...parsed.data,caregiver_id:parsed.data.caregiver_id===undefined?visit.caregiver_member_id:parsed.data.caregiver_id})
    const before = checkHours ? await readWeeklyScheduleChanges(actor.agencyId, visit.patient_id, [id]) : []
    const result=ensure(await schedules.updateSchedule(id,parsed.data));await assertVisitContractIntegrity(actor,[id]);await assertAssignmentIntegrity(actor,[id]);
    if (location) await applyScheduleTimezone(actor,[id],location.timezone)
    if (checkHours) await enforceWeeklyScheduleLimits(actor,visit.patient_id,before,[id],override)
    const refresh = refreshTasks
      ? await refreshScheduledCarePlanTasks({agencyId:actor.agencyId,patientId:visit.patient_id,
        visitIds:[id],converting:true,startTime:parsed.data.start_time,endTime:parsed.data.end_time})
      : await refreshMovedManagedCarePlanTasks({agencyId:actor.agencyId,patientId:visit.patient_id,previous:[visit]})
    if (refreshTasks && !refresh?.refreshed) throw new SchedulingError('The checklist cannot be refreshed for a started visit or a visit with recorded care.')
    if (refresh?.refreshed) {
      await audit(actor,id,'UPDATE','refresh_recurring_care_plan_tasks',refresh.refreshed)
      const refreshed = ensure(await schedules.getScheduledVisitsByIdsAsScheduleRows([id]))
      const updated = refreshed.data?.[0]
      if (!updated) throw new SchedulingError('Unable to reload the updated visit.')
      await audit(actor,id,'UPDATE','update_schedule')
      return {...result,data:updated}
    }
    await audit(actor,id,'UPDATE','update_schedule');return result})
  }catch(error){return {data:null,...scheduleFailure(error)}}
}
export async function managerUpdateRecurringSchedules(input:Parameters<typeof schedules.updateRecurringSchedulesByScope>[0],override?: WeeklyScheduleOverride):
  Promise<WithWeeklyReview<Awaited<ReturnType<typeof schedules.updateRecurringSchedulesByScope>> & {
    taskRefresh?: { refreshed: number; skipped: number }
  }>> {
  const parsed=recurringScheduleUpdateSchema.safeParse(input);if(!parsed.success)return {updated_ids:[],error:{message:parsed.error.issues[0]?.message??'Invalid recurring update.'}}
  if(parsed.data.patch.refresh_care_plan_tasks) return {updated_ids:[],error:{message:'Use the recurring scope task refresh option.'}}
  if(parsed.data.patch.status==='completed'||parsed.data.patch.status==='missed'){
    return {updated_ids:[],error:{message:'Correct completed or missed visits individually in Visit Management.'}}
  }
  try{return await withCareOperationsManager(async actor=>{
    const taskOnly = parsed.data.refresh_care_plan_tasks_only === true
    if (taskOnly && (!parsed.data.refresh_care_plan_tasks || parsed.data.scope === 'this_visit' || Object.keys(parsed.data.patch).length)) {
      throw new SchedulingError('A task-only refresh requires an upcoming recurring scope and no visit detail changes.')
    }
    const checkHours = !taskOnly && affectsWeeklyHours(parsed.data.patch)
    const approveRefill = !taskOnly && parsed.data.confirm_refill_template && parsed.data.scope !== 'this_visit'
    if (checkHours || approveRefill || parsed.data.refresh_care_plan_tasks || parsed.data.task_assignment_mode || parsed.data.patch.patient_address_id !== undefined ||
        parsed.data.patch.adl_codes !== undefined || parsed.data.patch.service_type !== undefined) {
      await lockScheduleClientByVisit(actor.agencyId, parsed.data.seed_schedule_id)
    }
    if (approveRefill) {
      const [lockedSeries] = await sql`SELECT series.id FROM public.visit_series series
        JOIN public.scheduled_visits visit ON visit.visit_series_id=series.id AND visit.agency_id=series.agency_id
        WHERE visit.id=${parsed.data.seed_schedule_id}::uuid AND series.agency_id=${actor.agencyId}::uuid
          AND series.status='active' FOR UPDATE OF series`
      if (!lockedSeries) throw new SchedulingError('This series is no longer active.')
    }
    const seed=await requireVisit(actor,parsed.data.seed_schedule_id)
    let taskMode: TaskAssignmentMode = 'fixed'
    let converting = false
    if (seed.visit_series_id && parsed.data.scope !== 'this_visit') {
      const [series] = await sql<{ task_assignment_mode: TaskAssignmentMode; selected_care_plan_tasks:string[]|null }[]>`
        SELECT task_assignment_mode,selected_care_plan_tasks FROM public.visit_series
        WHERE id=${seed.visit_series_id}::uuid AND agency_id=${actor.agencyId}::uuid FOR UPDATE`
      if (!series) throw new SchedulingError('Recurring series not found.')
      taskMode = parsed.data.task_assignment_mode ?? series.task_assignment_mode ?? 'fixed'
      const previousMode=series.task_assignment_mode??'fixed'
      const previousSelection=series.selected_care_plan_tasks??null
      const selected=taskMode==='selected_care_plan' ? (parsed.data.selected_care_plan_tasks??previousSelection??[]) : null
      if (parsed.data.selected_care_plan_tasks && taskMode!=='selected_care_plan') throw new SchedulingError('Choose selected care plan tasks mode first.')
      const selectionChanged=JSON.stringify(selected===null?null:Array.from(new Set(selected)).sort())!==JSON.stringify(previousSelection===null?null:[...previousSelection].sort())
      const ruleChanged=taskMode!==previousMode||selectionChanged
      converting=previousMode==='fixed'&&taskMode!=='fixed'
      if (ruleChanged && parsed.data.scope !== 'all_in_series') {
        throw new SchedulingError('Select All upcoming visits in the series to change task assignment mode.')
      }
      if (ruleChanged && taskMode !== 'fixed' && !parsed.data.refresh_care_plan_tasks) {
        throw new SchedulingError('Confirm applying the current care plan to upcoming visits when changing this series to automatic tasks.')
      }
      if (ruleChanged && taskOnly) {
        const [template] = await sql`SELECT 1 FROM public.visit_series_refill_templates
          WHERE series_id=${seed.visit_series_id}::uuid AND agency_id=${actor.agencyId}::uuid AND weekday=-1 LIMIT 1`
        if (!template) throw new SchedulingError('Confirm this series’ refill schedule before applying automatic tasks.')
      }
      if (ruleChanged) {
        const validated=selected===null?null:await validateSelectedCareTasks(actor,seed.patient_id,seed.service_type??'non_skilled',selected)
        const [changed] = await sql`UPDATE public.visit_series SET task_assignment_mode=${taskMode},selected_care_plan_tasks=${validated}::text[]
          WHERE id=${seed.visit_series_id}::uuid AND agency_id=${actor.agencyId}::uuid AND status='active' RETURNING id`
        if (!changed) throw new SchedulingError('The recurring series is no longer active.')
      }
    }
    if (parsed.data.selected_care_plan_tasks && parsed.data.scope==='this_visit') throw new SchedulingError('Change the selected care plan tasks for all upcoming visits.')
    if (parsed.data.refresh_care_plan_tasks && (taskMode === 'fixed' || !seed.visit_series_id || parsed.data.scope === 'this_visit')) {
      throw new SchedulingError('Care plan refresh requires an automatic recurring series and upcoming visits.')
    }
    if(seed.visit_series_id&&parsed.data.scope!=='this_visit'&&parsed.data.patch.contract_id!==undefined&&parsed.data.patch.contract_id!==seed.contract_id){
      throw new SchedulingError('Change the contract for this visit only, or create a new recurring series for the new contract. Existing series retain their selected contract.')
    }
    let seriesVisitIds = [seed.id]
    let previousSchedules: (ManagedVisitSchedule & {patient_address_id:string|null})[] = [seed]
    if(seed.visit_series_id && parsed.data.scope !== 'this_visit'){const locked = await sql<(ManagedVisitSchedule & {patient_address_id:string|null})[]>`SELECT id,visit_date,scheduled_start_time,scheduled_end_time,scheduled_end_date,service_type,care_plan_managed_tasks,patient_address_id FROM public.scheduled_visits WHERE agency_id=${actor.agencyId}::uuid
      AND visit_series_id=${seed.visit_series_id}::uuid AND visit_date>=${addCalendarDays(todayPacificDate(),-1)}::date
      AND status IN ('scheduled','unassigned','on_hold') ORDER BY id FOR UPDATE`
      seriesVisitIds = locked.map(visit => visit.id)
      previousSchedules = locked
      if(parsed.data.patch.caregiver_id===undefined){const caregivers=await sql<{caregiver_member_id:string}[]>`SELECT DISTINCT caregiver_member_id
        FROM public.scheduled_visits WHERE agency_id=${actor.agencyId}::uuid AND id=ANY(${seriesVisitIds}::uuid[])
          AND caregiver_member_id IS NOT NULL`;await lockCaregivers(actor,caregivers.map(row=>row.caregiver_member_id))}}
    if(parsed.data.patch.caregiver_id)await lockCaregivers(actor,[parsed.data.patch.caregiver_id])
    const requestedAddress = parsed.data.patch.patient_address_id
    if (requestedAddress === null && previousSchedules.some(visit=>visit.patient_address_id)) {
      throw new SchedulingError('Select a saved visit location. Assigned locations cannot be cleared.')
    }
    const location = requestedAddress ? await resolveNewVisitLocation(actor,seed.patient_id,requestedAddress) : undefined
    const before = checkHours ? await readWeeklyScheduleChanges(actor.agencyId, seed.patient_id, seriesVisitIds) : []
    const seriesUpdate = taskMode !== 'fixed' && parsed.data.scope !== 'this_visit'
      ? {...parsed.data,patch:{...parsed.data.patch,adl_codes:undefined}} : parsed.data
    const result=await schedules.updateRecurringSchedulesByScope(seriesUpdate);if(result.error)throw new SchedulingError(result.error.message)
    if (!taskOnly) {
      await assertVisitContractIntegrity(actor,result.updated_ids)
      await assertAssignmentIntegrity(actor,result.updated_ids)
    }
    if (checkHours) {
      const updated = new Set(result.updated_ids)
      await enforceWeeklyScheduleLimits(actor,seed.patient_id,before.filter(visit => updated.has(visit.id)),result.updated_ids,override)
    }
    const addressId = parsed.data.patch.patient_address_id === undefined ? seed.patient_address_id : parsed.data.patch.patient_address_id
    const timezone = location?.timezone ?? (approveRefill && addressId ? (await resolveNewVisitLocation(actor,seed.patient_id,addressId)).timezone : null)
    if (location) await applyScheduleTimezone(actor,result.updated_ids,timezone)
    if (approveRefill && seed.visit_series_id) {
      const patch = parsed.data.patch
      if (!patch.start_time || !patch.end_time || (taskMode === 'fixed' && !patch.adl_codes?.length) || !addressId || !timezone) {
        throw new SchedulingError('Select visit times, an address with a time zone and tasks for a fixed checklist before confirming future refill.')
      }
      const [series] = await sql<{ repeat_start: string; contract_id: string | null; last_legacy_date: string | null;
        seed_occurrence: string | null; has_base_template: boolean }[]>`
        SELECT series.repeat_start::text,series.contract_id,seed_visit.series_occurrence_date::text AS seed_occurrence,(
          SELECT max(visit.visit_date)::text FROM public.scheduled_visits visit
          WHERE visit.visit_series_id=series.id AND visit.series_occurrence_date IS NULL
        ) AS last_legacy_date, EXISTS (
          SELECT 1 FROM public.visit_series_refill_templates template WHERE template.series_id=series.id AND template.weekday=-1
        ) AS has_base_template FROM public.visit_series series JOIN public.scheduled_visits seed_visit
          ON seed_visit.visit_series_id=series.id AND seed_visit.id=${seed.id}::uuid AND seed_visit.agency_id=series.agency_id
        WHERE series.id=${seed.visit_series_id}::uuid AND series.agency_id=${actor.agencyId}::uuid AND series.status='active'`
      if (!series) throw new SchedulingError('This series is no longer active.')
      if (parsed.data.scope === 'weekday_in_series' && !series.has_base_template) {
        throw new SchedulingError('Confirm the schedule for the series before changing refill for one weekday.')
      }
      if (patch.contract_id !== undefined && patch.contract_id !== series.contract_id) {
        throw new SchedulingError('Create a new recurring series to use a different contract.')
      }
      const today = todayPacificDate()
      const from = parsed.data.scope === 'this_and_future' ? parsed.data.apply_from_date ?? today : today
      const effectiveFrom = [today,from,series.repeat_start,
        series.last_legacy_date ? addCalendarDays(series.last_legacy_date,1) : today].sort().at(-1)!
      const weekday = parsed.data.scope === 'weekday_in_series'
        ? new Date(`${series.seed_occurrence ?? parsed.data.apply_from_date ?? seed.visit_date}T12:00:00Z`).getUTCDay() : -1
      const laterSeriesChanges = weekday < 0 ? [] : await sql<{ effective_from: string }[]>`
        SELECT effective_from::text FROM public.visit_series_refill_templates
        WHERE series_id=${seed.visit_series_id}::uuid AND weekday=-1 AND effective_from>${effectiveFrom}::date`
      await sql`DELETE FROM public.visit_series_refill_templates WHERE series_id=${seed.visit_series_id}::uuid
        AND effective_from>=${effectiveFrom}::date AND (${weekday}=-1 OR weekday=${weekday})`
      const caregiverId = patch.caregiver_id === undefined ? seed.caregiver_member_id : patch.caregiver_id
      const endDayOffset = parsed.data.end_day_offset || (patch.end_time<patch.start_time?1:0)
      for (const date of [effectiveFrom, ...laterSeriesChanges.map(change => change.effective_from)]) {
        await writeRecurringVisitTemplate({id:seed.visit_series_id,agencyId:actor.agencyId,patientId:seed.patient_id},
          date,weekday,{...patch,adl_codes:taskMode!=='fixed'?[]:patch.adl_codes,patient_address_id:addressId,caregiver_id:caregiverId,
            mileage_miles: addressId === seed.patient_address_id && caregiverId === seed.caregiver_member_id ? seed.mileage_miles : null},
          endDayOffset,timezone)
      }
      await audit(actor,seed.id,'UPDATE','confirm_recurring_refill_template')
    }
    const taskRefresh = parsed.data.refresh_care_plan_tasks
      ? await refreshScheduledCarePlanTasks({agencyId:actor.agencyId,patientId:seed.patient_id,visitIds:result.updated_ids,converting,
        startTime:parsed.data.patch.start_time,endTime:parsed.data.patch.end_time,endOffset:parsed.data.end_day_offset})
      : taskMode !== 'fixed' || parsed.data.scope === 'this_visit'
        ? await refreshMovedManagedCarePlanTasks({agencyId:actor.agencyId,patientId:seed.patient_id,
          previous:previousSchedules.filter(visit=>result.updated_ids.includes(visit.id))})
        : undefined
    if (taskRefresh) await audit(actor,seed.id,'UPDATE','refresh_recurring_care_plan_tasks',taskRefresh.refreshed)
    await audit(actor,parsed.data.seed_schedule_id,'UPDATE','update_recurring_schedules',result.updated_ids.length)
    return {...result,taskRefresh}
  })
  }catch(error){return {updated_ids:[],...scheduleFailure(error)}}
}
export async function managerDeleteSchedule(id:string){
  if(!scheduleIdSchema.safeParse(id).success)return {data:null,error:new Error('Invalid visit.')}
  try{return await withCareOperationsManager(async actor=>{const visit=await requireVisit(actor,id)
    if(!['scheduled','unassigned','on_hold'].includes(visit.status)){
      throw new SchedulingError('Historical or active visits cannot be deleted. Use the audited status workflow instead.')
    }
    await assertNoVisitEvidence(actor,[id])
    if(visit.visit_series_id)throw new SchedulingError('Use recurring visit removal to keep this occurrence from being refilled.')
    const result=ensure(await schedules.deleteSchedule(id));await audit(actor,id,'DELETE','delete_schedule');return result})
  }catch(error){return {data:null,error:asError(error)}}
}

/** Void a recurring occurrence so refill cannot recreate it; optionally stop and void future occurrences. */
export async function managerDeleteRecurringSchedule(input:unknown):Promise<{deleted_ids:string[];error:Error|null}>{
  const parsed=recurringScheduleDeleteSchema.safeParse(input)
  if(!parsed.success)return {deleted_ids:[],error:new Error('Invalid recurring visit deletion.')}
  try{return await withCareOperationsManager(async actor=>{
    const {seed_schedule_id:seedId,scope}=parsed.data
    const [reference]=await sql<{visit_series_id:string|null}[]>`SELECT visit_series_id FROM public.scheduled_visits
      WHERE id=${seedId}::uuid AND agency_id=${actor.agencyId}::uuid LIMIT 1`
    if(!reference?.visit_series_id)throw new SchedulingError('This visit is not part of a recurring series.')
    const seriesId=reference.visit_series_id
    const [series]=await sql<{id:string;status:string}[]>`SELECT id,status FROM public.visit_series
      WHERE id=${seriesId}::uuid AND agency_id=${actor.agencyId}::uuid FOR UPDATE`
    if(!series)throw new SchedulingError('Visit series was not found in your agency.')
    if(scope==='this_and_future' && series.status!=='active')throw new SchedulingError('This recurring series is no longer active.')
    const seed=await requireVisit(actor,seedId)
    if(seed.visit_series_id!==seriesId)throw new SchedulingError('Visit series changed. Refresh and try again.')

    const candidates=scope==='this_and_future'
      ? await sql<{id:string;status:string}[]>`SELECT id,status FROM public.scheduled_visits
          WHERE agency_id=${actor.agencyId}::uuid AND visit_series_id=${seriesId}::uuid
            AND visit_date>=${seed.visit_date}::date AND status<>'voided' ORDER BY id FOR UPDATE`
      : [{id:seed.id,status:seed.status}]
    if(candidates.length===0)throw new SchedulingError('No visits were found to remove.')
    if(candidates.some(row=>!['scheduled','unassigned','on_hold'].includes(row.status))){
      throw new SchedulingError('Completed, missed, cancelled, or active visits require an individual correction.')
    }
    const ids=candidates.map(row=>row.id)
    await assertNoVisitEvidence(actor,ids)

    const changed=await sql<{id:string}[]>`UPDATE public.scheduled_visits SET status='voided',
      status_reason='Removed from recurring series',updated_at=now()
      WHERE agency_id=${actor.agencyId}::uuid AND id=ANY(${ids}::uuid[]) RETURNING id`
    if(changed.length!==ids.length)throw new SchedulingError('Some visits could not be removed. Refresh and try again.')
    for(const visitId of ids){
      await audit(actor,visitId,'UPDATE',scope==='this_visit'?'void_recurring_occurrence':'void_recurring_future')
    }
    if(scope==='this_and_future'){
      const stopped=await sql<{id:string}[]>`UPDATE public.visit_series SET status='cancelled'
        WHERE id=${seriesId}::uuid AND agency_id=${actor.agencyId}::uuid RETURNING id`
      if(stopped.length!==1)throw new SchedulingError('Could not stop the recurring series. No visits were removed.')
      await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
        VALUES(${actor.agencyId}::uuid,'visit_series',${seriesId}::uuid,'UPDATE',${actor.id}::uuid,
          ${JSON.stringify({operation:'cancel_series_after_visit',voided_count:ids.length})}::jsonb)`
    }
    return {deleted_ids:ids,error:null}
  })}catch(error){return {deleted_ids:[],error:asError(error)}}
}
