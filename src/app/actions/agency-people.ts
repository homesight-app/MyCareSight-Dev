'use server'

import sql from '@/db'
import { withAgencyStaffAccess } from '@/lib/repositories/agency-staff-access'
import {readAgencyPeopleDirectory} from '@/lib/repositories/agency-people-directory'

export async function getAgencyPeopleDirectory(agencyId:string,input:unknown={}) {
  try {return {data:await readAgencyPeopleDirectory(agencyId,input),error:null}}
  catch {return {data:null,error:'Unable to load agency people. Try again.'}}
}
import {
  getAgencyKeyStaff,
  getAgencyAdmins,
  getAgencyCareCoordinators,
} from '@/lib/supabase/query/agency-people'

// ——— Shared types (imported by AgencyPeopleTab) ————————————————————————————

export interface RawKeyStaff {
  id: string
  agency_id: string
  officer_role: string | null
  officer_roles: string[]
  full_legal_name: string | null
  telephone: string | null
  email: string | null
  ownership_percentage: string | null
  user_profile_id: string | null
  status: string
  /** Loaded from user_profiles — null when no linked user account exists. */
  is_active: boolean | null
}

export interface RawAdmin {
  id: string
  user_id: string | null
  contact_name: string | null
  contact_email: string | null
  contact_phone: string | null
  status: string | null
  /** Loaded from user_profiles — null when no user account exists. */
  is_active: boolean | null
}

export interface RawCoordinator {
  id: string
  user_id: string | null
  first_name: string
  last_name: string
  email: string
  status: string
  /** Loaded from user_profiles — null when no user account exists. */
  is_active: boolean | null
  phone?: string | null
}

export interface PeopleData {
  keyStaff: RawKeyStaff[]
  admins: RawAdmin[]
  coordinators: RawCoordinator[]
  error: string | null
  viewer?: {
    id: string
    role: string
    canReadPersonnel: boolean
    canManageAccess: boolean
  }
}

// ——— Server action ——————————————————————————————————————————————————————————

export async function getPeopleForAgency(
  agencyId: string
): Promise<PeopleData> {

  try {
    return await withAgencyStaffAccess(agencyId, async (actor) => {
      const [staffRes, adminsRes, coordsRes] = await Promise.all([
        getAgencyKeyStaff(agencyId),
        getAgencyAdmins(agencyId),
        getAgencyCareCoordinators(agencyId),
      ])

      const err = staffRes.error || adminsRes.error || coordsRes.error
      if (err)
        return {
          keyStaff: [],
          admins: [],
          coordinators: [],
          error: err.message,
        }

      // Login requires both an active profile and an active exact agency-role row.
      // Fetch profile state once; the people table combines it with each role-row status.
      const userIds = [
        ...((adminsRes.data ?? [])
          .map((a) => a.user_id)
          .filter(Boolean) as string[]),
        ...((coordsRes.data ?? [])
          .map((c) => c.user_id)
          .filter(Boolean) as string[]),
        ...((staffRes.data ?? [])
          .map((s: { user_profile_id?: string | null }) => s.user_profile_id)
          .filter(Boolean) as string[]),
      ]
      const isActiveByUserId = new Map<string, boolean>()
      const identities = new Map<
        string,
        { full_name: string | null; phone: string | null; email: string | null; role:string }
      >()
      if (userIds.length > 0) {
        const profiles = await sql<
          {
            id: string
            is_active: boolean
            full_name: string | null
            phone: string | null
            email: string | null
            role: string
          }[]
        >`
      SELECT id, is_active,full_name,phone,email,role FROM user_profiles WHERE id = ANY(${userIds}::uuid[])
        AND agency_id=${agencyId}::uuid AND role IN ('company_owner','care_coordinator','staff_member')
    `
        profiles.forEach((p) => {
          isActiveByUserId.set(p.id, p.is_active)
          identities.set(p.id, p)
        })
      }

      const admins: RawAdmin[] = (adminsRes.data ?? []).map((a) => ({
        ...a,
        is_active: a.user_id ? (isActiveByUserId.get(a.user_id) ?? null) : null,
      })) as RawAdmin[]

      const coordinators: RawCoordinator[] = (coordsRes.data ?? []).map(
        (c) => ({
          ...c,
          is_active: c.user_id
            ? (isActiveByUserId.get(c.user_id) ?? null)
            : null,
        })
      ) as RawCoordinator[]

      const keyStaff: RawKeyStaff[] = (staffRes.data ?? []).map((s) => ({
        ...(s as Omit<RawKeyStaff, 'is_active'>),
        is_active: s.user_profile_id
          ? (isActiveByUserId.get(s.user_profile_id) ?? null)
          : null,
      }))

      try {
        await sql`
      INSERT INTO public.audit_log (agency_id, table_name, record_id, action, performed_by_user_id, details)
      VALUES (${agencyId}::uuid, 'agency_key_staff', NULL, 'READ', ${actor.id}::uuid,
        ${JSON.stringify({ operation: 'read_agency_people' })}::jsonb)
    `
      } catch {
        return {
          keyStaff: [],
          admins: [],
          coordinators: [],
          error: 'Unable to record people-directory access',
        }
      }

      return {
        keyStaff: keyStaff
          .filter(
            (row) => !row.user_profile_id || identities.has(row.user_profile_id)
          )
          .map((row) => {
            const p = row.user_profile_id
              ? identities.get(row.user_profile_id)
              : undefined
            return p
              ? {
                  ...row,
                  full_legal_name: p.full_name,
                  telephone: p.phone,
                  email: p.email,
                }
              : row
          }),
        admins: admins
          .filter((row) => !row.user_id || identities.get(row.user_id)?.role==='company_owner')
          .map((row) => {
            const p = row.user_id ? identities.get(row.user_id) : undefined
            return p
              ? {
                  ...row,
                  contact_name: p.full_name,
                  contact_phone: p.phone,
                  contact_email: p.email,
                }
              : row
          }),
        coordinators: coordinators
          .filter((row) => !row.user_id || identities.get(row.user_id)?.role==='care_coordinator')
          .map((row) => {
            const p = row.user_id ? identities.get(row.user_id) : undefined
            if (!p) return row
            const name = (p.full_name ?? '').split(' ')
            return {
              ...row,
              first_name: name[0] ?? '',
              last_name: name.slice(1).join(' '),
              phone: p.phone,
              email: p.email ?? '',
            }
          }),
        error: null,
        viewer: {
          id: actor.id,
          role: actor.role ?? '',
          canReadPersonnel: [
            'admin',
            'company_owner',
            'care_coordinator',
          ].includes(actor.role),
          canManageAccess: ['admin', 'company_owner'].includes(actor.role),
        },
      }
    })
  } catch (error) {
    return {
      keyStaff: [],
      admins: [],
      coordinators: [],
      error: error instanceof Error && error.message==='Forbidden' ? 'Forbidden' : 'Unable to load agency people.',
    }
  }
}
