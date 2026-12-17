'use server'

import { randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { requirePlatformStaffOrAgencyRole } from '@/lib/permissions'
import { sendAccountSetupEmail } from '@/lib/email'
import { getAuthOrigin } from '@/lib/auth/url'
import { createPasswordReset } from '@/lib/repositories/auth-identity'
import { agencyLoginProvisioningSchema } from '@/lib/schemas/agency-login'
import sql, { withActorContext } from '@/db'
import { withAgencyStaffAccess } from '@/lib/repositories/agency-staff-access'
import * as q from '@/lib/supabase/query'
import { getAgencyAllowedCapabilities } from '@/lib/feature-access'
import {provisionAgencyPersonLogin,ContactProvisioningRequiresAdministratorError} from '@/lib/repositories/agency-person-provisioning'
import {personEmailConflict,DUPLICATE_PERSON_EMAIL} from '@/lib/repositories/agency-person-email'

function revalidateAgencyDetailPages(agencyId: string) {
  revalidatePath(`/pages/admin/agencies/${agencyId}`)
  revalidatePath(`/pages/expert/agencies/${agencyId}`)
  revalidatePath(`/pages/agency/people`)
  revalidatePath('/pages/agency/user-management')
}

async function caregiverManagementError(
  agencyId: string,
  session: { profile: { role?: string | null } }
): Promise<string | null> {
  if (session.profile.role === 'admin' || session.profile.role === 'expert') return null
  const allowed = await getAgencyAllowedCapabilities(agencyId)
  return allowed.includes('caregiver_management')
    ? null
    : 'Caregiver Management is not included in your agency plan.'
}

async function updateAgencyAccountStatus(input: {
  agencyId: string
  recordId: string
  tableName: 'agency_admins' | 'care_coordinators' | 'caregiver_members'
  targetUserId: string | null
  expectedProfileRole: 'company_owner' | 'care_coordinator' | 'staff_member'
  oldStatus: string | null
  status: 'active' | 'inactive'
  actor: { user: { id: string }; profile: { role?: string | null } }
  updateRoleRecord: () => Promise<boolean>
}): Promise<{ error: string | null }> {
  if (
    input.status === 'inactive' &&
    input.targetUserId === input.actor.user.id
  ) {
    return { error: 'You cannot deactivate your own account.' }
  }

  try {
    await withActorContext(input.actor.user.id, async () => {
      if (!(await input.updateRoleRecord()))
        throw new Error('ACCOUNT_RECORD_NOT_FOUND')

      if (input.targetUserId) {
        const [profile] = await sql<{ id: string }[]>`
            SELECT id
            FROM public.user_profiles
            WHERE id = ${input.targetUserId}::uuid
              AND agency_id = ${input.agencyId}::uuid
              AND role = ${input.expectedProfileRole}
            FOR UPDATE
          `
        if (!profile) throw new Error('ACCOUNT_PROFILE_NOT_FOUND')

        await sql`
            UPDATE public.user_profiles
            SET is_active = ${input.status === 'active'}, updated_at = NOW()
            WHERE id = ${input.targetUserId}::uuid
          `

        if (input.status === 'inactive') {
          await sql`
              UPDATE public.auth_sessions
              SET revoked_at = COALESCE(revoked_at, NOW()),
                  revoke_reason = COALESCE(revoke_reason, 'account_deactivated')
              WHERE user_id = ${input.targetUserId}::uuid AND revoked_at IS NULL
            `
        }
      }

      await sql`
          INSERT INTO public.audit_log
            (agency_id, table_name, record_id, action, performed_by_user_id, details)
          VALUES
            (${input.agencyId}::uuid, ${input.tableName}, ${input.recordId}::uuid, 'UPDATE_STATUS',
             ${input.actor.user.id}::uuid,
             ${JSON.stringify({ old_status: input.oldStatus, new_status: input.status, sessions_revoked: input.status === 'inactive' && Boolean(input.targetUserId) })}::jsonb)
        `
    })
    return { error: null }
  } catch {
    // The verified agency wrapper owns this transaction. Propagate failure so
    // a changed role row cannot commit without its profile/revocation/audit.
    throw new Error('Unable to update account status.')
  }
}

export async function getAgencyCaregiverDirectory(
  agencyId: string,
  input: import('@/lib/schemas/caregiver-directory').CaregiverDirectoryInput = {},
) {
  try {
    const { readCaregiverDirectory } = await import(
      '@/lib/repositories/caregiver-directory'
    )
    return { data: await readCaregiverDirectory(agencyId, input), error: null }
  } catch {
    return { data: null, error: 'Unable to load caregivers.' }
  }
}

export async function getAgencyUserDirectory(agencyId: string) {
  try {
    return await withAgencyStaffAccess(agencyId, async (actor) => {

      try {
        const canAssignExistingOwner = ['admin', 'expert'].includes(actor.role)
        const canManageCaregivers = !(await caregiverManagementError(
          agencyId,
          { profile: { role: actor.role } }
        ))
        const [admins, availableAdmins, coordinators, caregivers] =
          await Promise.all([
            sql`
        SELECT id, user_id, contact_name, contact_email, contact_phone, status
        FROM public.agency_admins
        WHERE agency_id = ${agencyId}::uuid
 AND (user_id IS NULL OR EXISTS (SELECT 1 FROM public.user_profiles linked WHERE linked.id=agency_admins.user_id AND linked.agency_id=agency_admins.agency_id AND linked.role='company_owner'))
        ORDER BY contact_name NULLS LAST, id
      `,
            canAssignExistingOwner
              ? sql`
            SELECT id, user_id, contact_name, contact_email, contact_phone, status
            FROM public.agency_admins
            WHERE agency_id IS NULL AND user_id IS NOT NULL
            ORDER BY contact_name NULLS LAST, id
          `
              : Promise.resolve([]),
            sql`
        SELECT id, user_id, first_name, last_name, email, status
        FROM public.care_coordinators
        WHERE agency_id = ${agencyId}::uuid
 AND (user_id IS NULL OR EXISTS (SELECT 1 FROM public.user_profiles linked WHERE linked.id=care_coordinators.user_id AND linked.agency_id=care_coordinators.agency_id AND linked.role='care_coordinator'))
        ORDER BY first_name, last_name, id
      `,
            canManageCaregivers
              ? sql`
        SELECT id, user_id, first_name, last_name, email, phone, role, job_title, status
        FROM public.caregiver_members
        WHERE agency_id = ${agencyId}::uuid
        ORDER BY first_name, last_name, id
      `
              : Promise.resolve([]),
          ])
        await sql`
      INSERT INTO public.audit_log (agency_id, table_name, record_id, action, performed_by_user_id, details)
      VALUES (${agencyId}::uuid, 'user_profiles', NULL, 'READ', ${actor.id}::uuid,
        ${JSON.stringify({ operation: 'read_agency_user_directory' })}::jsonb)
    `
        return {
          data: { admins, availableAdmins, coordinators, caregivers },
          error: null,
        }
      } catch {
        return { data: null, error: 'Unable to load agency users.' }
      }
    })
  } catch {
    return {
      data: null,
      error: 'Unable to complete this agency user operation.',
    }
  }
}

async function createUserForAgency(
  agencyId: string,
  role: 'company_owner' | 'care_coordinator' | 'staff_member',
  opts: { firstName: string; lastName: string; email: string; phone?: string }
): Promise<
  | { userId: string; setupEmailSent: boolean; error?: never }
  | { error: string; userId?: never; setupEmailSent?: never }
> {
  const parsed = agencyLoginProvisioningSchema.safeParse(opts)
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? 'Invalid account information.' }
  }
  const { firstName, lastName, email: normalizedEmail, phone } = parsed.data
  const fullName = `${firstName} ${lastName}`.trim()

  const [existingProfile] = await sql<{ id: string }[]>`
    SELECT id FROM user_profiles WHERE lower(email) = ${normalizedEmail} LIMIT 1
  `

  if (existingProfile) {
    return { error: 'An account with this email address already exists.' }
  }

  const userId = randomUUID()

  try {
    await sql`INSERT INTO user_profiles ${sql({
      id: userId,
      email: normalizedEmail,
      role,
      full_name: fullName,
      password_hash: null,
      is_active: true,
      agency_id: agencyId,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })}`
  } catch (err) {
    if(personEmailConflict(err)) return {error:DUPLICATE_PERSON_EMAIL}
    return { error: err instanceof Error ? err.message : 'Failed to create user profile' }
  }

  if (role === 'care_coordinator') {
    try {
      await sql`INSERT INTO care_coordinators ${sql({
        user_id: userId,
        agency_id: agencyId,
        first_name: firstName,
        last_name: lastName,
        email: normalizedEmail,
        status: 'active',
      })}`
    } catch (err) {
      try { await sql`DELETE FROM user_profiles WHERE id = ${userId}` } catch {}
      return { error: `Failed to create coordinator record: ${err instanceof Error ? err.message : 'Unknown'}` }
    }
  } else if (role === 'staff_member') {
    const [adminRow] = await sql<{ id: string }[]>`
      SELECT id FROM agency_admins WHERE agency_id = ${agencyId} AND status = 'active' LIMIT 1
    `
    try {
      await sql`INSERT INTO caregiver_members ${sql({
        user_id: userId,
        company_owner_id: adminRow?.id ?? null,
        agency_id: agencyId,
        first_name: firstName,
        last_name: lastName,
        email: normalizedEmail,
        role: 'Caregiver',
        status: 'active',
        documents: {},
      })}`
    } catch (err) {
      try { await sql`DELETE FROM user_profiles WHERE id = ${userId}` } catch {}
      return { error: `Failed to create caregiver record: ${err instanceof Error ? err.message : 'Unknown'}` }
    }
  } else if (role === 'company_owner') {
    try {
      await sql`INSERT INTO agency_admins ${sql({
        user_id: userId,
        company_owner_id: userId,
        contact_name: fullName,
        contact_email: normalizedEmail,
        contact_phone: phone ?? null,
        status: 'active',
        agency_id: agencyId,
      })}`
    } catch (err) {
      try { await sql`DELETE FROM user_profiles WHERE id = ${userId}` } catch {}
      return { error: `Failed to create admin record: ${err instanceof Error ? err.message : 'Unknown'}` }
    }
    const [agency] = await sql<{ agency_admin_ids: string[] | null }[]>`
      SELECT agency_admin_ids FROM agencies WHERE id = ${agencyId} LIMIT 1
    `
    const adminIds = (agency?.agency_admin_ids as string[] | null) ?? []
    await sql`UPDATE agencies SET agency_admin_ids = ${[...adminIds, userId]}, updated_at = ${new Date().toISOString()} WHERE id = ${agencyId}`
  }

  const setupEmailSent = await sendAccountSetupLink(normalizedEmail, fullName)
  return { userId, setupEmailSent }
}

