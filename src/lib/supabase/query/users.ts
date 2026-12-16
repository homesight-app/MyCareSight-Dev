import { approvedProjection } from '@/lib/database-projection'
import sql from '@/db'
import { withAgencyStaffAccess } from '@/lib/repositories/agency-staff-access'
import {caregiverListSortSchema} from '@/lib/schemas/caregiver-directory'
import type { PatientDocument } from './patients'
import { normalizeDatabaseRow, normalizeDatabaseRows } from '@/lib/database-date-contract'

const USER_PROFILE_COLS = 'id, email, full_name, role, created_at, updated_at, phone, job_title, department, work_location, start_date, agency_id, is_active, last_login_at'

const PERSON_TEMPORAL_CONTRACT = {
  dates: ['start_date', 'date_of_birth'] as const,
  timestamps: ['created_at', 'updated_at', 'last_login_at'] as const,
}

function normalizePersonRow<T extends Record<string, unknown>>(row: T): T {
  return normalizeDatabaseRow(row, PERSON_TEMPORAL_CONTRACT)
}

export async function updateUserProfileUpdatedAt(userId: string) {
  try {
    await sql`UPDATE user_profiles SET updated_at = ${new Date().toISOString()} WHERE id = ${userId}`
    return { data: null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function getUserProfileEmail(userId: string) {
  try {
    const rows = await sql`SELECT email FROM user_profiles WHERE id = ${userId} LIMIT 1`
    if (!rows[0]) throw new Error('Not found')
    return { data: rows[0] as any, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function rpcUpdateUserPassword(userId: string, newPassword: string) {
  try {
    await sql`SELECT update_user_password(${userId}, ${newPassword})`
    return { data: null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function insertClient(
  data: {
    user_id: string
    contact_name: string
    contact_email: string
    status: string
    agency_id?: string | null
  }
) {
  try {
    const payload = {
      user_id: data.user_id,
      company_owner_id: data.user_id,
      contact_name: data.contact_name,
      contact_email: data.contact_email,
      status: data.status,
      agency_id: data.agency_id ?? null,
    }
    await sql`INSERT INTO agency_admins ${sql(payload)}`
    return { data: null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function getStaffMemberByUserId(userId: string) {
  try {
    const rows = await sql`SELECT id, agency_id, user_id FROM caregiver_members WHERE user_id = ${userId} LIMIT 1`
    return { data: (rows[0] ?? null) as { id: string; agency_id: string; user_id: string } | null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function insertStaffMember(
  data: {
    user_id: string
    company_owner_id: string | null
    agency_id?: string | null
    first_name: string
    last_name: string
    email: string
    role: string
    status: string
  }
) {
  try {
    await sql`INSERT INTO caregiver_members ${sql(data)}`
    return { data: null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/** Insert staff member and return the created row. */
export async function insertStaffMemberReturning(data: Record<string, unknown>) {
  try {
    const keys = Object.keys(data) as unknown as any[]
    const rows = await sql`INSERT INTO caregiver_members ${sql(data, ...keys)} RETURNING *`
    if (!rows[0]) throw new Error('Insert returned no rows')
    return { data: normalizePersonRow(rows[0]), error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/** Retired generic mutation. Use the audited personal/admin identity workflows. */
export async function updateUserProfile(
  _userId: string,
  _data: { full_name?: string; role?: string; updated_at?: string },
) {
  return {
    data: null,
    error: { message: 'Use the approved account update workflow.' },
  }
}

/** Retained fail-closed for old imports; arbitrary identity updates are not supported. */
export async function updateUserProfileById(
  _userId: string,
  _data: Record<string, unknown>,
) {
  return {
    data: null,
    error: { message: 'Use the approved account update workflow.' },
  }
}

/** Get licensing_expert id by user_id (for existence check). */
export async function getLicensingExpertIdByUserId(userId: string) {
  try {
    const rows = await sql`SELECT id FROM licensing_experts WHERE user_id = ${userId} LIMIT 1`
    return { data: (rows[0] ?? null) as { id: string } | null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function insertLicensingExpert(
  data: {
    user_id: string
    first_name: string
    last_name: string
    email: string
    role: string
    status: string
  }
) {
  try {
    await sql`INSERT INTO licensing_experts ${sql(data)}`
    return { data: null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function getUserProfileByEmail(email: string) {
  try {
    const rows = await sql`SELECT id, role FROM user_profiles WHERE email = ${email} LIMIT 1`
    if (!rows[0]) throw new Error('Not found')
    return { data: rows[0] as any, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function getCareCoordinatorByUserId(userId: string) {
  try {
    const rows = await sql`SELECT id, user_id, agency_id FROM care_coordinators WHERE user_id = ${userId} LIMIT 1`
    return { data: (rows[0] ?? null) as { id: string; user_id: string; agency_id: string } | null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function insertCareCoordinator(
  data: { user_id: string; agency_id: string; first_name: string; last_name: string; email: string; status: string }
) {
  try {
    await sql`INSERT INTO care_coordinators ${sql(data)}`
    return { data: null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/** Get user profile by id (id, full_name, email). */
export async function getUserProfileById(userId: string) {
  try {
    const rows = await sql`SELECT id, full_name, email FROM user_profiles WHERE id = ${userId} LIMIT 1`
    if (!rows[0]) throw new Error('Not found')
    return { data: rows[0] as any, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/** Get full user profile by id (all columns). */
export async function getUserProfileFull(userId: string) {
  try {
    const rows = await sql`SELECT * FROM user_profiles WHERE id = ${userId} LIMIT 1`
    if (!rows[0]) throw new Error('Not found')
    return { data: normalizePersonRow(rows[0]), error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/** Get agency_id directly from user_profiles — works for all agency-scoped roles. */
export async function getAgencyIdFromProfile(userId: string) {
  try {
    const rows = await sql`SELECT agency_id FROM user_profiles WHERE id = ${userId} LIMIT 1`
    return { data: (rows[0] ?? null) as { agency_id: string | null } | null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/** Get staff members visible to an agency client (agency-wide with owner fallback). */
export async function getStaffMembersByAgencyOrCompanyOwner(
  clientId: string,
  agencyId: string | null,
  options?: { status?: string }
) {
  try {
    const statusFrag = options?.status ? sql`AND status = ${options.status}` : sql``
    let rows: any[]
    if (agencyId) {
      rows = await sql`
        SELECT * FROM caregiver_members
        WHERE (company_owner_id = ${clientId} OR agency_id = ${agencyId})
        ${statusFrag}
        ORDER BY created_at DESC
      `
    } else {
      rows = await sql`
        SELECT * FROM caregiver_members
        WHERE company_owner_id = ${clientId}
        ${statusFrag}
        ORDER BY created_at DESC
      `
    }
    return { data: normalizeDatabaseRows(rows, PERSON_TEMPORAL_CONTRACT) as unknown as any[], error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/** Get one staff member visible to an agency client (agency-wide with owner fallback). */
export async function getStaffMemberByIdWithAgencyOrCompanyOwner(
  staffId: string,
  clientId: string,
  agencyId: string | null
) {
  try {
    let rows: any[]
    if (agencyId) {
      rows = await sql`
        SELECT * FROM caregiver_members
        WHERE id = ${staffId}
          AND (company_owner_id = ${clientId} OR agency_id = ${agencyId})
        LIMIT 1
      `
    } else {
      rows = await sql`
        SELECT * FROM caregiver_members
        WHERE id = ${staffId}
          AND company_owner_id = ${clientId}
        LIMIT 1
      `
    }
    return { data: rows[0] ? normalizePersonRow(rows[0]) : null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/** Get staff members by agency_id (optional status filter), ordered by created_at desc. */
export async function getStaffMembersByAgencyId(agencyId: string, options?: { status?: string }) {
  try {
    const statusFrag = options?.status ? sql`AND caregiver.status = ${options.status}` : sql``
    const rows = await sql`
      SELECT caregiver.*,
        COALESCE(array_agg(catalog.name ORDER BY catalog.name)
          FILTER (WHERE assignment.verification_status = 'verified' AND catalog.is_active),
          '{}'::text[]) AS skills
      FROM caregiver_members caregiver
      LEFT JOIN public.caregiver_skill_assignments assignment
        ON assignment.caregiver_member_id = caregiver.id
       AND assignment.agency_id = caregiver.agency_id
      LEFT JOIN public.credential_catalog catalog ON catalog.id = assignment.credential_id
      WHERE caregiver.agency_id = ${agencyId}
      ${statusFrag}
      GROUP BY caregiver.id
      ORDER BY caregiver.created_at DESC
      LIMIT 500
    `
    return { data: normalizeDatabaseRows(rows, PERSON_TEMPORAL_CONTRACT) as unknown as any[], error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export interface GetStaffMembersPaginatedOpts {
  page?: number
  pageSize?: number
  search?: string
  status?: string
  role?: string
  sortKey?:string
  sortDir?:string
}

/** Paginated, filtered staff members for an agency. */
export async function getStaffMembersByAgencyIdPaginated(
  agencyId: string,
  opts?: GetStaffMembersPaginatedOpts
) {
  try {
    return await withAgencyStaffAccess(agencyId, async (actor) => {
      const page = Math.max(0, Math.min(1000000, Math.trunc(opts?.page || 0)))
      const pageSize = Math.max(
        1,
        Math.min(50, Math.trunc(opts?.pageSize || 50))
      )
      const offset = page * pageSize
      const sort=caregiverListSortSchema.parse({sortKey:opts?.sortKey,sortDir:opts?.sortDir})
      const order={created_at:sql`created_at`,name:sql`concat(first_name,' ',last_name)`,role:sql`coalesce(nullif(job_title,''),role)`,
        email:sql`email`,phone:sql`phone`,status:sql`status`}[sort.sortKey]
      const direction=sort.sortDir==='asc'?sql`ASC`:sql`DESC`

      const searchFrag = opts?.search?.trim()
        ? sql`AND (first_name ILIKE ${'%' + opts.search.trim() + '%'} OR last_name ILIKE ${'%' + opts.search.trim() + '%'} OR email ILIKE ${'%' + opts.search.trim() + '%'} OR employee_id ILIKE ${'%' + opts.search.trim() + '%'})`
        : sql``
      const statusFrag =
        opts?.status && opts.status !== 'all'
          ? sql`AND status = ${opts.status}`
          : sql``
      const roleFrag =
        opts?.role && opts.role !== 'all' ? sql`AND role = ${opts.role}` : sql``

      const [dataRows, countRows] = await Promise.all([
        sql`
        SELECT * FROM caregiver_members
        WHERE agency_id = ${agencyId}
        ${searchFrag} ${statusFrag} ${roleFrag}
        ORDER BY ${order} ${direction} NULLS LAST, id ${direction}
        LIMIT ${pageSize} OFFSET ${offset}
      `,
        sql`
        SELECT COUNT(*)::int AS count FROM caregiver_members
        WHERE agency_id = ${agencyId}
        ${searchFrag} ${statusFrag} ${roleFrag}
      `,
      ])

      await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES(${agencyId}::uuid,'caregiver_members',NULL,'READ',${actor.id}::uuid,
        '{"operation":"read_agency_caregiver_list"}'::jsonb)`
      return {
        data: normalizeDatabaseRows(
          dataRows,
          PERSON_TEMPORAL_CONTRACT
        ) as unknown as any[],
        count: countRows[0]?.count ?? 0,
        error: null,
      }
    })
  } catch (err) {
    return {
      data: [],
      count: 0,
      error: {
        message: 'Unable to load agency caregivers.',
        code: '',
        details: '',
        hint: '',
        name: 'Error',
      },
    }
  }
}

/** Get one staff member by id scoped to agency_id. */
export async function getStaffMemberByIdAndAgencyId(staffId: string, agencyId: string) {
  try {
    const rows = await sql`SELECT * FROM caregiver_members WHERE id = ${staffId} AND agency_id = ${agencyId} LIMIT 1`
    return { data: rows[0] ? normalizePersonRow(rows[0]) : null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/** Get user profile role by id. */
export async function getUserProfileRoleById(userId: string) {
  try {
    const rows = await sql`SELECT role FROM user_profiles WHERE id = ${userId} LIMIT 1`
    if (!rows[0]) throw new Error('Not found')
    return { data: rows[0] as any, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/** Get user profiles by ids (optional select columns, default id, full_name, role). */
export async function getUserProfilesByIds(userIds: string[], select = 'id, full_name, role') {
  if (userIds.length === 0) return { data: [], error: null }
  try {
    const columns = approvedProjection(select, USER_PROFILE_COLS)
    const rows = await sql`SELECT ${sql(columns)} FROM user_profiles WHERE id IN ${sql(userIds)}`
    return { data: normalizeDatabaseRows(rows, PERSON_TEMPORAL_CONTRACT) as unknown as any[], error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/** Get all user profiles ordered by full_name. */
export async function getUserProfilesOrdered() {
  try {
    const rows = await sql`SELECT ${sql.unsafe(USER_PROFILE_COLS)} FROM user_profiles ORDER BY full_name ASC`
    return { data: normalizeDatabaseRows(rows, PERSON_TEMPORAL_CONTRACT) as unknown as any[], error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/** Get all user profiles ordered by created_at desc. */
export async function getUserProfilesOrderedByCreatedAt() {
  try {
    const rows = await sql`
      SELECT ${sql.unsafe(USER_PROFILE_COLS)},
        CASE
          WHEN user_profiles.role IN ('company_owner', 'care_coordinator', 'staff_member') THEN
            user_profiles.is_active AND EXISTS (
              SELECT 1
              FROM public.user_agency_roles membership
              WHERE membership.user_id = user_profiles.id
                AND membership.agency_id = user_profiles.agency_id
                AND membership.role = user_profiles.role
                AND membership.status = 'active'
            )
          ELSE user_profiles.is_active
        END AS login_enabled,
        CASE
          WHEN user_profiles.role IN ('company_owner', 'care_coordinator', 'staff_member') THEN (
            SELECT membership.status
            FROM public.user_agency_roles membership
            WHERE membership.user_id = user_profiles.id
              AND membership.agency_id = user_profiles.agency_id
              AND membership.role = user_profiles.role
            ORDER BY membership.updated_at DESC
            LIMIT 1
          )
          ELSE NULL
        END AS membership_status
      FROM public.user_profiles
      ORDER BY user_profiles.created_at DESC
    `
    return { data: normalizeDatabaseRows(rows, PERSON_TEMPORAL_CONTRACT) as unknown as any[], error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/** Get user profiles by role, ordered by created_at desc. */
export async function getUserProfilesByRole(role: string, select = '*') {
  try {
    const columns = approvedProjection(select, USER_PROFILE_COLS)
    const rows = await sql`SELECT ${sql(columns)} FROM user_profiles WHERE role = ${role} ORDER BY created_at DESC`
    return { data: normalizeDatabaseRows(rows, PERSON_TEMPORAL_CONTRACT) as unknown as any[], error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/** Get staff members by user_ids (e.g. user_id, agency_id, company_owner_id). */
export async function getStaffMembersByUserIds(userIds: string[], select = 'user_id, agency_id, company_owner_id') {
  if (userIds.length === 0) return { data: [], error: null }
  try {
    const columns = approvedProjection(select, 'id, user_id, agency_id, company_owner_id')
    const rows = await sql`SELECT ${sql(columns)} FROM caregiver_members WHERE user_id IN ${sql(userIds)}`
    return { data: rows as unknown as any[], error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function getCareCoordinatorsByUserIds(userIds: string[], select = 'user_id, agency_id') {
  if (userIds.length === 0) return { data: [], error: null }
  try {
    const columns = approvedProjection(select, 'id, user_id, agency_id')
    const rows = await sql`SELECT ${sql(columns)} FROM care_coordinators WHERE user_id IN ${sql(userIds)}`
    return { data: rows as unknown as any[], error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/** Get staff members with agency_id not null and status active. */
export async function getStaffMembersWithAgencyActive() {
  try {
    const rows = await sql`
      SELECT * FROM caregiver_members
      WHERE agency_id IS NOT NULL
        AND status = 'active'
      LIMIT 2000
    `
    return { data: normalizeDatabaseRows(rows, PERSON_TEMPORAL_CONTRACT) as unknown as any[], error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/** Get first admin user id (for client messages adminUserId). */
export async function getFirstAdminUserId() {
  try {
    const rows = await sql`SELECT id FROM user_profiles WHERE role = 'admin' LIMIT 1`
    return { data: (rows[0] ?? null) as { id: string } | null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

/**
 * Update caregiver_members.documents JSONB.
 */
export async function updateStaffMemberDocuments(
  _staffMemberId: string,
  _documents: PatientDocument[],
) {
  return {
    data: null,
    error: { message: 'Use the authorized caregiver document workflow.' },
  }
}
