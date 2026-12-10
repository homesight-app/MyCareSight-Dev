import { withAuthorizedAgencyLeadListRead } from '@/lib/repositories/agency-lead-reads'
import { ensureAgencyLeadPipeline } from '@/lib/repositories/agency-lead-pipeline'
import { z } from 'zod'
import { agencyBranchesEnabled } from '@/lib/agency-branches'
﻿import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import * as q from '@/lib/supabase/query'
import LeadsContent from '@/components/LeadsContent'
import FeatureGate from '@/components/FeatureGate'
import { AGENCY_LEAD_CONTEXT, type LeadContext } from '@/lib/constants/lead-configs'
import { requireAgencyCapability } from '@/lib/feature-access'
import FeatureLockedPage from '@/components/FeatureLockedPage'
import { buildLeadTaskUrgencyMap } from '@/lib/lead-task-urgency'
import { branchOptionsAction } from '@/app/actions/agency-branches'
import { withLeadPageTimings } from '@/lib/observability/lead-page-timing'

const PAGE_SIZE = 50

export default async function AgencyLeadsPage({
  searchParams,
}: {
  searchParams: Promise<{
    branch?: string; page?: string; q?: string; stage?: string; serviceType?: string
    source?: string; owner?: string; sortKey?: string; sortDir?: string
  }>
}) {
  return withLeadPageTimings(async timing => {
    const session = await timing.measure('session', () => getSession())
    if (!session) redirect('/pages/auth/login')
    try {
      await timing.measure('capability', () => requireAgencyCapability('client_management'))
    } catch {
      return <FeatureLockedPage capabilityKey="client_management" />
    }


    const agencyId = (session!.profile as { agency_id?: string | null } | null)?.agency_id ?? null
    if (!agencyId) redirect('/pages/agency')

    const context: LeadContext = { ...AGENCY_LEAD_CONTEXT, agencyId }

    const params = await searchParams
    const branchesEnabled = agencyBranchesEnabled()
    if (branchesEnabled && params.branch && !z.uuid().safeParse(params.branch).success) return <p role="alert">Invalid branch filter.</p>
    const branchId = branchesEnabled ? params.branch : undefined
    const page        = Math.max(0, parseInt(params.page ?? '0') || 0)
    const search      = params.q ?? ''
    const stageFilter = params.stage ?? 'active'
    const serviceType = params.serviceType ?? 'all'
    const source      = params.source ?? 'all'
    const ownerParam  = params.owner ?? 'all'
    const owner       = ownerParam === 'all' || ownerParam === 'unassigned' || /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ownerParam)
      ? ownerParam : 'all'
    const sortKey     = params.sortKey === 'price' ? 'created_at' : params.sortKey ?? 'created_at'
    const sortDir     = (params.sortDir === 'asc' ? 'asc' : 'desc') as 'asc' | 'desc'

    // Independent authorized reads overlap on the server. Branches retain their own
    // fresh membership/RLS/audit boundary and a local, retryable error result.
    const [initialBranchOptions, { leadsResult, stageCounts, allSources, ownerOptionsResult, agencyStages, leads, taskStatus }] = await Promise.all([
      branchesEnabled ? timing.measure('branches', () => branchOptionsAction()) : undefined,
      timing.measure('authorized-read', () => withAuthorizedAgencyLeadListRead(agencyId, async () => {
        const [leadsResult, stageCounts, allSources, ownerOptionsResult, agencyStagesResult] = await Promise.all([
          timing.measure('rows', () => q.getLeadsPaginated({
            leadType: 'patient', agencyId, page, pageSize: PAGE_SIZE,
            search, stageFilter, serviceType, source, owner, sortKey, sortDir, branchId,
          })),
          timing.measure('counts', () => q.getLeadStageCounts({ leadType: 'patient', agencyId, search, serviceType, source, owner, branchId })),
          timing.measure('sources', () => q.getLeadDistinctSources({ leadType: 'patient', agencyId })),
          timing.measure('owners', () => q.getLeadOwnerOptions({ leadType: 'patient', agencyId })),
          timing.measure('stages', () => ensureAgencyLeadPipeline(agencyId, session!.user.id)),
        ])

        const leads = (leadsResult.data ?? []) as Parameters<typeof LeadsContent>[0]['leads']
        const agencyStages = (agencyStagesResult.data ?? []) as import('@/lib/constants/lead-configs').AgencyLeadStage[]
        const today = new Date().toISOString().slice(0, 10)
        const visibleLeadIds = leads
          .filter(lead => lead.status !== 'archived' && !lead.converted_at)
          .map(lead => lead.id)
        const { data: taskRows } = await timing.measure('tasks', () => q.getLeadTaskStatusByLeadIds(visibleLeadIds, today))
        const taskStatus = buildLeadTaskUrgencyMap(taskRows ?? [], today)

        return { leadsResult, stageCounts, allSources, ownerOptionsResult, agencyStages, leads, taskStatus }
      })),
    ])

    return (
      <FeatureGate capability="client_management" agencyId={agencyId}>
        <LeadsContent
          branchesEnabled={branchesEnabled}
          initialBranchOptions={initialBranchOptions}
          initialBranchFilter={branchId ?? ''}
          leads={leads}
          totalCount={leadsResult.count}
          page={page}
          pageSize={PAGE_SIZE}
          initialSearch={search}
          initialStageFilter={stageFilter}
          initialServiceType={serviceType}
          initialSource={source}
          initialOwner={owner}
          initialSortKey={sortKey}
          initialSortDir={sortDir}
          stageCounts={stageCounts}
          allSources={allSources}
          ownerOptions={ownerOptionsResult.data ?? []}
          context={context}
          stages={agencyStages}
          taskStatus={taskStatus}
        />
      </FeatureGate>
    )
  })
}
