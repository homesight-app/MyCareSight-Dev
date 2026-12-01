import 'server-only'
import sql from '@/db'
import { withBranchActor, BranchError } from './agency-branches'
import { assertAgencyCapability } from '@/lib/feature-access'
import { clientStatusChangeSchema } from '@/lib/schemas/client-status'
import { clientStatusLabel, clientStatusNeedsReason, type ClientStatus } from '@/lib/client-status'
import { createClientStatusReason } from './internal-note-writes'

/** No write retries: the row lock, note and both audit events share the actor transaction. */
export async function changeClientStatus(input: unknown) {
  const parsed = clientStatusChangeSchema.safeParse(input)
  if (!parsed.success) throw new BranchError('Invalid client status change.')
  const data = parsed.data
  return withBranchActor(false, async actor => {
    await assertAgencyCapability(actor.agencyId, 'client_management')
    const [patient] = await sql<{ status: ClientStatus }[]>`SELECT status FROM public.patients
      WHERE id=${data.patientId}::uuid AND agency_id=${actor.agencyId}::uuid FOR UPDATE`
    if (!patient) throw new BranchError('Client not found or not authorized.')
    // A completed request replay is harmless, including when its first response was lost.
    if (patient.status === data.status) return { status: patient.status, changed: false }
    if (patient.status !== data.expectedStatus) throw new BranchError('Client status changed. Refresh before saving again.')
    let noteId: string | null = null
    if (clientStatusNeedsReason(data.status)) {
      const note = await createClientStatusReason({ agencyId: actor.agencyId, patientId: data.patientId,
        content: `Client status changed from ${clientStatusLabel(patient.status)} to ${clientStatusLabel(data.status)}. Reason: ${data.reason}` })
      if (note.error || !note.id) throw new Error('Client status note failed')
      noteId = note.id
    }
    const changed = await sql`UPDATE public.patients SET status=${data.status}, updated_at=now()
      WHERE id=${data.patientId}::uuid AND agency_id=${actor.agencyId}::uuid AND status=${patient.status} RETURNING id`
    if (changed.length !== 1) throw new Error('Client status update failed')
    await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES (${actor.agencyId}::uuid,'patients',${data.patientId}::uuid,'UPDATE',${actor.id}::uuid,
        ${JSON.stringify({ operation: 'change_client_status', old_status: patient.status, new_status: data.status, note_id: noteId })}::jsonb)`
    return { status: data.status, changed: true }
  }, false)
}
