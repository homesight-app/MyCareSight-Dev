'use server'

import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { getSession } from '@/lib/auth'
import { requirePlatformStaffOrAgencyRole } from '@/lib/permissions'
import * as q from '@/lib/supabase/query'
import { sendOnboardingLinkEmail } from '@/lib/email'
import { formatDate } from '@/lib/format-date'
import { encryptSSNWithMetadata, ssnToLast4 } from '@/lib/ssn-crypto'
import sql from '@/db'
import {withAgencyStaffAccess} from '@/lib/repositories/agency-staff-access'
import {assertPersonEmailAvailable,personEmailConflict,DUPLICATE_PERSON_EMAIL} from '@/lib/repositories/agency-person-email'
import {agencyPersonContactCreateSchema} from '@/lib/schemas/agency-person'

const keyStaffEntrySchema = z.object({
  full_legal_name: z.string().optional(),
  telephone: z.string().optional(),
  email: z.string().optional(),
})

const memberOwnerEntrySchema = z.object({
  full_legal_name: z.string().optional(),
  telephone: z.string().optional(),
  email: z.string().optional(),
})

const onboardingFormSchema = z.object({
  name: z.string().min(1, 'Agency name is required'),
  dba_name: z.string().optional(),
  hours_of_operation: z.string().optional(),
  date_of_formation: z.string().optional(),
  npi: z.string().optional(),
  tax_id: z.string().optional(),
  fax_number: z.string().optional(),
  website: z.string().optional(),
  phone_number: z.string().optional(),
  email: z.string().optional(),
  region_service_area: z.string().optional(),
  is_on_call: z.boolean().optional(),
  previously_licensed: z.boolean().optional(),
  prev_license_closed_date: z.string().optional(),
  physical_street_address: z.string().min(1, 'Physical street address is required'),
  physical_city: z.string().min(1, 'City is required'),
  physical_state: z.string().min(1, 'State is required'),
  physical_zip_code: z.string().min(1, 'ZIP code is required'),
  same_as_physical: z.boolean().default(true),
  mailing_street_address: z.string().optional(),
  mailing_city: z.string().optional(),
  mailing_state: z.string().optional(),
  mailing_zip_code: z.string().optional(),
  // Legal entity fields (migration 122)
  legal_entity_name: z.string().optional(),
  entity_type: z.string().optional(),
  state_of_incorporation: z.string().optional(),
  date_of_incorporation: z.string().optional(),
  licensed_office_street: z.string().optional(),
  licensed_office_city: z.string().optional(),
  licensed_office_state: z.string().optional(),
  licensed_office_zip: z.string().optional(),
  licensed_same_as_physical: z.boolean().optional(),
  state_specific_data: z.record(z.string(), z.unknown()).optional(),
  key_staff: z.record(z.string(), keyStaffEntrySchema).optional(),
  member_owners: z.array(memberOwnerEntrySchema).optional(),
})

export type OnboardingFormData = z.infer<typeof onboardingFormSchema>

function revalidateAgencyDetailPages(agencyId: string) {
  revalidatePath(`/pages/admin/agencies/${agencyId}`)
  revalidatePath(`/pages/expert/agencies/${agencyId}`)
  revalidatePath(`/pages/agency/people`)
}

export async function generateOnboardingToken(
  agencyId: string,
  options: { expiresInDays?: number; note?: string; recipientEmail?: string }
) {
  const session = await getSession()
  if (!session) return { error: 'Not authenticated', data: null }
  const role = session.profile?.role
  if (role !== 'admin' && role !== 'expert') return { error: 'Forbidden', data: null }

  const expiresInDays = options.expiresInDays ?? 7
  const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString()

  try {
    await q.expireTokensForAgency(agencyId)

    const { data: token, error: tokenError } = await q.insertOnboardingToken({
      agency_id: agencyId,
      created_by: session.user.id,
      expires_at: expiresAt,
      note: options.note?.trim() || null,
    })
    if (tokenError || !token) return { error: tokenError?.message ?? 'Failed to create token', data: null }

    await sql`UPDATE agencies SET onboarding_status = 'link_sent' WHERE id = ${agencyId}`

    if (options.recipientEmail?.trim()) {
      const [agencyData] = await sql<{ name: string }[]>`SELECT name FROM agencies WHERE id = ${agencyId} LIMIT 1`
      const link = `${process.env.NEXT_PUBLIC_APP_URL}/pages/onboarding/${token.token}`
      const expiresAtFormatted = formatDate(expiresAt, { month: 'long', day: 'numeric', year: 'numeric' })
      await sendOnboardingLinkEmail({
        to: options.recipientEmail.trim(),
        agencyName: agencyData?.name ?? 'Your Agency',
        link,
        expiresAt: expiresAtFormatted,
        note: options.note?.trim(),
      })
    }

    revalidateAgencyDetailPages(agencyId)
    return { error: null, data: token }
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : 'Failed to generate token', data: null }
  }
}

