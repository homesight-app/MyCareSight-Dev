import 'server-only'
import sql, { withUserContext } from '@/db'
import { requirePlatformStaffOrAgencyRole } from '@/lib/permissions'
import { agencyPersonSaveSchema } from '@/lib/schemas/agency-person'
import { zodErrorToFieldErrors } from '@/lib/validation'
import {
  synchronizeAccountContacts,
  type AccountContactField,
} from '@/lib/repositories/person-account-identity'
import { savePersonnelDetails } from '@/lib/repositories/personnel-details'
import { OFFICER_ROLES } from '@/lib/constants/agency-people'
import {assertPersonEmailAvailable,personEmailConflict,DUPLICATE_PERSON_EMAIL} from './agency-person-email'

class PersonEditError extends Error {
  constructor(
    message: string,
    public fieldErrors?: Record<string, string[]>
  ) {
    super(message)
  }
}
type Account = {
  id: string
  full_name: string | null
  phone: string | null
  email: string
  role: string
  agency_id: string | null
  is_active: boolean
}

/** One transaction for General and whichever private fields the editor changed. */
export async function saveAgencyPerson(input: unknown): Promise<{
  success: boolean
  error?: string
  fieldErrors?: Record<string, string[]>
}> {
  const parsed = agencyPersonSaveSchema.safeParse(input)
  if (!parsed.success)
    return {
      success: false,
      error: 'Check the highlighted fields.',
      fieldErrors: zodErrorToFieldErrors(parsed.error),
    }
  const { agencyId, userProfileId, keyStaffId, values, personnel } = parsed.data
  const { session, error: authorizationError } =
    await requirePlatformStaffOrAgencyRole(agencyId)
  if (!session || authorizationError)
    return {
      success: false,
      error: authorizationError ?? 'Not authenticated.',
    }
  try {
    return await withUserContext(session.user.id, '', null, async () => {
      const [actor] = await sql<
        Account[]
      >`SELECT id,full_name,phone,email,role,agency_id,is_active FROM public.user_profiles
        WHERE id=${session.user.id}::uuid`
      if (!actor?.is_active) throw new PersonEditError('Not authenticated.')
      if (
        actor.role !== session.profile.role ||
        actor.agency_id !== (session.profile.agency_id ?? null)
      )
        throw new PersonEditError(
          'Your account permissions changed. Sign in again before editing.'
        )
      if (!['admin', 'expert'].includes(actor.role)) {
        const [member] =
          await sql`SELECT 1 FROM public.user_agency_roles WHERE user_id=${actor.id}::uuid AND agency_id=${agencyId}::uuid
          AND role=${actor.role} AND role IN ('company_owner','care_coordinator') AND status='active' LIMIT 1`
        if (actor.agency_id !== agencyId || !member)
          throw new PersonEditError('Forbidden.')
      }
      await sql`SELECT set_config('app.current_user_role',${actor.role},true),set_config('app.current_agency_id',${agencyId},true)`
      // Load the target only after establishing the fresh actor/agency context.
      const locked = await sql<
        Account[]
      >`SELECT id,full_name,phone,email,role,agency_id,is_active FROM public.user_profiles
        WHERE id=${actor.id}::uuid OR (id=${userProfileId}::uuid AND agency_id=${agencyId}::uuid
          AND role IN ('company_owner','care_coordinator','staff_member')) ORDER BY id FOR UPDATE`
      const verifiedActor = locked.find((profile) => profile.id === actor.id)
      if (
        !verifiedActor?.is_active ||
        verifiedActor.role !== actor.role ||
        verifiedActor.agency_id !== actor.agency_id
      )
        throw new PersonEditError(
          'Your account permissions changed. Sign in again before editing.'
        )
      const person = locked.find((profile) => profile.id === userProfileId)
      const [staff] = keyStaffId
        ? await sql<
            {
              id: string
              user_profile_id: string | null
              officer_role: string
              officer_roles: string[] | null
            }[]
          >`SELECT id,user_profile_id,officer_role,officer_roles FROM public.agency_key_staff WHERE id=${keyStaffId}::uuid AND agency_id=${agencyId}::uuid FOR UPDATE`
        : []
      if (keyStaffId && (!staff || staff.user_profile_id !== userProfileId))
        throw new PersonEditError(
          'This person changed. Refresh before retrying.'
        )
      if (
        userProfileId &&
        (!person ||
          person.agency_id !== agencyId ||
          !['company_owner', 'care_coordinator', 'staff_member'].includes(
            person.role
          ))
      )
        throw new PersonEditError('The account does not belong to this agency.')
      if (!person && !staff) throw new PersonEditError('Person not found.')
      if(!person) await assertPersonEmailAvailable(agencyId,values.contactEmail,keyStaffId)
      const allowedOfficerRoles = new Set<string>([
        ...OFFICER_ROLES.map((role) => role.key),
        ...(staff?.officer_roles ?? []),
        ...(staff?.officer_role ? [staff.officer_role] : []),
      ])
      if (values.officerRoles.some((role) => !allowedOfficerRoles.has(role)))
        throw new PersonEditError('Choose an existing officer role.', {
          'values.officerRoles': ['Choose an existing officer role.'],
        })
      const fullName = values.firstName + ' ' + values.lastName
      const fields: AccountContactField[] = []
      if (person) {
        if (person.full_name !== fullName) fields.push('full_name')
        if ((person.phone ?? '') !== (values.phone ?? '')) fields.push('phone')
        if (fields.length) {
          const changed =
            await sql`UPDATE public.user_profiles SET full_name=${fullName},phone=${values.phone || null},updated_at=now()
            WHERE id=${person.id}::uuid AND agency_id=${agencyId}::uuid RETURNING id`
          if (changed.length !== 1)
            throw new PersonEditError('Account update was not recorded.')
          await synchronizeAccountContacts(
            person.id,
            fields,
            undefined,
            agencyId
          )
        }
      }
      if (staff) {
        const changed = await sql`UPDATE public.agency_key_staff SET
          full_legal_name=CASE WHEN ${!person} THEN ${fullName} ELSE full_legal_name END,
          telephone=CASE WHEN ${!person} THEN ${values.phone || null} ELSE telephone END,
          email=CASE WHEN ${!person} THEN ${values.contactEmail?.trim() || null} ELSE email END,
          officer_roles=${values.officerRoles},officer_role=${values.officerRoles[0] ?? ''},updated_at=now()
          WHERE id=${staff.id}::uuid AND agency_id=${agencyId}::uuid RETURNING id`
        if (changed.length !== 1)
          throw new PersonEditError('Person update was not recorded.')
      } else if (values.officerRoles.length && person) {
        await sql`INSERT INTO public.agency_key_staff(agency_id,user_profile_id,full_legal_name,telephone,email,officer_roles,officer_role)
          VALUES(${agencyId}::uuid,${person.id}::uuid,${fullName},${values.phone || null},${person.email},${values.officerRoles},${values.officerRoles[0]})`
      }
      if (person && values.credential && values.credential !== person.role) {
        if (
          !['admin', 'company_owner'].includes(actor.role) ||
          actor.id === person.id
        )
          throw new PersonEditError(
            'You cannot change this account credential.'
          )
        const [admin] = await sql<
          { id: string }[]
        >`SELECT id FROM public.agency_admins WHERE user_id=${person.id}::uuid AND agency_id=${agencyId}::uuid LIMIT 1`
        const [coordinator] = await sql<
          { id: string }[]
        >`SELECT id FROM public.care_coordinators WHERE user_id=${person.id}::uuid AND agency_id=${agencyId}::uuid LIMIT 1`
        const [result] = await sql<
          { result: string | null }[]
        >`SELECT change_person_credential(${agencyId}::uuid,${person.id}::uuid,${admin?.id ?? null}::uuid,${coordinator?.id ?? null}::uuid,${values.credential}::text,${values.firstName}::text,${values.lastName}::text,${person.email}::text) AS result`
        if (!result || result.result)
          throw new PersonEditError(
            'Unable to change this account credential. Refresh before retrying.'
          )
        const [verified] = await sql`SELECT id FROM public.user_profiles
          WHERE id=${person.id}::uuid AND agency_id=${agencyId}::uuid AND role=${values.credential} LIMIT 1`
        if (!verified)
          throw new PersonEditError(
            'Account credential change was not recorded.'
          )
      } else if (!person && values.credential)
        throw new PersonEditError(
          'Use Give System Access to provision a contact account.'
        )
      if (personnel) {
        if (!person)
          throw new PersonEditError(
            'Private personnel details require a linked account.'
          )
        const saved = await savePersonnelDetails(
          { agencyId, userProfileId: person.id },
          personnel
        )
        if (!saved.success)
          throw new PersonEditError(
            saved.error ?? 'Unable to save personnel details.',
            Object.fromEntries(
              Object.entries(saved.fieldErrors ?? {}).map(
                ([field, messages]) => ['personnel.' + field, messages]
              )
            )
          )
      }
      await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
        VALUES(${agencyId}::uuid,${person ? 'user_profiles' : 'agency_key_staff'},${person?.id ?? staff!.id}::uuid,'UPDATE',${actor.id}::uuid,
          ${JSON.stringify({ operation: 'edit_agency_person', changed_fields: fields, officer_roles_reviewed: true, private_details_saved: !!personnel, credential_changed: !!person && !!values.credential && values.credential !== person.role })}::jsonb)`
      return { success: true }
    })
  } catch (error) {
    if(personEmailConflict(error)) return {success:false,error:DUPLICATE_PERSON_EMAIL,fieldErrors:{'values.contactEmail':[DUPLICATE_PERSON_EMAIL]}}
    return {
      success: false,
      error:
        error instanceof PersonEditError
          ? error.message
          : 'Unable to save this person. Changes were not confirmed; refresh before retrying.',
      ...(error instanceof PersonEditError
        ? { fieldErrors: error.fieldErrors }
        : {}),
    }
  }
}