async function sendAccountSetupLink(email: string, fullName: string): Promise<boolean> {
  try {
    const reset = await createPasswordReset({ email })
    if (!reset) return false
    const setupLink = new URL('/pages/auth/reset-password', getAuthOrigin())
    setupLink.hash = `token=${encodeURIComponent(reset.token)}`
    const result = await sendAccountSetupEmail(reset.email, fullName, setupLink.toString())
    return result.success
  } catch {
    return false
  }
}

// ——— Status toggles ——————————————————————————————————————

export async function updateAgencyAdminStatus(
  agencyId: string,
  adminId: string,
  status: 'active' | 'inactive'
) {
  try {
    return await withAgencyStaffAccess(agencyId, async (actor) => {

      const [current] = await sql<{ status: string; user_id: string | null }[]>`
    SELECT status, user_id FROM agency_admins WHERE id = ${adminId} AND agency_id = ${agencyId} LIMIT 1
  `
      if (!current) return { error: 'Agency administrator not found.' }

      const result = await updateAgencyAccountStatus({
        agencyId,
        recordId: adminId,
        tableName: 'agency_admins',
        targetUserId: current.user_id,
        expectedProfileRole: 'company_owner',
        oldStatus: current.status,
        status,
        actor: {
          user: { id: actor.id },
          profile: { role: actor.role },
        },
        updateRoleRecord: async () => {
          const rows = await sql<{ id: string }[]>`
        UPDATE public.agency_admins
        SET status = ${status}, updated_at = NOW()
        WHERE id = ${adminId}::uuid AND agency_id = ${agencyId}::uuid
        RETURNING id
      `
          return rows.length === 1
        },
      })
      if (result.error) return result
      revalidateAgencyDetailPages(agencyId)
      return { error: null }
    })
  } catch {
    return { error: 'Unable to complete this agency user operation.' }
  }
}