export async function revokeOnboardingToken(agencyId: string) {
  const session = await getSession()
  if (!session) return { error: 'Not authenticated', data: null }
  const role = session.profile?.role
  if (role !== 'admin' && role !== 'expert') return { error: 'Forbidden', data: null }

  try {
    await q.expireTokensForAgency(agencyId)
    revalidateAgencyDetailPages(agencyId)
    return { error: null, data: { success: true } }
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : 'Failed to revoke token', data: null }
  }
}

export async function submitOnboardingForm(tokenValue: string, formData: OnboardingFormData) {
  const parsed = onboardingFormSchema.safeParse(formData)
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid form data', data: null }
  const data = parsed.data

  try {
    const { data: token, error: tokenError } = await q.getOnboardingTokenByValue(tokenValue)
    if (tokenError || !token) return { error: 'Invalid or expired link', data: null }
    if (new Date(token.expires_at) <= new Date()) return { error: 'This link has expired', data: null }

    const agencyId = token.agency_id

    const isComplete = !!(
      data.physical_street_address &&
      data.physical_city &&
      data.physical_state &&
      data.physical_zip_code &&
      data.npi &&
      data.tax_id
    )

    const agencyPayload: Record<string, unknown> = {
      name: data.name.trim(),
      dba_name: data.dba_name?.trim() || null,
      hours_of_operation: data.hours_of_operation?.trim() || null,
      date_of_formation: data.date_of_formation || null,
      npi: data.npi?.trim() || null,
      tax_id: data.tax_id?.trim() || null,
      fax_number: data.fax_number?.trim() || null,
      website: data.website?.trim() || null,
      phone_number: data.phone_number?.trim() || null,
      email: data.email?.trim() || null,
      region_service_area: data.region_service_area?.trim() || null,
      is_on_call: data.is_on_call ?? null,
      previously_licensed: data.previously_licensed ?? null,
      prev_license_closed_date: data.prev_license_closed_date || null,
      physical_street_address: data.physical_street_address.trim(),
      physical_city: data.physical_city.trim(),
      physical_state: data.physical_state.trim(),
      physical_zip_code: data.physical_zip_code.trim(),
      same_as_physical: data.same_as_physical ?? true,
      mailing_street_address: data.mailing_street_address?.trim() || null,
      mailing_city: data.mailing_city?.trim() || null,
      mailing_state: data.mailing_state?.trim() || null,
      mailing_zip_code: data.mailing_zip_code?.trim() || null,
      legal_entity_name: data.legal_entity_name?.trim() || null,
      entity_type: data.entity_type?.trim() || null,
      state_of_incorporation: data.state_of_incorporation?.trim().toUpperCase() || null,
      date_of_incorporation: data.date_of_incorporation || null,
      licensed_office_street: data.licensed_office_street?.trim() || null,
      licensed_office_city: data.licensed_office_city?.trim() || null,
      licensed_office_state: data.licensed_office_state?.trim().toUpperCase() || null,
      licensed_office_zip: data.licensed_office_zip?.trim() || null,
      licensed_same_as_physical: data.licensed_same_as_physical ?? false,
      state_specific_data: data.state_specific_data ?? {},
      onboarding_status: isComplete ? 'completed' : 'partial',
      updated_at: new Date().toISOString(),
    }

    await sql`UPDATE agencies SET ${sql(agencyPayload)} WHERE id = ${agencyId}`

    // Existing email identities may occupy several officer role slots.
    if (data.key_staff) {
      for (const [role, staffData] of Object.entries(data.key_staff)) {
        const hasAnyData = staffData.full_legal_name?.trim() || staffData.telephone?.trim() || staffData.email?.trim()
        if (!hasAnyData) continue
        const saved=await q.upsertKeyStaffMember(agencyId, role, {
          full_legal_name: staffData.full_legal_name?.trim() || null,
          telephone: staffData.telephone?.trim() || null,
          email: staffData.email?.trim() || null,
        })
        if(saved.error) return {error:personEmailConflict(saved.error)?DUPLICATE_PERSON_EMAIL:'Unable to save an agency person. Review the existing person record.',data:null}
      }
    }

    // Insert member/owner rows (multiple allowed — deactivate old ones first, then insert fresh)
    if (data.member_owners && data.member_owners.length > 0) {
      await sql`
        WITH previous AS (SELECT id,ARRAY(SELECT DISTINCT r FROM unnest(officer_roles||ARRAY[officer_role]) r
          WHERE r<>'member_owner' AND r<>'') AS remaining FROM agency_key_staff
          WHERE agency_id=${agencyId} AND status='active' AND (officer_role='member_owner' OR 'member_owner'=ANY(officer_roles)))
        UPDATE agency_key_staff s SET status=CASE WHEN cardinality(p.remaining)>0 THEN 'active' ELSE 'inactive' END,
          officer_roles=CASE WHEN cardinality(p.remaining)>0 THEN p.remaining ELSE ARRAY['member_owner'] END,
          officer_role=coalesce(p.remaining[1],'member_owner'),updated_at=now() FROM previous p WHERE s.id=p.id
      `

      for (const owner of data.member_owners) {
        const hasAnyData = owner.full_legal_name?.trim() || owner.telephone?.trim() || owner.email?.trim()
        if (!hasAnyData) continue
        const saveOwner=owner.email?.trim()?q.upsertKeyStaffMember:q.insertKeyStaffMember
        const saved=await saveOwner(agencyId, 'member_owner', {
          full_legal_name: owner.full_legal_name?.trim() || null,
          telephone: owner.telephone?.trim() || null,
          email: owner.email?.trim() || null,
        })
        if(saved.error) return {error:personEmailConflict(saved.error)?DUPLICATE_PERSON_EMAIL:'Unable to save an agency owner. Review the existing person record.',data:null}
      }
    }

    await q.incrementTokenUseCount(token.id, token.use_count)

    return { error: null, data: { success: true, agencyId } }
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : 'Failed to submit form', data: null }
  }
}

