import 'server-only'
import { z } from 'zod'
import sql, { withUserContext, withActorContext } from '@/db'
import { getSession } from '@/lib/auth'
import { encryptSSNWithMetadata, ssnToLast4 } from '@/lib/ssn-crypto'
import {
  personnelDetailsSchema,
  personnelTargetSchema,
  type PersonnelDetailsInput,
  type PersonnelTarget,
} from '@/lib/schemas/personnel-details'
import { zodErrorToFieldErrors } from '@/lib/validation'
import {readContactPersonnelDetails,saveContactPersonnelDetails} from './contact-personnel-details'
import {reportDatabaseDiagnostic,type PersonnelSaveStage} from '@/lib/observability/database-diagnostics'

export interface PersonnelDetailsView {
  birth_date: string
  hire_date: string
  ssn_last4: string | null
  home_address_street: string
  home_address_city: string
  home_address_state: string
  home_address_zip: string
  can_edit_sensitive: boolean
  job_title?: string
  department?: string
  work_location?: string
  employment_needs_review?: boolean
  legacy_profile_start_date?: string
}

export type PersonnelDetailsResult = {
  success: boolean
  data?: PersonnelDetailsView
  error?: string
  fieldErrors?: Record<string, string[]>
}

class PersonnelAccessError extends Error {}

type Actor = { id: string; role: string; agencyId: string | null }
type Target = { userId: string; agencyId: string }

async function loadActor(): Promise<Actor> {
  const session = await getSession()
  if (!session || !z.uuid().safeParse(session.user.id).success) {
    throw new PersonnelAccessError('Not authenticated')
  }
  return {
    id: session.user.id,
    role: session.profile?.role ?? '',
    agencyId: session.profile?.agency_id ?? null,
  }
}

async function resolveAuthorizedTarget(
  actor: Actor,
  targetInput: PersonnelTarget
): Promise<Target> {
  const target = personnelTargetSchema.parse(targetInput)
  const [person] = target.userProfileId
    ? await sql<{ user_id: string; agency_id: string }[]>`
        SELECT profile.id AS user_id, profile.agency_id
        FROM public.user_profiles profile
        WHERE profile.id = ${target.userProfileId}::uuid
          AND profile.agency_id = ${target.agencyId}::uuid
          AND profile.role IN ('company_owner', 'care_coordinator', 'staff_member')
        LIMIT 1
      `
    : await sql<{ user_id: string; agency_id: string }[]>`
        SELECT profile.id AS user_id, caregiver.agency_id
        FROM public.caregiver_members caregiver
        JOIN public.user_profiles profile
          ON profile.id = caregiver.user_id
         AND profile.agency_id = caregiver.agency_id
         AND profile.role = 'staff_member'
        WHERE caregiver.id = ${target.caregiverMemberId!}::uuid
          AND caregiver.agency_id = ${target.agencyId}::uuid
        LIMIT 1
      `
  if (!person) throw new PersonnelAccessError('Personnel record not found')

  if (actor.role === 'admin')
    return { userId: person.user_id, agencyId: person.agency_id }
  if (actor.role !== 'company_owner' && actor.role !== 'care_coordinator') {
    throw new PersonnelAccessError('Forbidden')
  }
  const [membership] = await sql<{ ok: boolean }[]>`
    SELECT true AS ok
    FROM public.user_agency_roles
    WHERE user_id = ${actor.id}::uuid
      AND agency_id = ${person.agency_id}::uuid
      AND role = ${actor.role}
      AND status = 'active'
    LIMIT 1
  `
  if (!membership || actor.agencyId !== person.agency_id)
    throw new PersonnelAccessError('Forbidden')
  return { userId: person.user_id, agencyId: person.agency_id }
}

function emptyView(canEditSensitive: boolean): PersonnelDetailsView {
  return {
    birth_date: '',
    hire_date: '',
    ssn_last4: null,
    home_address_street: '',
    home_address_city: '',
    home_address_state: '',
    home_address_zip: '',
    can_edit_sensitive: canEditSensitive,
  }
}

