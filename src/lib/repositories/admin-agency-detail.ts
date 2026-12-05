import 'server-only'
import sql from '@/db'
import { withPlatformActor } from './platform-application-dashboard'
import { adminAgencyDetailRequest } from '@/lib/schemas/admin-agency-detail'
import type { AdminAgencyDetailData } from '@/lib/admin-agency-detail'
import * as q from '@/lib/supabase/query'
import { getConfigurationValues } from '@/app/actions/configuration-values'
import { websiteLeadIntegrationEnabled } from '@/lib/features/website-lead-integration'
import { listLeadIntegrationCredentials } from './lead-integrations'
import { normalizeDatabaseRows } from '@/lib/database-date-contract'

const unwrap = <T>(result: { data: T | null; error?: unknown }) => {
  if (result.error) throw new Error('Read unavailable')
  return result.data
}
const bounded = <T>(rows: T[] | null) => {
  if ((rows?.length ?? 0) > 500)
    throw new Error('Reference collection exceeds supported size')
  return rows ?? []
}

/** Only the selected surface is queried. Primary collections are 50-row server pages. */
export async function readAdminAgencyDetail(
  input: unknown
): Promise<AdminAgencyDetailData> {
  const p = adminAgencyDetailRequest.parse(input)
  return withPlatformActor(['admin'], async (actor) => {
    const [agency] =
      await sql`SELECT id FROM public.agencies WHERE id=${p.agencyId}::uuid`
    if (!agency) throw new Error('Agency unavailable')
    const direction = p.sortDir === 'desc' ? sql`DESC` : sql`ASC`
    const term = '%' + p.search.trim().replace(/[\\%_]/g, '\\$&') + '%'
    let result: AdminAgencyDetailData = {}
    if (p.surface === 'licenses') {
      const soon = sql`(l.expiry_date::timestamp AT TIME ZONE 'UTC')>now() AND (l.expiry_date::timestamp AT TIME ZONE 'UTC')<now()+interval '90 days'`
      const base = sql`l.agency_id=${p.agencyId}::uuid`
      const filter = sql`${base} AND (l.license_name ILIKE ${term} OR l.state ILIKE ${term} OR l.license_number ILIKE ${term})
        AND (${p.category}='all' OR cat.name=${p.category}) AND (
          ${p.status}='all' OR (${p.status}='active' AND l.status='active' AND NOT coalesce((${soon}),false))
          OR (${p.status}='expiring' AND l.status='active' AND (${soon})) OR (${p.status}='expired' AND l.status='expired'))`
      const [counts] = await sql<
        { active: number; expiring: number; expired: number }[]
      >`SELECT
        count(*) FILTER(WHERE l.status='active' AND NOT coalesce((${soon}),false))::integer AS active,
        count(*) FILTER(WHERE l.status='active' AND (${soon}))::integer AS expiring,
        count(*) FILTER(WHERE l.status='expired')::integer AS expired FROM public.licenses l WHERE ${base}`
      const [count] = await sql<
        { total: number }[]
      >`SELECT count(*)::integer AS total FROM public.licenses l
        LEFT JOIN configuration_values cat ON cat.id=l.category_id WHERE ${filter}`
      const columns = {
        name: sql`l.license_name`,
        state: sql`coalesce(l.state,'')`,
        number: sql`coalesce(l.license_number,'')`,
        activated: sql`coalesce(l.activated_date::text,'')`,
        expires: sql`coalesce(l.expiry_date::text,'')`,
        status: sql`l.status`,
        progress: sql`l.license_name`,
        items: sql`l.license_name`,
      }
      const rows =
        await sql`SELECT l.id,l.license_name,l.license_number,l.state,l.status,l.activated_date,l.first_issued_date,
        l.expiry_date,l.renewal_due_date,l.issuing_body,l.previous_version_id,l.created_at,
        json_build_object('id',cat.id,'name',cat.name) AS category
        FROM public.licenses l LEFT JOIN configuration_values cat ON cat.id=l.category_id WHERE ${filter}
        ORDER BY ${columns[p.sortKey]} ${direction},l.id ${direction} LIMIT 50 OFFSET ${p.page * 50}`
      const categories = await sql<
        { name: string }[]
      >`SELECT DISTINCT cat.name FROM public.licenses l
        JOIN public.configuration_values cat ON cat.id=l.category_id WHERE ${base} ORDER BY cat.name LIMIT 501`
      result = {
        licenses: normalizeDatabaseRows(rows, {
          dates: [
            'activated_date',
            'first_issued_date',
            'expiry_date',
            'renewal_due_date',
          ],
          timestamps: ['created_at'],
        }) as unknown as AdminAgencyDetailData['licenses'],
        licenseTotal: Number(count.total),
        licenseStats: counts,
        categoryFilters: [
          { value: 'all', label: 'All' },
          ...bounded(categories).map((row) => ({
            value: row.name,
            label: row.name,
          })),
        ],
      }
    }
    if (p.surface === 'programs') {
      // Aggregate per-program counters instead of serializing every playbook item.
      const summary = sql`SELECT a.id,a.application_name,a.state,a.status,a.agency_id,a.assigned_expert_id,a.created_at,
        count(*)::integer AS total,count(*) FILTER(WHERE i.status='approved')::integer AS approved,
        count(*) FILTER(WHERE i.status='not_applicable')::integer AS na,
        CASE WHEN (count(*)-count(*) FILTER(WHERE i.status='not_applicable'))>0
          THEN round(100.0*count(*) FILTER(WHERE i.status='approved')/(count(*)-count(*) FILTER(WHERE i.status='not_applicable'))) ELSE 0 END AS progress
        FROM public.applications a JOIN public.application_playbook_items i ON i.application_id=a.id
        WHERE a.agency_id=${p.agencyId}::uuid GROUP BY a.id`
      const filter = sql`(s.application_name ILIKE ${term} OR s.state ILIKE ${term}) AND (${p.status}='all' OR s.status=${p.status})`
      const columns = {
        name: sql`s.application_name`,
        state: sql`s.state`,
        status: sql`s.status`,
        progress: sql`s.progress`,
        items: sql`s.total`,
        number: sql`s.application_name`,
        activated: sql`s.application_name`,
        expires: sql`s.application_name`,
      }
      const [count] = await sql<
        { total: number }[]
      >`SELECT count(*)::integer AS total FROM public.applications s WHERE s.agency_id=${p.agencyId}::uuid AND ${filter}
        AND EXISTS(SELECT 1 FROM public.application_playbook_items i WHERE i.application_id=s.id)`
      const rows =
        p.sortKey === 'progress' || p.sortKey === 'items'
          ? await sql`WITH summary AS (${summary}) SELECT s.id,s.application_name,s.state,s.status,s.agency_id,s.assigned_expert_id,s.created_at,
        '[]'::json AS application_playbook_items,json_build_object('total',s.total,'approved',s.approved,'notApplicable',s.na) AS progress_summary
        FROM summary s WHERE ${filter} ORDER BY ${columns[p.sortKey]} ${direction},s.id ${direction} LIMIT 50 OFFSET ${p.page * 50}`
          : await sql`WITH selected_page AS (
          SELECT s.id,s.application_name,s.state,s.status,s.agency_id,s.assigned_expert_id,s.created_at
          FROM public.applications s WHERE s.agency_id=${p.agencyId}::uuid AND ${filter}
            AND EXISTS(SELECT 1 FROM public.application_playbook_items i WHERE i.application_id=s.id)
          ORDER BY ${columns[p.sortKey]} ${direction},s.id ${direction} LIMIT 50 OFFSET ${p.page * 50}
        ) SELECT s.id,s.application_name,s.state,s.status,s.agency_id,s.assigned_expert_id,s.created_at,
          '[]'::json AS application_playbook_items,progress.summary AS progress_summary
          FROM selected_page s LEFT JOIN LATERAL (
            SELECT json_build_object('total',count(*),'approved',count(*) FILTER(WHERE status='approved'),
              'notApplicable',count(*) FILTER(WHERE status='not_applicable')) AS summary
            FROM public.application_playbook_items WHERE application_id=s.id
          ) progress ON true ORDER BY ${columns[p.sortKey]} ${direction},s.id ${direction}`
      const statuses = await sql<
        { status: string }[]
      >`SELECT DISTINCT a.status FROM public.applications a
        WHERE a.agency_id=${p.agencyId}::uuid AND EXISTS(SELECT 1 FROM public.application_playbook_items i WHERE i.application_id=a.id) ORDER BY a.status LIMIT 501`
      result = {
        programs: normalizeDatabaseRows(rows, {
          timestamps: ['created_at'],
        }) as unknown as AdminAgencyDetailData['programs'],
        programTotal: Number(count.total),
        programStatuses: bounded(statuses).map((row) => row.status),
      }
    }
    if (p.surface === 'leads') {
      const predicate = sql`lead_type='agency' AND converted_agency_id=${p.agencyId}::uuid`
      const [totals] = await sql<
        {
          totalDeals: number
          totalValue: number
          signedValue: number
          retainerCollected: number
        }[]
      >`SELECT count(*)::integer AS "totalDeals",
        coalesce(sum(price),0)::float8 AS "totalValue",coalesce(sum(price) FILTER(WHERE stage='signed' OR converted_at IS NOT NULL),0)::float8 AS "signedValue",
        coalesce(sum(retainer_amount) FILTER(WHERE retainer_paid_date IS NOT NULL),0)::float8 AS "retainerCollected" FROM public.leads WHERE ${predicate}`
      const rows =
        await sql`SELECT id,contact_first_name,contact_last_name,company_name,service_type,stage,source,price::float8,
        retainer_amount::float8,retainer_paid_date,installment_amount::float8,signed_date,converted_at,created_at
        FROM public.leads WHERE ${predicate} ORDER BY created_at DESC,id DESC LIMIT 50 OFFSET ${p.page * 50}`
      result = {
        agencyLeads: normalizeDatabaseRows(rows, {
          dates: ['retainer_paid_date', 'signed_date'],
          timestamps: ['converted_at', 'created_at'],
        }) as unknown as AdminAgencyDetailData['agencyLeads'],
        leadTotal: Number(totals.totalDeals),
        leadFinancials: totals,
      }
    }
    if (p.surface === 'additional')
      result = {
        activeToken: unwrap(await q.getActiveOnboardingToken(p.agencyId)),
      }
    if (p.surface === 'lead-options') {
      const rows =
        await sql`SELECT id,contact_first_name,contact_last_name,company_name FROM public.leads
        WHERE lead_type='agency' AND converted_agency_id=${p.agencyId}::uuid ORDER BY created_at DESC,id DESC LIMIT 501`
      result = {
        agencyLeads: bounded(
          rows
        ) as unknown as AdminAgencyDetailData['agencyLeads'],
      }
    }
    if (p.surface === 'lead-documents') {
      const rows =
        await sql`SELECT d.id,d.lead_id,d.document_name,d.file_url,d.file_name,d.document_type,d.created_at
        FROM public.lead_documents d JOIN public.leads l ON l.id=d.lead_id
        WHERE l.lead_type='agency' AND l.converted_agency_id=${p.agencyId}::uuid
        ORDER BY d.created_at DESC,d.id DESC LIMIT 501`
      result = {
        agencyLeadDocuments: bounded(
          rows
        ) as unknown as AdminAgencyDetailData['agencyLeadDocuments'],
      }
    }
    if (p.surface === 'plan_access') {
      const [plans] = await sql<
        { count: number }[]
      >`SELECT count(*)::integer AS count FROM public.feature_plans`
      if (Number(plans.count) > 500)
        throw new Error('Reference collection exceeds supported size')
      if (websiteLeadIntegrationEnabled()) {
        const [credentials] = await sql<
          { count: number }[]
        >`SELECT count(*)::integer AS count FROM public.lead_integration_credentials WHERE agency_id=${p.agencyId}::uuid`
        if (Number(credentials.count) > 500)
          throw new Error('Reference collection exceeds supported size')
      }
      result = {
        featurePlans: bounded(unwrap(await q.getFeaturePlans())),
        integrationCredentials: websiteLeadIntegrationEnabled()
          ? await listLeadIntegrationCredentials(p.agencyId)
          : [],
      }
    }
    if (p.surface === 'create-license' || p.surface === 'license-detail') {
      const [categoryCount] = await sql<
        { count: number }[]
      >`SELECT count(*)::integer AS count FROM public.configuration_values v
        JOIN public.configuration_types t ON t.id=v.type_id WHERE t.code='PLAYBOOK_CATEGORY'`
      if (Number(categoryCount.count) > 500)
        throw new Error('Reference collection exceeds supported size')
      const categories = bounded(
        unwrap(await getConfigurationValues('PLAYBOOK_CATEGORY'))
      )
      result.certificationCategoryOptions = categories
        .filter((row) => row.is_active)
        .map((row) => ({ id: row.id, name: row.name }))
      if (p.surface === 'license-detail') {
        if (!p.licenseId) throw new Error('Invalid certification')
        const [count] = await sql<{ docs: number; links: number }[]>`SELECT
          (SELECT count(*) FROM public.license_documents WHERE license_id=${p.licenseId}::uuid)::integer AS docs,
          (SELECT count(*) FROM public.certification_applications WHERE certification_id=${p.licenseId}::uuid)::integer AS links`
        if (Number(count.docs) > 500 || Number(count.links) > 500)
          throw new Error('Certification detail exceeds supported size')
        result.licenseDetail = unwrap(
          await q.getAgencyCertificationsWithHistory(p.agencyId, p.licenseId)
        )?.[0]
        if (!result.licenseDetail) throw new Error('Certification unavailable')
      } else {
        const rows =
          await sql`SELECT a.id,a.application_name,a.status FROM public.applications a WHERE a.agency_id=${p.agencyId}::uuid
          AND EXISTS(SELECT 1 FROM public.application_playbook_items i WHERE i.application_id=a.id) ORDER BY a.created_at DESC,a.id DESC LIMIT 501`
        result.programs = bounded(
          rows
        ) as unknown as AdminAgencyDetailData['programs']
      }
    }
    await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES(${p.agencyId}::uuid,'agencies',${p.agencyId}::uuid,'READ',${actor.id}::uuid,
        ${JSON.stringify({ operation: 'read_admin_agency_surface', surface: p.surface })}::jsonb)`
    return result
  })
}