export async function saveKeyStaffAdmin(
  agencyId: string,
  officerRole: string,
  payload: {
    full_legal_name?: string
    telephone?: string
    email?: string
    date_of_birth?: string
    ssn?: string
    home_address_street?: string
    home_address_city?: string
    home_address_state?: string
    home_address_zip?: string
    date_of_hire?: string
    is_licensed?: boolean
    license_type?: string
    ownership_percentage?: string
    professional_license_number?: string
    employment_type?: string
  },
  existingPersonId?: string,
): Promise<{error: string | null; data: q.AgencyKeyStaff | null; notice?: string}> {
  const { error: authErr, session } = await requirePlatformStaffOrAgencyRole(agencyId)
  if (authErr || !session) return { error: authErr ?? 'Forbidden', data: null }
  if (session.profile?.role !== 'admin' && session.profile?.role !== 'company_owner') {
    return { error: 'Forbidden', data: null }
  }
  if (!agencyPersonContactCreateSchema.shape.officer_roles.element.safeParse(officerRole).success
    || (existingPersonId !== undefined && !z.uuid().safeParse(existingPersonId).success)) {
    return { error: 'Invalid person or officer role.', data: null }
  }

  try {
    return await withAgencyStaffAccess(agencyId, async (actor) => {
      if (actor.role !== 'admin' && actor.role !== 'company_owner') throw new Error('Forbidden')
      const existing = await q.findKeyStaffForRole(agencyId, officerRole, payload.email)
      const recordId = existing?.id ?? randomUUID()
      if (existingPersonId && existingPersonId !== existing?.id) {
        return { error: 'Person changed. Refresh before saving.', data: null }
      }
      const clean: Record<string, unknown> = {
        full_legal_name: payload.full_legal_name?.trim() || null,
        telephone: payload.telephone?.trim() || null,
        email: payload.email?.trim() || null,
        date_of_birth: payload.date_of_birth || null,
        home_address_street: payload.home_address_street?.trim() || null,
        home_address_city: payload.home_address_city?.trim() || null,
        home_address_state: payload.home_address_state?.trim() || null,
        home_address_zip: payload.home_address_zip?.trim() || null,
        date_of_hire: payload.date_of_hire || null,
        is_licensed: payload.is_licensed ?? null,
        license_type: payload.license_type?.trim() || null,
        ownership_percentage: payload.ownership_percentage?.trim() || null,
        professional_license_number: payload.professional_license_number?.trim() || null,
        employment_type: payload.employment_type?.trim() || null,
      }

      const rawSsn = payload.ssn?.replace(/\D/g, '')
      if (rawSsn && rawSsn.length !== 9) return { error: 'Enter a valid 9-digit SSN', data: null }
      if (rawSsn && (!existing || existingPersonId)) {
        const encrypted = await encryptSSNWithMetadata(rawSsn, {
          agencyId,
          recordId,
          field: 'key_staff_ssn',
        })
        clean.ssn_encrypted = encrypted.ciphertext
        clean.ssn_last4 = ssnToLast4(rawSsn)
        clean.ssn_key_id = encrypted.keyId
      }

      const { data, error, personDetailsPreserved } = await q.upsertKeyStaffMember(
        agencyId, officerRole, clean, recordId, existingPersonId ? 'edit-person' : 'assign-role',
      )
      if (error) return { error: error.message, data: null }

      const audit = await q.insertAuditLog({
        agency_id: agencyId,
        table_name: 'agency_key_staff',
        record_id: data?.id ?? null,
        action: personDetailsPreserved ? 'ADD_OFFICER_ROLE' : existing ? 'UPDATE_KEY_STAFF' : 'CREATE_KEY_STAFF',
        performed_by_user_id: actor.id,
        details: { officer_role: officerRole, changed_fields: personDetailsPreserved
          ? ['officer_roles'] : Object.keys(clean).filter(key => !key.startsWith('ssn_')) },
      })
      if (audit.error) throw new Error('Unable to record person changes. Try again.')

      revalidateAgencyDetailPages(agencyId)
      return { error: null, data, notice: personDetailsPreserved
        ? 'Role added to the existing person. Their personal and licensing details were retained. Edit the person to change those details.'
        : undefined }
    })
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : 'Failed to save key staff', data: null }
  }
}