async function legacyEmployment(target: Target) {
  const [profile] = await sql<
    {
      job_title: string | null
      department: string | null
      work_location: string | null
      start_date: string | null
    }[]
  >`
    SELECT job_title,department,work_location,start_date::text FROM public.user_profiles
    WHERE id=${target.userId}::uuid AND agency_id=${target.agencyId}::uuid LIMIT 1`
  return (
    profile ?? {
      job_title: null,
      department: null,
      work_location: null,
      start_date: null,
    }
  )
}

function failed(error: unknown): PersonnelDetailsResult {
  return {
    success: false,
    error:
      error instanceof PersonnelAccessError
        ? error.message
        : 'Unable to access personnel details.',
  }
}

export async function readPersonnelDetails(
  targetInput: unknown
): Promise<PersonnelDetailsResult> {
  const parsedTarget = personnelTargetSchema.safeParse(targetInput)
  if (!parsedTarget.success)
    return { success: false, error: 'Invalid personnel record' }
  if (parsedTarget.data.keyStaffId) return readContactPersonnelDetails(parsedTarget.data.agencyId, parsedTarget.data.keyStaffId)
  try {
    const actor = await loadActor()
    return await withUserContext(
      actor.id,
      actor.role,
      actor.agencyId,
      async () => {
        const target = await resolveAuthorizedTarget(actor, parsedTarget.data)
        const canEditSensitive =
          actor.role === 'admin' || actor.role === 'company_owner'
        const [row] = await sql<
          {
            id: string
            birth_date: string | null
            hire_date: string | null
            ssn_last4: string | null
            home_address_street: string | null
            home_address_city: string | null
            home_address_state: string | null
            home_address_zip: string | null
            job_title: string | null
            department: string | null
            work_location: string | null
            employment_reviewed_at: string | null
          }[]
        >`
        SELECT id, birth_date::text, hire_date::text, ssn_last4,job_title,department,work_location,employment_reviewed_at::text,
          home_address_street, home_address_city, home_address_state, home_address_zip
        FROM public.agency_personnel_private
        WHERE agency_id = ${target.agencyId}::uuid AND user_id = ${target.userId}::uuid
        LIMIT 1
      `
        await sql`
        INSERT INTO public.audit_log
          (agency_id, table_name, record_id, action, performed_by_user_id, details)
        VALUES (${target.agencyId}::uuid, 'agency_personnel_private',
          ${row?.id ?? target.userId}::uuid, 'READ', ${actor.id}::uuid,
          ${JSON.stringify({ operation: 'read_private_personnel' })}::jsonb)
      `
        const legacy = await legacyEmployment(target)
        const employment = {
          job_title:
            (row?.employment_reviewed_at
              ? row.job_title
              : (row?.job_title ?? legacy.job_title)) ?? '',
          department:
            (row?.employment_reviewed_at
              ? row.department
              : (row?.department ?? legacy.department)) ?? '',
          work_location:
            (row?.employment_reviewed_at
              ? row.work_location
              : (row?.work_location ?? legacy.work_location)) ?? '',
          employment_needs_review:
            !row?.employment_reviewed_at &&
            !!(
              legacy.job_title ||
              legacy.department ||
              legacy.work_location ||
              legacy.start_date
            ),
          legacy_profile_start_date: legacy.start_date ?? '',
        }
        if (!row)
          return {
            success: true,
            data: { ...emptyView(canEditSensitive), ...employment },
          }
        return {
          success: true,
          data: {
            birth_date: row.birth_date ?? '',
            hire_date: row.hire_date ?? '',
            ssn_last4: row.ssn_last4,
            home_address_street: row.home_address_street ?? '',
            home_address_city: row.home_address_city ?? '',
            home_address_state: row.home_address_state ?? '',
            home_address_zip: row.home_address_zip ?? '',
            can_edit_sensitive: canEditSensitive,
            ...employment,
          },
        }
      }
    )
  } catch (error) {
    return failed(error)
  }
}

