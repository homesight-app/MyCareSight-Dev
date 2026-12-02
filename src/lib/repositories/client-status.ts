import 'server-only'
import sql from '@/db'
import { withBranchActor, BranchError } from './agency-branches'
import { assertAgencyCapability } from '@/lib/feature-access'
import { clientStatusChangeSchema } from '@/lib/schemas/client-status'
import { clientStatusLabel, clientStatusNeedsReason, type ClientStatus } from '@/lib/client-status'
import { createClientStatusReason } from './internal-note-writes'
import { firstRecordedClientServiceDate } from './client-service-dates'
import { databaseDate } from '@/lib/database-date-contract'
import { calendarDateInTimeZone } from '@/lib/format-date'
import type { ClientStatusSaveResult } from '@/lib/client-status'
import { assertReviewedSchedule, cancelLockedStatusSchedule, lockedClientStatusSchedule, statusScheduleData, type ClientStatusScheduleRow } from './client-status-schedules'

/** No write retries: the row lock, note and both audit events share the actor transaction. */
export async function changeClientStatus(input: unknown): Promise<ClientStatusSaveResult> {
  const parsed = clientStatusChangeSchema.safeParse(input)
  if (!parsed.success) throw new BranchError('Invalid client status change.')
  const data = parsed.data
  return withBranchActor(false, async actor => {
    await assertAgencyCapability(actor.agencyId, 'client_management')
    const [patient] = await sql<{ status: ClientStatus; service_start_date: string | null; service_end_date: string | null; first_visit_date: string | null }[]>`
      SELECT p.status,p.service_start_date,p.service_end_date,${firstRecordedClientServiceDate()} AS first_visit_date
      FROM public.patients p WHERE p.id=${data.patientId}::uuid AND p.agency_id=${actor.agencyId}::uuid FOR UPDATE OF p`
    if (!patient) throw new BranchError('Client not found or not authorized.')
    const oldEnd = patient.service_end_date ? databaseDate(patient.service_end_date) : null
    const closing = clientStatusNeedsReason(data.status)
    const endDate = closing ? data.endDate! : oldEnd
    const plan = await lockedClientStatusSchedule(data.patientId, actor.agencyId)
    if (data.requestId) {
      const [existing] = await sql<ClientStatusScheduleRow[]>`SELECT id,agency_id,patient_id,requested_by,request_id,target_status,end_date,time_zone,effective_at,state,result_code
        FROM public.patient_status_schedules WHERE request_id=${data.requestId}::uuid AND patient_id=${data.patientId}::uuid AND agency_id=${actor.agencyId}::uuid LIMIT 1`
      if (existing) {
        if (existing.requested_by !== actor.id || existing.state === 'cancelled') throw new BranchError('This scheduled request was replaced or cancelled. Reopen the status editor.')
        return { status: patient.status, changed: false, serviceEndDate: oldEnd, scheduled: plan?.state === 'pending', pendingChange: statusScheduleData(plan) }
      }
    }
    assertReviewedSchedule(plan, data.expectedScheduleId)
    const startDate = patient.service_start_date || patient.first_visit_date
    if (closing && startDate && endDate! < databaseDate(startDate))
      throw new BranchError('Service end date cannot be before the first service date.')
    if (closing && endDate! > calendarDateInTimeZone(data.timeZone ?? 'UTC')) {
      if (!data.requestId) throw new BranchError('Reload the status editor before scheduling a future change.')
      const [health] = await sql<{ ready: boolean }[]>`SELECT last_seen_at>clock_timestamp()-interval '5 minutes' AS ready
        FROM public.client_status_worker_health WHERE singleton=true LIMIT 1`
      if (!health?.ready) throw new BranchError('Future status changes are unavailable until scheduled-status processing is enabled and healthy in this environment.')
      if (patient.status !== data.expectedStatus) throw new BranchError('Client status changed. Refresh before saving again.')
      if (plan) await cancelLockedStatusSchedule(actor, plan)
      const note = await createClientStatusReason({ agencyId: actor.agencyId, patientId: data.patientId,
        content: `Client status change scheduled from ${clientStatusLabel(patient.status)} to ${clientStatusLabel(data.status)} for ${endDate} (${data.timeZone ?? 'UTC'}). Reason: ${data.reason}` })
      if (note.error || !note.id) throw new Error('Scheduled status note failed')
      const [saved] = await sql<ClientStatusScheduleRow[]>`INSERT INTO public.patient_status_schedules
        (agency_id,patient_id,requested_by,request_id,expected_status,expected_end_date,target_status,end_date,time_zone,reason_note_id)
        VALUES (${actor.agencyId}::uuid,${data.patientId}::uuid,${actor.id}::uuid,${data.requestId}::uuid,
          ${patient.status},${oldEnd}::date,${data.status},${endDate}::date,${data.timeZone ?? 'UTC'},${note.id}::uuid)
        RETURNING id,agency_id,patient_id,requested_by,request_id,target_status,end_date,time_zone,effective_at,state,result_code`
      if (!saved) throw new Error('Scheduled status save failed')
      await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
        VALUES (${actor.agencyId}::uuid,'patient_status_schedules',${saved.id}::uuid,'INSERT',${actor.id}::uuid,
          ${JSON.stringify({ operation: 'schedule_client_status', note_id: note.id, target_status: data.status })}::jsonb)`
      return { status: patient.status, changed: true, serviceEndDate: oldEnd, scheduled: true, pendingChange: statusScheduleData(saved) }
    }
    // A completed request replay is harmless, including when its first response was lost.
    if (patient.status === data.status && endDate === oldEnd) return { status: patient.status, changed: false, serviceEndDate: oldEnd, ...(plan ? { pendingChange: statusScheduleData(plan) } : {}) }
    if (patient.status !== data.expectedStatus) throw new BranchError('Client status changed. Refresh before saving again.')
    if (patient.status === data.status && (data.expectedEndDate === undefined || data.expectedEndDate !== oldEnd))
      throw new BranchError('Service end date changed. Refresh before saving again.')
    if (plan) await cancelLockedStatusSchedule(actor, plan)
    let noteId: string | null = null
    if (closing) {
      const note = await createClientStatusReason({ agencyId: actor.agencyId, patientId: data.patientId,
        content: `${patient.status === data.status ? 'Service end date corrected for ' + clientStatusLabel(data.status) : 'Client status changed from ' + clientStatusLabel(patient.status) + ' to ' + clientStatusLabel(data.status)}. Service End Date: ${endDate}. Reason: ${data.reason}` })
      if (note.error || !note.id) throw new Error('Client status note failed')
      noteId = note.id
    }
    const changed = await sql`UPDATE public.patients SET status=${data.status}, service_end_date=${endDate}::date, updated_at=now()
      WHERE id=${data.patientId}::uuid AND agency_id=${actor.agencyId}::uuid AND status=${patient.status} RETURNING id`
    if (changed.length !== 1) throw new Error('Client status update failed')
    await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES (${actor.agencyId}::uuid,'patients',${data.patientId}::uuid,'UPDATE',${actor.id}::uuid,
        ${JSON.stringify({ operation: 'change_client_status', old_status: patient.status, new_status: data.status, end_date_changed: endDate !== oldEnd, note_id: noteId })}::jsonb)`
    return { status: data.status, changed: true, serviceEndDate: endDate }
  }, false)
}