export async function removeKeyStaff(agencyId: string, staffId: string, officerRole?:'member_owner') {
  try {
    return await withAgencyStaffAccess(agencyId, async (actor) => {

      try {
        if(officerRole==='member_owner') {
          const removed=await sql`WITH previous AS(SELECT id,ARRAY(SELECT DISTINCT r FROM unnest(officer_roles||ARRAY[officer_role]) r
            WHERE r<>'member_owner' AND r<>'') remaining FROM public.agency_key_staff WHERE id=${staffId}::uuid
              AND agency_id=${agencyId}::uuid AND status='active' AND (officer_role='member_owner' OR 'member_owner'=ANY(officer_roles)) FOR UPDATE)
            UPDATE public.agency_key_staff s SET officer_roles=CASE WHEN cardinality(p.remaining)>0 THEN p.remaining ELSE ARRAY['member_owner'] END,
              officer_role=coalesce(p.remaining[1],'member_owner'),status=CASE WHEN cardinality(p.remaining)>0 THEN 'active' ELSE 'inactive' END,
              updated_at=now() FROM previous p WHERE s.id=p.id RETURNING s.id`
          if(removed.length!==1) return {error:'Agency owner not found.',data:null}
        } else {
          if(officerRole!==undefined) return {error:'Invalid officer role.',data:null}
          const { error } = await q.deactivateKeyStaffById(staffId, agencyId)
          if (error) return { error: error.message, data: null }
        }

        const audit = await q.insertAuditLog({
          agency_id: agencyId,
          table_name: 'agency_key_staff',
          record_id: staffId,
          action: officerRole?'REMOVE_OFFICER_ROLE':'DEACTIVATE_KEY_STAFF',
          performed_by_user_id: actor.id,
          details: officerRole?{officer_role:officerRole}:{},
        })

        if (audit.error) throw new Error('Audit write failed')

        revalidateAgencyDetailPages(agencyId)
        return { error: null, data: { success: true } }
      } catch {
        throw new Error('Agency person update failed')
      }
    })
  } catch {
    return { error: 'Unable to change this agency person.', data: null }
  }
}