export async function updateCaregiverStatus(
  agencyId: string,
  caregiverId: string,
  status: 'active' | 'inactive'
) {
  try {
    return await withAgencyStaffAccess(agencyId, async (actor) => {

      const capabilityError = await caregiverManagementError(agencyId, {profile:{role:actor.role}})
      if (capabilityError) return { error: capabilityError }

      const [current] = await sql<{ status: string; user_id: string | null }[]>`
    SELECT status, user_id FROM caregiver_members WHERE id = ${caregiverId} AND agency_id = ${agencyId} LIMIT 1
  `
      if (!current) return { error: 'Caregiver not found.' }

      const result = await updateAgencyAccountStatus({
        agencyId,
        recordId: caregiverId,
        tableName: 'caregiver_members',
        targetUserId: current.user_id,
        expectedProfileRole: 'staff_member',
        oldStatus: current.status,
        status,
        actor: {
          user: { id: actor.id },
          profile: { role: actor.role },
        },
        updateRoleRecord: async () => {
          const rows = await sql<{ id: string }[]>`
        UPDATE public.caregiver_members
        SET status = ${status}, updated_at = NOW()
        WHERE id = ${caregiverId}::uuid AND agency_id = ${agencyId}::uuid
        RETURNING id
      `
          return rows.length === 1
        },
      })
      if (result.error) return result
      revalidateAgencyDetailPages(agencyId)
      return { error: null }
    })
  } catch {
    return { error: 'Unable to complete this agency user operation.' }
  }
}

