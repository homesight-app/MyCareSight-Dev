import 'server-only'
import sql from '@/db'
import { withAgencyStaffAccess } from './agency-staff-access'
import { assertAgencyCapability } from '@/lib/feature-access'
import {
  caregiverDirectorySchema,
  type CaregiverDirectoryRow,
} from '@/lib/schemas/caregiver-directory'

export async function readCaregiverDirectory(
  agencyId: string,
  input: unknown = {},
) {
  const params = caregiverDirectorySchema.parse(input)
  return withAgencyStaffAccess(agencyId, async (actor) => {
    if (actor.role !== 'admin' && actor.role !== 'expert')
      await assertAgencyCapability(agencyId, 'caregiver_management')
    const term = '%' + params.search.replace(/[\\%_]/g, '\\$&') + '%'
    const search = sql`(concat(first_name,' ',last_name) ILIKE ${term} OR email ILIKE ${term} OR coalesce(nullif(job_title,''),role) ILIKE ${term})`
    const status =
      params.status === 'active' ? sql`status='active'` : sql`status<>'active'`
    const [counts] = await sql<{ total: number; inactive: number }[]>`SELECT
      count(*) FILTER(WHERE ${status} AND ${search})::integer AS total,
      count(*) FILTER(WHERE status<>'active')::integer AS inactive
      FROM public.caregiver_members WHERE agency_id=${agencyId}::uuid`
    const total = Number(counts.total),
      page = Math.min(params.page, Math.max(0, Math.ceil(total / 50) - 1))
    const column = {name:sql`concat(first_name,' ',last_name)`,role:sql`coalesce(nullif(job_title,''),role)`,
      phone:sql`phone`,email:sql`email`,status:sql`status`}[params.sortKey]
    const direction = params.sortDir === 'desc' ? sql`DESC` : sql`ASC`
    const rows: CaregiverDirectoryRow[] = await sql<
      CaregiverDirectoryRow[]
    >`SELECT id,user_id,first_name,last_name,email,phone,role,job_title,status
      FROM public.caregiver_members WHERE agency_id=${agencyId}::uuid AND ${status} AND ${search}
      ORDER BY ${column} ${direction} NULLS LAST,id ${direction} LIMIT 50 OFFSET ${page * 50}`
    await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES(${agencyId}::uuid,'caregiver_members',NULL,'READ',${actor.id}::uuid,
        '{"operation":"read_agency_caregiver_directory"}'::jsonb)`
    return {
      rows,
      totalCount: total,
      inactiveCount: Number(counts.inactive),
      page,
      pageSize: 50,
    }
  })
}