export async function updateMemberOwner(
  staffId: string,
  agencyId: string,
  payload: {
    full_legal_name?: string
    telephone?: string
    email?: string
    ownership_percentage?: string
    date_of_birth?: string
    ssn?: string
    home_address_street?: string
    home_address_city?: string
    home_address_state?: string
    home_address_zip?: string
  }
) {
  try {
    return await withAgencyStaffAccess(agencyId, async (actor) => {

      if (actor.role !== 'admin' && actor.role !== 'company_owner') {
        return { error: 'Forbidden', data: null }
      }

      try {
        const clean: Record<string, unknown> = {
          full_legal_name: payload.full_legal_name?.trim() || null,
          telephone: payload.telephone?.trim() || null,
          email: payload.email?.trim() || null,
          ownership_percentage: payload.ownership_percentage?.trim() || null,
          date_of_birth: payload.date_of_birth || null,
          home_address_street: payload.home_address_street?.trim() || null,
          home_address_city: payload.home_address_city?.trim() || null,
          home_address_state: payload.home_address_state?.trim() || null,
          home_address_zip: payload.home_address_zip?.trim() || null,
        }

        const rawSsn = payload.ssn?.replace(/\D/g, '')
        if (rawSsn && rawSsn.length !== 9)
          return { error: 'Enter a valid 9-digit SSN', data: null }
        if (rawSsn) {
          const encrypted = await encryptSSNWithMetadata(rawSsn, {
            agencyId,
            recordId: staffId,
            field: 'key_staff_ssn',
          })
          clean.ssn_encrypted = encrypted.ciphertext
          clean.ssn_last4 = ssnToLast4(rawSsn)
          clean.ssn_key_id = encrypted.keyId
        }

        const { data, error } = await q.updateKeyStaffById(
          staffId,
          clean,
          agencyId
        )
        if (error) return { error: error.message, data: null }

        const audit = await q.insertAuditLog({
          agency_id: agencyId,
          table_name: 'agency_key_staff',
          record_id: staffId,
          action: 'UPDATE_KEY_STAFF',
          performed_by_user_id: actor.id,
          details: {
            changed_fields: Object.keys(payload).filter((k) => k !== 'ssn'),
          },
        })

        if (audit.error) throw new Error('Audit write failed')

        revalidateAgencyDetailPages(agencyId)
        return { error: null, data }
      } catch {
        throw new Error('Agency person update failed')
      }
    })
  } catch {
    return { error: 'Unable to change this agency person.', data: null }
  }
}

export async function addMemberOwner(
  agencyId: string,
  payload: {
    full_legal_name?: string
    telephone?: string
    email?: string
    ownership_percentage?: string
    date_of_birth?: string
    ssn?: string
    home_address_street?: string
    home_address_city?: string
    home_address_state?: string
    home_address_zip?: string
  }
) {
  const { error: authErr, session } = await requirePlatformStaffOrAgencyRole(agencyId)
  if (authErr || !session) return { error: authErr ?? 'Forbidden', data: null }
  if (session.profile?.role !== 'admin' && session.profile?.role !== 'company_owner') {
    return { error: 'Forbidden', data: null }
  }

  try {
    const recordId = randomUUID()
    const clean: Record<string, unknown> = {
      id: recordId,
      full_legal_name: payload.full_legal_name?.trim() || null,
      telephone: payload.telephone?.trim() || null,
      email: payload.email?.trim() || null,
      ownership_percentage: payload.ownership_percentage?.trim() || null,
      date_of_birth: payload.date_of_birth || null,
      home_address_street: payload.home_address_street?.trim() || null,
      home_address_city: payload.home_address_city?.trim() || null,
      home_address_state: payload.home_address_state?.trim() || null,
      home_address_zip: payload.home_address_zip?.trim() || null,
    }

    const rawSsn = payload.ssn?.replace(/\D/g, '')
    if (rawSsn && rawSsn.length !== 9) return { error: 'Enter a valid 9-digit SSN', data: null }
    if (rawSsn) {
      const encrypted = await encryptSSNWithMetadata(rawSsn, {
        agencyId,
        recordId,
        field: 'key_staff_ssn',
      })
      clean.ssn_encrypted = encrypted.ciphertext
      clean.ssn_last4 = ssnToLast4(rawSsn)
      clean.ssn_key_id = encrypted.keyId
    }

    const { data, error } = await q.insertKeyStaffMember(agencyId, 'member_owner', clean)
    if (error) return { error: error.message, data: null }

    await q.insertAuditLog({
      agency_id: agencyId,
      table_name: 'agency_key_staff',
      record_id: data?.id ?? null,
      action: 'CREATE_MEMBER_OWNER',
      performed_by_user_id: session.user.id,
      details: { changed_fields: Object.keys(clean).filter(key => !key.startsWith('ssn_')) },
    })

    revalidateAgencyDetailPages(agencyId)
    return { error: null, data }
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : 'Failed to add member/owner', data: null }
  }
}