export async function updateCareCoordinatorStatus(
  agencyId: string,
  coordinatorId: string,
  status: 'active' | 'inactive'
) {
  try {
    return await withAgencyStaffAccess(agencyId, async (actor) => {

      const [current] = await sql<{ status: string; user_id: string | null }[]>`
    SELECT status, user_id FROM care_coordinators WHERE id = ${coordinatorId} AND agency_id = ${agencyId} LIMIT 1
  `
      if (!current) return { error: 'Care coordinator not found.' }

      const result = await updateAgencyAccountStatus({
        agencyId,
        recordId: coordinatorId,
        tableName: 'care_coordinators',
        targetUserId: current.user_id,
        expectedProfileRole: 'care_coordinator',
        oldStatus: current.status,
        status,
        actor: {
          user: { id: actor.id },
          profile: { role: actor.role },
        },
        updateRoleRecord: async () => {
          const rows = await sql<{ id: string }[]>`
        UPDATE public.care_coordinators
        SET status = ${status}, updated_at = NOW()
        WHERE id = ${coordinatorId}::uuid AND agency_id = ${agencyId}::uuid
        RETURNING id
      `
          return rows.length === 1
        },
      })
      if (result.error) return result
      revalidateAgencyDetailPages(agencyId)
      return { error: null }
    })
  } catch {
    return { error: 'Unable to complete this agency user operation.' }
  }
}

// ——— Create new users ————————————————————————————————————