export async function savePersonnelDetails(
  targetInput: unknown,
  detailsInput: PersonnelDetailsInput
): Promise<PersonnelDetailsResult> {
  const parsedTarget = personnelTargetSchema.safeParse(targetInput)
  const parsedDetails = personnelDetailsSchema.safeParse(detailsInput)
  if (!parsedTarget.success)
    return { success: false, error: 'Invalid personnel record' }
  if (!parsedDetails.success) {
    return {
      success: false,
      error: 'Check the highlighted fields',
      fieldErrors: zodErrorToFieldErrors(parsedDetails.error),
    }
  }

  if (parsedTarget.data.keyStaffId) return saveContactPersonnelDetails(
    parsedTarget.data.agencyId, parsedTarget.data.keyStaffId, parsedDetails.data,
  )

  const progress:{stage:PersonnelSaveStage}={stage:'personnel-save-context'}
  try {
    const actor = await loadActor()
    return await withActorContext(actor.id, async () => {
      await sql`SELECT set_config('app.current_user_role',${actor.role},true),set_config('app.current_agency_id',${actor.agencyId ?? ''},true)`
      progress.stage='personnel-save-authorization'
      const target = await resolveAuthorizedTarget(actor, parsedTarget.data)
      const data = parsedDetails.data
      const canEditSensitive =
        actor.role === 'admin' || actor.role === 'company_owner'
      progress.stage='personnel-save-read'
      const [existing] = await sql<
        {
          id: string
          birth_date: string | null
          ssn_encrypted: string | null
          ssn_last4: string | null
          ssn_key_id: string | null
          hire_date: string | null
          job_title: string | null
          department: string | null
          work_location: string | null
          employment_reviewed_at: string | null
        }[]
      >`
        SELECT id, birth_date::text, ssn_encrypted, ssn_last4, ssn_key_id,hire_date::text,job_title,department,work_location,employment_reviewed_at::text
        FROM public.agency_personnel_private
        WHERE agency_id = ${target.agencyId}::uuid AND user_id = ${target.userId}::uuid
        FOR UPDATE
      `

      if (!canEditSensitive) {
        if (
          (data.birth_date || null) !== (existing?.birth_date ?? null) ||
          data.ssn_action !== 'keep'
        ) {
          throw new PersonnelAccessError(
            'Only an agency owner or platform administrator can change birth date or SSN.'
          )
        }
      }

      const legacy = await legacyEmployment(target)
      const employmentKeys = [
        'job_title',
        'department',
        'work_location',
      ] as const
      if (
        !canEditSensitive &&
        ((data.hire_date || null) !== (existing?.hire_date ?? null) ||
          employmentKeys.some(
            (key) =>
              data[key] !== undefined &&
              (data[key] || null) !==
                (existing?.employment_reviewed_at
                  ? (existing[key] ?? null)
                  : (existing?.[key] ?? legacy[key] ?? null))
          ))
      ) {
        throw new PersonnelAccessError(
          'Only an agency owner or platform administrator can change employment information.'
        )
      }
      const employment = Object.fromEntries(
        employmentKeys.map((key) => [
          key,
          canEditSensitive
            ? data[key] !== undefined
              ? data[key] || null
              : (existing?.[key] ?? null)
            : (existing?.[key] ?? null),
        ])
      ) as Record<(typeof employmentKeys)[number], string | null>
      const reviewedAt =
        canEditSensitive &&
        employmentKeys.some((key) => data[key] !== undefined)
          ? new Date().toISOString()
          : (existing?.employment_reviewed_at ?? null)

      let encrypted = existing?.ssn_encrypted ?? null
      let last4 = existing?.ssn_last4 ?? null
      let keyId = existing?.ssn_key_id ?? null
      if (data.ssn_action === 'replace') {
        progress.stage='personnel-save-encryption'
        const digits = data.ssn.replace(/\D/g, '')
        const result = await encryptSSNWithMetadata(digits, {
          agencyId: target.agencyId,
          recordId: target.userId,
          field: 'personnel_ssn',
        })
        encrypted = result.ciphertext
        last4 = ssnToLast4(digits)
        keyId = result.keyId
      } else if (data.ssn_action === 'clear') {
        encrypted = null
        last4 = null
        keyId = null
      }

      // Update an existing row directly. An UPSERT would first run INSERT
      // guards and reject a coordinator preserving existing restricted values.
      progress.stage='personnel-save-write'
      const [saved] = existing
        ? await sql<{ id: string }[]>`
        UPDATE public.agency_personnel_private SET
          birth_date=${data.birth_date || null}::date,hire_date=${data.hire_date || null}::date,
          job_title=${employment.job_title},department=${employment.department},work_location=${employment.work_location},employment_reviewed_at=${reviewedAt}::timestamptz,
          ssn_encrypted=${encrypted},ssn_last4=${last4},ssn_key_id=${keyId},
          home_address_street=${data.home_address_street || null},home_address_city=${data.home_address_city || null},
          home_address_state=${data.home_address_state || null},home_address_zip=${data.home_address_zip || null},updated_at=now()
          WHERE id=${existing.id}::uuid AND agency_id=${target.agencyId}::uuid AND user_id=${target.userId}::uuid
          RETURNING id
      `
        : await sql<{ id: string }[]>`
        INSERT INTO public.agency_personnel_private (
          agency_id, user_id, birth_date, hire_date,job_title,department,work_location,employment_reviewed_at, ssn_encrypted, ssn_last4,
          ssn_key_id, home_address_street, home_address_city,
          home_address_state, home_address_zip, created_by_user_id
        ) VALUES (
          ${target.agencyId}::uuid, ${target.userId}::uuid,
          ${data.birth_date || null}::date, ${data.hire_date || null}::date,
          ${employment.job_title},${employment.department},${employment.work_location},${reviewedAt}::timestamptz,
          ${encrypted}, ${last4}, ${keyId},
          ${data.home_address_street || null}, ${data.home_address_city || null},
          ${data.home_address_state || null}, ${data.home_address_zip || null},
          ${actor.id}::uuid
        )
        ON CONFLICT (agency_id, user_id) DO NOTHING
        RETURNING id
      `
      if (!saved) throw new Error('Personnel details were not saved')

      // Preserve the existing caregiver location mirror used by proximity matching.
      // The private personnel table remains the authoritative structured address.
      progress.stage='personnel-save-mirror'
      await sql`
        UPDATE public.caregiver_members
        SET address = ${data.home_address_street || null},
            state = ${data.home_address_state || null},
            zip_code = ${data.home_address_zip || null},
            updated_at = now()
        WHERE user_id = ${target.userId}::uuid
          AND agency_id = ${target.agencyId}::uuid
      `

      progress.stage='personnel-save-audit'
      await sql`
        INSERT INTO public.audit_log
          (agency_id, table_name, record_id, action, performed_by_user_id, details)
        VALUES (${target.agencyId}::uuid, 'agency_personnel_private', ${saved.id}::uuid,
          'UPDATE_PRIVATE_PERSONNEL', ${actor.id}::uuid,
          ${JSON.stringify({
            changed_fields: [
              'birth_date',
              'hire_date',
              'home_address_street',
              'home_address_city',
              ...employmentKeys.filter((key) => data[key] !== undefined),
              'home_address_state',
              'home_address_zip',
              ...(data.ssn_action === 'keep' ? [] : ['ssn']),
            ],
            ssn_action: data.ssn_action,
          })}::jsonb)
      `

      progress.stage='personnel-save-commit'
      return {
        success: true,
        data: {
          birth_date: data.birth_date,
          hire_date: data.hire_date,
          ssn_last4: last4,
          home_address_street: data.home_address_street,
          home_address_city: data.home_address_city,
          home_address_state: data.home_address_state,
          home_address_zip: data.home_address_zip,
          can_edit_sensitive: canEditSensitive,
          job_title: employment.job_title ?? '',
          department: employment.department ?? '',
          work_location: employment.work_location ?? '',
          employment_needs_review: !reviewedAt,
          legacy_profile_start_date: legacy.start_date ?? '',
        },
      }
    })
  } catch (error) {
    if (!(error instanceof PersonnelAccessError)) reportDatabaseDiagnostic(progress.stage,'failed',error)
    return progress.stage==='personnel-save-encryption'
      ? {success:false,error:'Unable to securely save the SSN. Please try again or contact support.'}
      : failed(error)
  }
}
