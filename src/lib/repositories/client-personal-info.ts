import 'server-only'
import sql from '@/db'
import { BranchError, withBranchActor, saveRecordAttributesWithBranch } from '@/lib/repositories/agency-branches'
import { assertAgencyCapability } from '@/lib/feature-access'
import type { ClientPersonalInfoData } from '@/lib/schemas/client-personal-info'

export async function saveClientPersonalInfo(patientId: string, data: ClientPersonalInfoData) {
  const write = async (actor: { id: string; agencyId: string }) => {
    const changed = await sql`UPDATE public.patients SET first_name = ${data.first_name}, last_name = ${data.last_name},
      gender = ${data.gender || null}, date_of_birth = ${data.date_of_birth || null},
      phone_number = CASE WHEN ${data.phone_number !== undefined} THEN ${data.phone_number?.trim() || null} ELSE phone_number END,
      email_address = CASE WHEN ${data.email_address !== undefined} THEN ${data.email_address?.trim() || null} ELSE email_address END,
      initial_assessment_date = CASE WHEN ${data.initial_assessment_date !== undefined} THEN ${data.initial_assessment_date || null}::date ELSE initial_assessment_date END,
      service_start_date = CASE WHEN ${data.service_start_date !== undefined} THEN ${data.service_start_date || null}::date ELSE service_start_date END,
      updated_at = now()
      WHERE id = ${patientId}::uuid AND agency_id = ${actor.agencyId}::uuid RETURNING id`
    if (changed.length !== 1) throw new BranchError('Client not found or not authorized.')
    await sql`INSERT INTO public.audit_log(agency_id, table_name, record_id, action, performed_by_user_id, details)
      VALUES (${actor.agencyId}::uuid, 'patients', ${patientId}::uuid, 'UPDATE', ${actor.id}::uuid,
        '{"operation":"update_personal_info"}'::jsonb)`
  }
  if (data.branchId !== undefined) return saveRecordAttributesWithBranch('client', patientId, data.branchId, write)
  return withBranchActor(false, async actor => {
    await assertAgencyCapability(actor.agencyId, 'client_management')
    return write(actor)
  }, false)
}