export async function addCaregiverForAgency(
  agencyId: string,
  opts: { firstName: string; lastName: string; email: string }
) {
  const { error: authErr, session } = await requirePlatformStaffOrAgencyRole(agencyId)
  if (authErr || !session) return { error: authErr ?? 'Forbidden' }
  const capabilityError = await caregiverManagementError(agencyId, session)
  if (capabilityError) return { error: capabilityError }

  const result = await createUserForAgency(agencyId, 'staff_member', opts)
  if ('error' in result) return { error: result.error }

  await q.insertAuditLog({
    agency_id: agencyId,
    table_name: 'caregiver_members',
    record_id: result.userId,
    action: 'GRANT_SYSTEM_ACCESS',
    performed_by_user_id: session.user.id,
    details: { credential: 'staff_member' },
  })

  revalidateAgencyDetailPages(agencyId)
  if (!result.setupEmailSent) {
    return { error: 'The account was created, but the setup email could not be sent. Ask the user to use Forgot password.' }
  }
  return { error: null }
}

export async function addCareCoordinatorForAgency(
  agencyId: string,
  opts: { firstName: string; lastName: string; email: string }
) {
  const { error: authErr, session } = await requirePlatformStaffOrAgencyRole(agencyId)
  if (authErr || !session) return { error: authErr ?? 'Forbidden' }

  const result = await createUserForAgency(agencyId, 'care_coordinator', opts)
  if ('error' in result) return { error: result.error }

  await q.insertAuditLog({
    agency_id: agencyId,
    table_name: 'care_coordinators',
    record_id: result.userId,
    action: 'GRANT_SYSTEM_ACCESS',
    performed_by_user_id: session.user.id,
    details: { credential: 'care_coordinator' },
  })

  revalidateAgencyDetailPages(agencyId)
  if (!result.setupEmailSent) {
    return { error: 'The account was created, but the setup email could not be sent. Ask the user to use Forgot password.' }
  }
  return { error: null }
}

export async function createAndLinkAgencyAdmin(
  agencyId: string,
  opts: { firstName: string; lastName: string; email: string; phone?: string }
) {
  const { error: authErr, session } = await requirePlatformStaffOrAgencyRole(agencyId)
  if (authErr || !session) return { error: authErr ?? 'Forbidden' }

  const result = await createUserForAgency(agencyId, 'company_owner', opts)
  if ('error' in result) return { error: result.error }

  await q.insertAuditLog({
    agency_id: agencyId,
    table_name: 'agency_admins',
    record_id: result.userId,
    action: 'GRANT_SYSTEM_ACCESS',
    performed_by_user_id: session.user.id,
    details: { credential: 'company_owner' },
  })

  revalidateAgencyDetailPages(agencyId)
  if (!result.setupEmailSent) {
    return { error: 'The account was created, but the setup email could not be sent. Ask the user to use Forgot password.' }
  }
  return { error: null }
}

// ——— Edit existing users ————————————————————————————————

export async function updateCaregiverProfile(
  agencyId: string,
  caregiverId: string,
  updates: {
    first_name: string
    last_name: string
    phone?: string
    job_title?: string
  }
) {
  try {
    return await withAgencyStaffAccess(agencyId, async (actor) => {

      const capabilityError = await caregiverManagementError(agencyId, {profile:{role:actor.role}})
      if (capabilityError) return { error: capabilityError }

      const [cg] = await sql<{ user_id: string | null }[]>`
    SELECT user_id FROM caregiver_members WHERE id = ${caregiverId} AND agency_id = ${agencyId} LIMIT 1
  `
      if (!cg) return { error: 'Caregiver not found' }
      await assertAgencyAccount(cg.user_id, agencyId, 'staff_member')

      try {
        await sql`UPDATE caregiver_members SET ${sql({
          first_name: updates.first_name,
          last_name: updates.last_name,
          ...(updates.phone !== undefined && { phone: updates.phone }),
          ...(updates.job_title !== undefined && {
            job_title: updates.job_title,
          }),
          updated_at: new Date().toISOString(),
        })} WHERE id = ${caregiverId} AND agency_id = ${agencyId}`
      } catch (err) {
        return { error: 'Unable to update caregiver.' }
      }

      if (cg.user_id) {
        const profileRows =
          await sql`UPDATE user_profiles SET full_name = ${`${updates.first_name} ${updates.last_name}`}, updated_at = ${new Date().toISOString()} WHERE id = ${cg.user_id} AND agency_id=${agencyId}::uuid AND role='staff_member' RETURNING id`
        if (profileRows.length !== 1)
          throw new Error('Account update not recorded')
      }

      await auditAgencyAccountEdit(agencyId, 'caregiver_members', caregiverId)
      revalidateAgencyDetailPages(agencyId)
      return { error: null }
    })
  } catch {
    return { error: 'Unable to complete this agency user operation.' }
  }
}

