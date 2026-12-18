import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { withUserContext } from '@/db'
import VisitManagementContent from '@/components/VisitManagementContent'
import FeatureGate from '@/components/FeatureGate'
import { fetchVisitAssignmentDashboardData, getPendingAssignmentRequestCountForBadge } from '@/lib/visit-assignment-dashboard'
import { fetchVisitListPage } from '@/lib/visit-all-visits-dashboard'
import { caregiverRequestKindSchema, caregiverRequestPageParam } from '@/lib/schemas/visit-list'
import { requireAgencyCapability } from '@/lib/feature-access'
import FeatureLockedPage from '@/components/FeatureLockedPage'
import { todayPacificDate } from '@/lib/pct-week-horizon'
import { z } from 'zod'

const weekParam = z.iso.date()

export default async function CareVisitsPage({ searchParams }: {
  searchParams: Promise<{ tab?: string | string[]; week?: string | string[]; view?: string | string[];
    subtab?: string | string[]; requestPage?: string | string[] }>
}) {
  const session = await getSession()

  if (!session) {
    redirect('/pages/auth/login')
  }
  try {
    await requireAgencyCapability('care_operations')
  } catch {
    return <FeatureLockedPage capabilityKey="care_operations" />
  }

  const { tab, week, view, subtab, requestPage } = await searchParams
  const showRequests = tab === 'requests'
  const startDate = weekParam.safeParse(week).data ?? todayPacificDate()
  const visitView = view === 'list' ? 'list' : 'calendar'
  const agencyId = session.profile?.agency_id ?? ''
  const role = session.profile?.role ?? ''
  const canManageNotes =
    role === 'company_owner' || role === 'care_coordinator'

  const dashboard = showRequests
    ? await fetchVisitAssignmentDashboardData(
      caregiverRequestKindSchema.safeParse(subtab).data ?? 'assignment',
      caregiverRequestPageParam.safeParse(requestPage).data ?? 0
    ).catch(() => null)
    : null
  const [visitData, pendingRequestCount] = showRequests ? [null, undefined] : await Promise.all([
    fetchVisitListPage({ week: startDate }, true, visitView),
    withUserContext(session.user.id, role, agencyId || null, () => getPendingAssignmentRequestCountForBadge(agencyId || null)).catch(() => undefined),
  ])
  const loadError = showRequests
    ? (dashboard ? undefined : 'Unable to load caregiver requests.')
    : visitData?.error ?? undefined

  return (
    <FeatureGate capability="care_operations" agencyId={agencyId || null}>
    <Suspense fallback={<div className="p-6 text-sm text-gray-500">Loading care visits…</div>}>
      <VisitManagementContent
        visits={dashboard?.visits ?? []}
        unassignmentItems={dashboard?.unassignmentItems ?? []}
        allVisits={visitData?.data?.allVisits ?? []}
        allClients={visitData?.data?.filterOptions?.allClients ?? []}
        allCaregivers={visitData?.data?.filterOptions?.allCaregivers ?? []}
        visitListTotal={visitView === 'list' ? visitData?.data?.totalCount : undefined}
        calendarClientTotal={visitView === 'calendar' ? visitData?.data?.totalCount : undefined}
        calendarVisitTotal={visitData?.data?.visitCount}
        resolved={dashboard?.resolved ?? []}
        assignmentApprovedTotal={dashboard?.assignmentApprovedTotal ?? 0}
        assignmentDeclinedTotal={dashboard?.assignmentDeclinedTotal ?? 0}
        unassignmentApprovedTotal={dashboard?.unassignmentApprovedTotal ?? 0}
        unassignmentDeclinedTotal={dashboard?.unassignmentDeclinedTotal ?? 0}
        pendingRequestCount={pendingRequestCount}
        pendingAssignmentTotal={dashboard?.pendingAssignmentTotal}
        pendingUnassignmentTotal={dashboard?.pendingUnassignmentTotal}
        requestPage={dashboard?.page}
        selectedWeek={startDate}
        selectedView={visitView}
        loadError={loadError}
        agencyId={agencyId}
        canManageNotes={canManageNotes}
        canCorrectVisits={role === 'company_owner' || role === 'care_coordinator'}
      />
    </Suspense>
    </FeatureGate>
  )
}
