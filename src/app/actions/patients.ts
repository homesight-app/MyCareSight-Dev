'use server'

import { revalidatePath, revalidateTag } from 'next/cache'
import { getSession } from '@/lib/auth'
import { withUserContext } from '@/db'
import sql from '@/db'
import * as q from '@/lib/supabase/query'
import type { PatientDocument } from '@/lib/supabase/query/patients'
import {
  patientSkillIdRequirementsSchema,
  type PatientSkillIdRequirementsInput,
} from '@/lib/schemas/skill-catalog'
import { zodErrorToFieldErrors } from '@/lib/validation'
import { careRecipientCreateSchema } from '@/lib/schemas/care-recipient'
import { BranchError, withBranchActor } from '@/lib/repositories/agency-branches'
import { assertAgencyCapability } from '@/lib/feature-access'
import { CACHE_TAG_AGENCY_CLIENT_DETAIL } from '@/lib/cache-tags'

/** The agency comes from fresh membership authorization, never from submitted form data. */
export async function createCareRecipientAction(input: unknown) {
  const parsed = careRecipientCreateSchema.safeParse(input)
  if (!parsed.success) return { success: false as const, fieldErrors: zodErrorToFieldErrors(parsed.error) }
  let patient: Record<string, unknown>
  try {
    patient = await withBranchActor(false, async actor => {
      await assertAgencyCapability(actor.agencyId, 'client_management')
      const data = parsed.data
      const inserted = await q.insertPatient({
        agency_id: actor.agencyId, first_name: data.first_name, last_name: data.last_name,
        date_of_birth: data.date_of_birth || null,
        street_address: data.street_address || '', city: data.city || '', state: data.state || '',
        zip_code: data.zip_code || '', phone_number: data.phone_number?.trim() || '',
        email_address: data.email_address?.trim() || '', emergency_contact_name: data.emergency_contact_name || '',
        emergency_phone: data.emergency_phone?.trim() || '', primary_diagnosis: data.primary_diagnosis || null,
        current_medications: data.current_medications || null, allergies: data.allergies || null,
        gender: data.gender || null, class: data.class || null, status: 'in_progress',
      })
      if (inserted.error || !inserted.data) throw new Error('Client insert failed')
      if (data.street_address) {
        const address = await q.insertPatientAddress({
          patient_id: inserted.data.id, agency_id: actor.agencyId, label: 'Home',
          street_address: data.street_address, city: data.city || '', state: data.state || '',
          zip_code: data.zip_code || '', is_primary: true,
        })
        if (address.error || !address.data) throw new Error('Initial address insert failed')
      }
      const audit = await q.insertAuditLog({
        agency_id: actor.agencyId, table_name: 'patients', record_id: inserted.data.id,
        action: 'CREATE', performed_by_user_id: actor.id, details: { operation: 'create_client' },
      })
      if (audit.error) throw new Error('Client audit failed')
      return inserted.data
    }, false)
  } catch (error) {
    return { success: false as const, error: error instanceof BranchError ? error.message : 'Unable to create client. Refresh before retrying.' }
  }
  try {
    revalidatePath('/pages/agency/clients')
    revalidateTag(CACHE_TAG_AGENCY_CLIENT_DETAIL)
  } catch { /* A cache failure cannot turn a committed insert into a reported failed save. */ }
  return { success: true as const, patient }
}

function revalidateAgencyPatientDetailPath(patientId: string) {
  revalidatePath('/pages/agency/clients')
  revalidatePath(`/pages/agency/clients/${patientId}`)
}

export async function updatePatientDocumentsAction(
  patientId: string,
  documents: PatientDocument[]
): Promise<{ error: string | null }> {
  void patientId
  void documents
  return { error: 'Use the document upload or delete action.' }
}

/** Fetch names for a set of patient IDs — used by client components that display visit schedules. */
export async function getPatientNamesByIdsAction(
  ids: string[]
): Promise<{ id: string; first_name: string | null; last_name: string | null }[]> {
  if (!ids.length) return []
  const session = await getSession()
  if (!session) return []
  return withUserContext(session.user.id, session.profile?.role ?? '', session.profile?.agency_id ?? null, () =>
    sql<{ id: string; first_name: string | null; last_name: string | null }[]>`
      SELECT id, first_name, last_name FROM patients WHERE id = ANY(${ids}::uuid[])
    `
  )
}

/** Fetch all patients for the viewer's agency — used by client components for tag autocomplete. */
export async function getAgencyPatientNamesAction(): Promise<
  { id: string; first_name: string; last_name: string }[]
> {
  const session = await getSession()
  if (!session) return []
  const agencyId = session.profile?.agency_id ?? null
  if (!agencyId) return []
  return withUserContext(session.user.id, session.profile?.role ?? '', agencyId, () =>
    sql<{ id: string; first_name: string; last_name: string }[]>`
      SELECT id, first_name, last_name FROM patients
      WHERE agency_id = ${agencyId}
      ORDER BY last_name ASC
    `
  )
}

export async function upsertPatientCaregiverRequirementsAction(
  input: PatientSkillIdRequirementsInput
): Promise<{ success: boolean; error?: string; fieldErrors?: Record<string, string[]> }> {
  const session = await getSession()
  if (!session) return { success: false, error: 'You must be logged in to update caregiver requirements' }

  const parsed = patientSkillIdRequirementsSchema.safeParse(input)
  if (!parsed.success) {
    return { success: false, fieldErrors: zodErrorToFieldErrors(parsed.error) }
  }
  const { patientId, requiredSkillIds, preferredSkillIds } = parsed.data

  try {
    return await withUserContext(session.user.id, session.profile.role ?? '', session.profile.agency_id ?? null, async () => {
      const { error } = await q.upsertCaregiverRequirements(patientId, requiredSkillIds, preferredSkillIds)
      if (error) throw new Error(error.message ?? 'Failed to save caregiver requirements')

      const { error: auditErr } = await q.insertAuditLog({
        table_name: 'patient_skill_requirements',
        record_id: patientId,
        action: 'UPDATE',
        performed_by_user_id: session.user.id,
        details: {
          fields: ['patient_skill_requirement_items'],
          required_skill_count: requiredSkillIds.length,
          preferred_skill_count: preferredSkillIds.length,
        },
      })
      if (auditErr) throw new Error('Caregiver skill audit write failed')

      revalidateAgencyPatientDetailPath(patientId)
      return { success: true }
    })
  } catch {
    return { success: false, error: 'Unable to save caregiver requirements.' }
  }
}