export async function updateCareCoordinatorProfile(
  agencyId: string,
  coordinatorId: string,
  updates: { first_name: string; last_name: string }
) {
  try {
    return await withAgencyStaffAccess(agencyId, async () => {

      const [cc] = await sql<{ user_id: string | null }[]>`
    SELECT user_id FROM care_coordinators WHERE id = ${coordinatorId} AND agency_id = ${agencyId} LIMIT 1
  `
      if (!cc) return { error: 'Coordinator not found' }
      await assertAgencyAccount(cc.user_id, agencyId, 'care_coordinator')

      try {
        await sql`UPDATE care_coordinators SET ${sql({
          first_name: updates.first_name,
          last_name: updates.last_name,
          updated_at: new Date().toISOString(),
        })} WHERE id = ${coordinatorId} AND agency_id = ${agencyId}`
      } catch (err) {
        return { error: 'Unable to update coordinator.' }
      }

      if (cc.user_id) {
        const profileRows =
          await sql`UPDATE user_profiles SET full_name = ${`${updates.first_name} ${updates.last_name}`}, updated_at = ${new Date().toISOString()} WHERE id = ${cc.user_id} AND agency_id=${agencyId}::uuid AND role='care_coordinator' RETURNING id`
        if (profileRows.length !== 1)
          throw new Error('Account update not recorded')
      }

      await auditAgencyAccountEdit(agencyId, 'care_coordinators', coordinatorId)
      revalidateAgencyDetailPages(agencyId)
      return { error: null }
    })
  } catch {
    return { error: 'Unable to complete this agency user operation.' }
  }
}

export async function updateAgencyAdminProfile(
  agencyId: string,
  adminId: string,
  updates: { contact_name: string; contact_phone?: string }
) {
  try {
    return await withAgencyStaffAccess(agencyId, async () => {

      const [admin] = await sql<{ user_id: string | null }[]>`
    UPDATE agency_admins SET ${sql({
      contact_name: updates.contact_name,
      ...(updates.contact_phone !== undefined && {
        contact_phone: updates.contact_phone,
      }),
      updated_at: new Date().toISOString(),
    })} WHERE id = ${adminId} AND agency_id = ${agencyId} RETURNING user_id
  `

      if (!admin) return { error: 'Agency admin not found' }
      await assertAgencyAccount(admin.user_id, agencyId, 'company_owner')

      if (admin.user_id) {
        const profileRows =
          await sql`UPDATE user_profiles SET full_name = ${updates.contact_name}, updated_at = ${new Date().toISOString()} WHERE id = ${admin.user_id} AND agency_id=${agencyId}::uuid AND role='company_owner' RETURNING id`
        if (profileRows.length !== 1)
          throw new Error('Account update not recorded')
      }

      await auditAgencyAccountEdit(agencyId, 'agency_admins', adminId)
      revalidateAgencyDetailPages(agencyId)
      return { error: null }
    })
  } catch {
    return { error: 'Unable to complete this agency user operation.' }
  }
}

// ——— Promote informational key staff to credentialed user ——