export async function updateKeyStaffById(
  agencyId: string,
  staffId: string,
  data: {
    full_legal_name?: string
    telephone?: string
    email?: string
    officer_role?: string
    officer_roles?: string[]
  }
): Promise<{ error: string | null }> {
  try {
    return await withAgencyStaffAccess(agencyId, async (actor) => {

      const allowed = new Set([
        'full_legal_name',
        'telephone',
        'email',
        'officer_role',
        'officer_roles',
      ])
      if (Object.keys(data).some((key) => !allowed.has(key)))
        return { error: 'Invalid person fields.' }
      try {
        const changed = await sql`
      UPDATE agency_key_staff
      SET ${sql({ ...data, updated_at: new Date().toISOString() })}
      WHERE id = ${staffId} AND agency_id = ${agencyId} RETURNING id
    `
        if (changed.length !== 1) return { error: 'Agency person not found.' }
      } catch (err: unknown) {
        return {
          error:
            err instanceof Error ? err.message : 'Failed to update key staff',
        }
      }

      const changedFields = Object.keys(data).filter(
        (k) => data[k as keyof typeof data] !== undefined
      )
      const audit = await q.insertAuditLog({
        agency_id: agencyId,
        table_name: 'agency_key_staff',
        record_id: staffId,
        action: 'UPDATE_KEY_STAFF',
        performed_by_user_id: actor.id,
        details: { changed_fields: changedFields },
      })

      if (audit.error) throw new Error('Audit write failed')

      revalidateAgencyDetailPages(agencyId)
      return { error: null }
    })
  } catch {
    return { error: 'Unable to change this agency person.' }
  }
}

export async function addKeyStaffWithRoles(
  agencyId: string,
  payload: {
    officer_roles: string[]
    full_legal_name?: string
    telephone?: string
    email?: string
    ownership_percentage?: string
    user_profile_id?: string
  }
): Promise<{ error: string | null; data: { id: string } | null }> {
  const parsed=agencyPersonContactCreateSchema.safeParse(payload)
  if(!parsed.success) return {error:parsed.error.issues[0]?.message??'Check person details.',data:null}
  payload=parsed.data
  try {
    return await withAgencyStaffAccess(agencyId, async (actor) => {

      if (!payload.officer_roles.length)
        return { error: 'At least one officer role is required', data: null }

      try {
        if (payload.user_profile_id) {
          const [account] =
            await sql`SELECT id FROM public.user_profiles WHERE id=${payload.user_profile_id}::uuid
        AND agency_id=${agencyId}::uuid AND role IN ('company_owner','care_coordinator','staff_member')`
          if (!account)
            return {
              error: 'The account does not belong to this agency.',
              data: null,
            }
        }
        await assertPersonEmailAvailable(agencyId,payload.email,null,payload.user_profile_id)
        const primaryRole = payload.officer_roles[0]
        const [inserted] = await sql<{ id: string }[]>`
      INSERT INTO agency_key_staff
        (agency_id, officer_role, officer_roles, full_legal_name, telephone, email, ownership_percentage, user_profile_id)
      VALUES
        (${agencyId}, ${primaryRole}, ${payload.officer_roles}, ${payload.full_legal_name?.trim() ?? null},
         ${payload.telephone?.trim() ?? null}, ${payload.email?.trim() ?? null},
         ${payload.ownership_percentage?.trim() ?? null}, ${payload.user_profile_id ?? null})
      RETURNING id
    `

        const audit = await q.insertAuditLog({
          agency_id: agencyId,
          table_name: 'agency_key_staff',
          record_id: inserted?.id ?? null,
          action: 'CREATE_KEY_STAFF',
          performed_by_user_id: actor.id,
          details: { officer_roles: payload.officer_roles },
        })

        if (audit.error) throw new Error('Audit write failed')

        revalidateAgencyDetailPages(agencyId)
        return { error: null, data: inserted ? { id: inserted.id } : null }
      } catch (error) {
        if(personEmailConflict(error)) throw error
        throw new Error('Agency person update failed')
      }
    })
  } catch (error) {
    if(personEmailConflict(error)) return {error:DUPLICATE_PERSON_EMAIL,data:null}
    return { error: 'Unable to change this agency person.', data: null }
  }
}
