import 'server-only'
import sql from '@/db'
import { withBranchActor, BranchError } from './agency-branches'
import { assertAgencyCapability } from '@/lib/feature-access'
import { clientStatusChangeSchema } from '@/lib/schemas/client-status'
import { clientStatusLabel, clientStatusNeedsReason, type ClientStatus } from '@/lib/client-status'
import { createClientStatusReason } from './internal-note-writes'
import { firstRecordedClientServiceDate } from './client-service-dates'
import { databaseDate } from '@/lib/database-date-contract'
import type { ClientStatusSaveResult } from '@/lib/client-status'
import { reportDatabaseDiagnostic } from '@/lib/observability/database-diagnostics'
import { isCompletePatientAddress } from '@/lib/schemas/patient-address'

/** No write retries: the row lock, note and both audit events share the actor transaction. */
export async function changeClientStatus(input: unknown): Promise<ClientStatusSaveResult> {
  const parsed = clientStatusChangeSchema.safeParse(input)
  if (!parsed.success) throw new BranchError('Invalid client status change.')
  const data = parsed.data
  if (data.requestId) throw new BranchError('Status changes now apply when saved. Refresh the page and review the status and date before saving.')
  let stage: Parameters<typeof reportDatabaseDiagnostic>[0] = 'client-status-context'
  try { return await withBranchActor(false, async actor => {
    stage = 'client-status-capability'
    await assertAgencyCapability(actor.agencyId, 'client_management')
    stage = 'client-status-read'
    const [patient] = await sql<{ status: ClientStatus; service_start_date: string | null; service_end_date: string | null; first_visit_date: string | null }[]>`
      SELECT p.status,p.service_start_date,p.service_end_date,${firstRecordedClientServiceDate()} AS first_visit_date
      FROM public.patients p WHERE p.id=${data.patientId}::uuid AND p.agency_id=${actor.agencyId}::uuid FOR UPDATE OF p`
    if (!patient) throw new BranchError('Client not found or not authorized.')
    const oldEnd = patient.service_end_date ? databaseDate(patient.service_end_date) : null
    const closing = clientStatusNeedsReason(data.status)
    const reactivating = data.status === 'active' && clientStatusNeedsReason(patient.status)
    const endDate = closing ? data.endDate! : reactivating ? null : oldEnd
    const startDate = patient.service_start_date || patient.first_visit_date
    if (closing && startDate && endDate! < databaseDate(startDate))
      throw new BranchError('Service end date cannot be before the first service date.')
    // A completed request replay is harmless, including when its first response was lost.
    if (patient.status === data.status && endDate === oldEnd) {
      stage = 'client-status-commit'
      return { status: patient.status, changed: false, serviceEndDate: oldEnd }
    }
    if (patient.status !== data.expectedStatus) throw new BranchError('Client status changed. Refresh before saving again.')
    if (data.status === 'active' && patient.status !== 'active') {
      const [primary] = await sql`SELECT label,street_address,city,state,zip_code,is_primary
        FROM public.patient_addresses WHERE agency_id=${actor.agencyId}::uuid
          AND patient_id=${data.patientId}::uuid AND is_primary LIMIT 1`
      if (!isCompletePatientAddress(primary)) {
        throw new BranchError('Add or complete a primary address in the client Overview before activating this client.')
      }
    }
    if (patient.status === data.status && (data.expectedEndDate === undefined || data.expectedEndDate !== oldEnd))
      throw new BranchError('Service end date changed. Refresh before saving again.')
    let noteId: string | null = null
    if (closing) {
      stage = 'client-status-note'
      const note = await createClientStatusReason({ agencyId: actor.agencyId, patientId: data.patientId,
        content: `${patient.status === data.status ? 'Service end date corrected for ' + clientStatusLabel(data.status) : 'Client status changed from ' + clientStatusLabel(patient.status) + ' to ' + clientStatusLabel(data.status)}. Service End Date: ${endDate}. Reason: ${data.reason}` })
      if (note.error || !note.id) throw new Error('Client status note failed')
      noteId = note.id
    }
    stage = 'client-status-update'
    const changed = await sql`UPDATE public.patients SET status=${data.status}, service_end_date=${endDate}::date, updated_at=now()
      WHERE id=${data.patientId}::uuid AND agency_id=${actor.agencyId}::uuid AND status=${patient.status} RETURNING id`
    if (changed.length !== 1) throw new Error('Client status update failed')
    stage = 'client-status-audit'
    await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES (${actor.agencyId}::uuid,'patients',${data.patientId}::uuid,'UPDATE',${actor.id}::uuid,
        ${JSON.stringify({ operation: 'change_client_status', old_status: patient.status, new_status: data.status, end_date_changed: endDate !== oldEnd, note_id: noteId })}::jsonb)`
    stage = 'client-status-commit'
    return { status: data.status, changed: true, serviceEndDate: endDate }
  }, false) } catch (error) {
    if (!(error instanceof BranchError)) reportDatabaseDiagnostic(stage,'failed',error)
    throw error
  }
}