export async function promoteKeyStaffToUser(
  keyStaffId: string,
  agencyId: string,
  role: 'company_owner' | 'care_coordinator',
  opts: { firstName: string; lastName: string; email: string }
): Promise<{ error: string | null }> {
  const parsed=agencyLoginProvisioningSchema.safeParse(opts)
  if(!parsed.success) return {error:parsed.error.issues[0]?.message??'Invalid account information.'}
  try {
    const account=await provisionAgencyPersonLogin(agencyId,keyStaffId,role,parsed.data)
    const setupEmailSent=await sendAccountSetupLink(account.email,account.fullName)
    revalidateAgencyDetailPages(agencyId)
    return {error:setupEmailSent?null:'The account was created, but the setup email could not be sent. Ask the user to use Forgot password.'}
  } catch(error) {
    if(error instanceof ContactProvisioningRequiresAdministratorError) return {error:error.message}
    return {error:personEmailConflict(error)?DUPLICATE_PERSON_EMAIL:'Unable to grant system access. Refresh and try again.'}
  }
}


export async function changePersonCredential(
  agencyId: string,
  opts: {
    userProfileId: string
    adminRecordId: string | null
    coordinatorRecordId: string | null
    toCredential: 'company_owner' | 'care_coordinator'
    firstName: string
    lastName: string
    email: string
  }
): Promise<{ error: string | null }> {
  try {
    return await withAgencyStaffAccess(agencyId, async (actor) => {

      if (
        !['admin', 'company_owner'].includes(actor.role) ||
        opts.userProfileId === actor.id
      )
        return { error: 'Forbidden' }
      const account = await assertAgencyAccount(opts.userProfileId, agencyId)
      if (
        !account ||
        !['company_owner', 'care_coordinator'].includes(opts.toCredential)
      )
        throw new Error('Invalid credential target')
      if (opts.adminRecordId) {
        const [record] =
          await sql`SELECT id FROM public.agency_admins WHERE id=${opts.adminRecordId}::uuid
          AND agency_id=${agencyId}::uuid AND user_id=${opts.userProfileId}::uuid`
        if (!record) throw new Error('Invalid administrator record')
      }
      if (opts.coordinatorRecordId) {
        const [record] =
          await sql`SELECT id FROM public.care_coordinators WHERE id=${opts.coordinatorRecordId}::uuid
          AND agency_id=${agencyId}::uuid AND user_id=${opts.userProfileId}::uuid`
        if (!record) throw new Error('Invalid coordinator record')
      }
      try {
        const [row] = await sql<{ change_person_credential: string | null }[]>`
      SELECT change_person_credential(
        ${agencyId}::uuid,
        ${opts.userProfileId}::uuid,
        ${opts.adminRecordId}::uuid,
        ${opts.coordinatorRecordId}::uuid,
        ${opts.toCredential}::text,
        ${opts.firstName}::text,
        ${opts.lastName}::text,
        ${account.email}::text
      )
    `
        if (!row || row.change_person_credential)
          throw new Error('Credential change not recorded')
      } catch (err) {
        throw new Error('Unable to change credential.')
      }

      revalidateAgencyDetailPages(agencyId)
      return { error: null }
    })
  } catch {
    return { error: 'Unable to complete this agency user operation.' }
  }
}

async function assertAgencyAccount(
  userId: string | null,
  agencyId: string,
  role?: string
) {
  if (!userId) return
  const [account] =
    await sql`SELECT id,email FROM public.user_profiles WHERE id=${userId}::uuid
    AND agency_id=${agencyId}::uuid AND role IN ('company_owner','care_coordinator','staff_member')
    AND (${role ?? null}::text IS NULL OR role=${role ?? null}) FOR UPDATE`
  if (!account) throw new Error('Agency account mismatch')
  return account
}

async function auditAgencyAccountEdit(
  agencyId: string,
  table: string,
  recordId: string
) {
  await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
    VALUES(${agencyId}::uuid,${table},${recordId}::uuid,'UPDATE',nullif(current_setting('app.current_user_id',true),'')::uuid,
      '{"operation":"edit_agency_account"}'::jsonb)`
}
