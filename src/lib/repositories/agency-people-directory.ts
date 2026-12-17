import 'server-only'
import sql from '@/db'
import { withAgencyStaffAccess } from './agency-staff-access'
import {
  agencyPeopleDirectorySchema,
  type AgencyPersonRow,
} from '@/lib/schemas/agency-people-directory'

/** One authorized snapshot for filtered totals, stable ordering and a 50-row page. */
export async function readAgencyPeopleDirectory(
  agencyId: string,
  input: unknown = {}
) {
  const params = agencyPeopleDirectorySchema.parse(input)
  return withAgencyStaffAccess(agencyId, async (actor) => {
    const term = '%' + params.search.replace(/[\\%_]/g, '\\$&') + '%'
    const column = {
      name: sql`lower("fullName")`,
      role: sql`"officerRoles"[1]`,
      phone: sql`phone`,
      email: sql`lower(email)`,
      credential: sql`credential`,
      status: sql`status`,
    }[params.sortKey]
    const direction = params.sortDir === 'desc' ? sql`DESC` : sql`ASC`
    const [result] = await sql<
      {
        rows: AgencyPersonRow[]
        total_count: number
        inactive_count: number
        page: number
      }[]
    >`
      WITH staff AS MATERIALIZED (
        SELECT s.id,s.user_profile_id,s.full_legal_name,s.telephone,s.email,s.officer_role,s.officer_roles,
          s.ownership_percentage,s.status,p.id AS account_id,p.full_name AS account_name,p.phone AS account_phone,p.email AS account_email
        FROM public.agency_key_staff s LEFT JOIN public.user_profiles p ON p.id=s.user_profile_id
          AND p.agency_id=s.agency_id AND p.role IN('company_owner','care_coordinator','staff_member')
        -- Include archived contact-only rows without reintroducing historical
        -- linked mirrors as duplicate current account identities.
        WHERE s.agency_id=${agencyId}::uuid
          AND (s.status='active' OR (s.status='inactive' AND s.user_profile_id IS NULL))
          AND (s.user_profile_id IS NULL OR p.id IS NOT NULL)
      ), admins AS MATERIALIZED (
        SELECT DISTINCT ON(coalesce(a.user_id,a.id)) a.id,a.user_id,a.status,
          CASE WHEN p.id IS NOT NULL THEN p.full_name ELSE a.contact_name END AS name,
          CASE WHEN p.id IS NOT NULL THEN p.phone ELSE a.contact_phone END AS phone,
          CASE WHEN p.id IS NOT NULL THEN p.email ELSE a.contact_email END AS email,p.is_active
        FROM public.agency_admins a LEFT JOIN public.user_profiles p ON p.id=a.user_id
          AND p.agency_id=a.agency_id AND p.role='company_owner'
        WHERE a.agency_id=${agencyId}::uuid AND (a.user_id IS NULL OR p.id IS NOT NULL)
        ORDER BY coalesce(a.user_id,a.id),(a.status='active') DESC NULLS LAST,a.id
      ), coordinators AS MATERIALIZED (
        SELECT DISTINCT ON(coalesce(c.user_id,c.id)) c.id,c.user_id,c.status,
          CASE WHEN p.id IS NOT NULL THEN p.full_name ELSE concat_ws(' ',c.first_name,c.last_name) END AS name,
          p.phone,CASE WHEN p.id IS NOT NULL THEN p.email ELSE c.email END AS email,p.is_active
        FROM public.care_coordinators c LEFT JOIN public.user_profiles p ON p.id=c.user_id
          AND p.agency_id=c.agency_id AND p.role='care_coordinator'
        WHERE c.agency_id=${agencyId}::uuid AND (c.user_id IS NULL OR p.id IS NOT NULL)
        ORDER BY coalesce(c.user_id,c.id),(c.status='active') DESC NULLS LAST,c.id
      ), people AS (
        SELECT 'ks-'||s.id AS "rowKey",s.id AS "keyStaffId",s.user_profile_id AS "userProfileId",
          coalesce(CASE WHEN s.account_id IS NOT NULL THEN s.account_name ELSE s.full_legal_name END,'') AS "fullName",
          CASE WHEN s.account_id IS NOT NULL THEN s.account_phone ELSE s.telephone END AS phone,
          CASE WHEN s.account_id IS NOT NULL THEN s.account_email ELSE s.email END AS email,
          s.officer_role AS "officerRole",CASE WHEN cardinality(s.officer_roles)>0 THEN s.officer_roles
            WHEN nullif(s.officer_role,'') IS NOT NULL THEN ARRAY[s.officer_role] ELSE '{}'::text[] END AS "officerRoles",
          s.ownership_percentage AS "ownershipPercentage",a.id AS "adminRecordId",c.id AS "coordinatorRecordId",
          CASE WHEN a.id IS NOT NULL THEN 'company_owner' WHEN c.id IS NOT NULL THEN 'care_coordinator' END AS credential,
          CASE WHEN a.id IS NOT NULL THEN CASE WHEN a.is_active AND a.status='active' THEN 'active' ELSE 'inactive' END
            WHEN c.id IS NOT NULL THEN CASE WHEN c.is_active AND c.status='active' THEN 'active' ELSE 'inactive' END
            ELSE s.status END AS status
        FROM staff s LEFT JOIN admins a ON a.user_id=s.user_profile_id LEFT JOIN coordinators c ON c.user_id=s.user_profile_id
        UNION ALL
        SELECT 'adm-'||a.id,NULL,a.user_id,coalesce(a.name,''),a.phone,a.email,NULL,'{}'::text[],NULL,a.id,NULL,'company_owner',
          CASE WHEN a.is_active IS NULL THEN coalesce(a.status,'active') WHEN a.is_active AND a.status='active' THEN 'active' ELSE 'inactive' END
        FROM admins a WHERE NOT EXISTS(SELECT 1 FROM staff s WHERE s.user_profile_id=a.user_id)
        UNION ALL
        SELECT 'coord-'||c.id,NULL,c.user_id,coalesce(c.name,''),c.phone,c.email,NULL,'{}'::text[],NULL,NULL,c.id,'care_coordinator',
          CASE WHEN c.is_active IS NULL THEN coalesce(c.status,'active') WHEN c.is_active AND c.status='active' THEN 'active' ELSE 'inactive' END
        FROM coordinators c WHERE NOT EXISTS(SELECT 1 FROM staff s WHERE s.user_profile_id=c.user_id)
      ), filtered AS MATERIALIZED (
        SELECT * FROM people WHERE ("fullName" ILIKE ${term} OR coalesce(email,'') ILIKE ${term})
          AND (${params.role}='' OR (${params.role}='__none__' AND cardinality("officerRoles")=0) OR ${params.role}=ANY("officerRoles"))
          AND (${params.credential}='' OR (${params.credential}='__none__' AND credential IS NULL) OR credential=${params.credential})
          AND CASE WHEN ${params.status}='active' THEN status='active' ELSE status<>'active' END
      ), totals AS (
        SELECT count(*)::integer AS total_count FROM filtered
      ), paging AS (
        SELECT total_count,least(${params.page},greatest(0,ceil(total_count/50.0)::integer-1)) AS page FROM totals
      ), current_page AS (
        SELECT * FROM filtered ORDER BY ${column} ${direction} NULLS LAST,"rowKey" ${direction}
        LIMIT 50 OFFSET (SELECT page*50 FROM paging)
      ) SELECT total_count,page,(SELECT count(*)::integer FROM people WHERE status<>'active') AS inactive_count,
        coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY ${column} ${direction} NULLS LAST,"rowKey" ${direction}) FROM current_page p),'[]'::jsonb) AS rows
        FROM paging`
    const rows = result.rows.map((row) => {
      const parts = row.fullName.trim().split(/\s+/)
      return {
        ...row,
        firstName:
          parts.length > 1 ? parts.slice(0, -1).join(' ') : row.fullName,
        lastName: parts.length > 1 ? parts.at(-1)! : '',
      }
    })
    await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES(${agencyId}::uuid,'agency_key_staff',NULL,'READ',${actor.id}::uuid,
        ${sql.json({ operation: 'read_agency_people_page', resource_ids: rows.map((row) => row.keyStaffId ?? row.userProfileId ?? row.rowKey) })}::jsonb)`
    return {
      rows,
      totalCount: result.total_count,
      inactiveCount: result.inactive_count,
      page: result.page,
      pageSize: 50,
      viewer: {
        id: actor.id,
        role: actor.role,
        canReadPersonnel: [
          'admin',
          'company_owner',
          'care_coordinator',
        ].includes(actor.role),
        canManageAccess: ['admin', 'company_owner'].includes(actor.role),
      },
    }
  })
}
