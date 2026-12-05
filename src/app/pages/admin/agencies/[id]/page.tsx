import { redirect } from 'next/navigation'
import { requireAdmin } from '@/lib/auth-helpers'
import { withPlatformActor } from '@/lib/repositories/platform-application-dashboard'
import sql from '@/db'
import * as q from '@/lib/supabase/query'
import { normalizeAgencyAdminIds } from '@/lib/agency-admin-ids'
import AgencyDetailContent from '@/components/AgencyDetailContent'
import { agencyBranchesEnabled } from '@/lib/agency-branches'
import { websiteLeadIntegrationEnabled } from '@/lib/features/website-lead-integration'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { reportDatabaseDiagnostic } from '@/lib/observability/database-diagnostics'

export default async function AdminAgencyDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  await requireAdmin()
  const { id } = await params
  if (!z.uuid().safeParse(id).success) redirect('/pages/admin/agencies')
  const shell = await withPlatformActor(['admin'], async (actor) => {
    const { data: agency, error } = await q.getAgencyById(id)
    if (error) throw new Error('Unable to load agency.')
    if (!agency) return null
    const adminIds = normalizeAgencyAdminIds(agency.agency_admin_ids as string[] | string | null)
    if (adminIds.length > 500)
      throw new Error('Agency summary exceeds supported size.')
    const { data: admins, error: adminError } = adminIds.length
      ? await q.getAgencyAdminsByIds(adminIds)
      : { data: [], error: null }
    if (adminError) throw new Error('Unable to load agency summary.')
    await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES(${id}::uuid,'agencies',${id}::uuid,'READ',${actor.id}::uuid,'{"operation":"read_agency_summary"}'::jsonb)`
    return { agency, admins }
  }).catch(error=>{
    reportDatabaseDiagnostic('admin-agency-shell','failed',error)
    throw new Error('Unable to load agency. Please try again.')
  })
  if (!shell) redirect('/pages/admin/agencies')
  return (
    <AgencyDetailContent
      agency={shell.agency}
      agencyAdmins={shell.admins ?? []}
      licenses={[]}
      availableAdmins={[]}
      certificationCategoryOptions={[]}
      backPath="/pages/admin/agencies"
      canEdit
      deferredAdmin
      serverReadRevision={randomUUID()}
      branchesEnabled={agencyBranchesEnabled()}
      canManageIntegrations={websiteLeadIntegrationEnabled()}
    />
  )
}
