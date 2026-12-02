import 'server-only'
import sql from '@/db'
import { databaseDate, databaseTimestamp } from '@/lib/database-date-contract'
import type { ScheduledClientStatus, ClientStatus } from '@/lib/client-status'
import { withBranchActor, BranchError } from './agency-branches'
import { assertAgencyCapability } from '@/lib/feature-access'
import { createClientStatusReason } from './internal-note-writes'

export type ClientStatusScheduleRow = {
  id: string; agency_id: string; patient_id: string; requested_by: string; request_id: string
  target_status: 'on_hold' | 'inactive'; end_date: string; time_zone: string; effective_at: string
  state: 'pending' | 'blocked' | 'stale' | 'applied' | 'cancelled'; result_code: string | null
}
export function statusScheduleData(row: ClientStatusScheduleRow | null | undefined): ScheduledClientStatus | null {
  if (!row || row.state === 'applied' || row.state === 'cancelled') return null
  return { id: row.id, targetStatus: row.target_status, endDate: databaseDate(row.end_date), timeZone: row.time_zone,
    effectiveAt: databaseTimestamp(row.effective_at), state: row.state, resultCode: row.result_code }
}
/** Caller must authenticate/authorize and lock the patient before this schedule lock. */
export async function lockedClientStatusSchedule(patientId: string, agencyId: string) {
  const [row] = await sql<ClientStatusScheduleRow[]>`SELECT id,agency_id,patient_id,requested_by,request_id,
    target_status,end_date,time_zone,effective_at,state,result_code FROM public.patient_status_schedules
    WHERE patient_id=${patientId}::uuid AND agency_id=${agencyId}::uuid AND state IN ('pending','blocked','stale') LIMIT 1 FOR UPDATE`
  return row ?? null
}
export function assertReviewedSchedule(plan: ClientStatusScheduleRow | null, expectedId: string | null | undefined) {
  if ((plan?.id ?? null) !== (expectedId ?? null))
    throw new BranchError('This client has a scheduled status change that changed or needs review. Open or refresh the client profile before saving.')
}
export async function cancelLockedStatusSchedule(actor: { id: string; agencyId: string }, plan: ClientStatusScheduleRow) {
  const note = await createClientStatusReason({ agencyId: actor.agencyId, patientId: plan.patient_id,
    content: `Scheduled ${plan.target_status} change for ${databaseDate(plan.end_date)} (${plan.time_zone}) cancelled or replaced. Previous reason remains in its original note.` })
  if (note.error || !note.id) throw new Error('Scheduled cancellation note failed')
  const rows = await sql`UPDATE public.patient_status_schedules SET state='cancelled',finished_at=clock_timestamp()
    WHERE id=${plan.id}::uuid AND agency_id=${actor.agencyId}::uuid AND state IN ('pending','blocked','stale') RETURNING id`
  if (rows.length !== 1) throw new BranchError('The scheduled change was already processed. Refresh before retrying.')
  await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
    VALUES (${actor.agencyId}::uuid,'patient_status_schedules',${plan.id}::uuid,'UPDATE',${actor.id}::uuid,
      ${JSON.stringify({ operation: 'cancel_client_status_schedule', note_id: note.id })}::jsonb)`
}
export async function cancelClientStatusSchedule(patientId: string, expectedId: string) {
  return withBranchActor(false, async actor => {
    await assertAgencyCapability(actor.agencyId, 'client_management')
    const [patient] = await sql<{ status: ClientStatus; service_end_date: string | null }[]>`SELECT status,service_end_date FROM public.patients
      WHERE id=${patientId}::uuid AND agency_id=${actor.agencyId}::uuid FOR UPDATE`
    if (!patient) throw new BranchError('Client not found or not authorized.')
    const plan = await lockedClientStatusSchedule(patientId, actor.agencyId)
    assertReviewedSchedule(plan, expectedId)
    if (!plan) throw new BranchError('The scheduled change was already processed. Refresh before retrying.')
    await cancelLockedStatusSchedule(actor, plan)
    return { status: patient.status, serviceEndDate: patient.service_end_date ? databaseDate(patient.service_end_date) : null, changed: true, pendingChange: null }
  }, false)
}
