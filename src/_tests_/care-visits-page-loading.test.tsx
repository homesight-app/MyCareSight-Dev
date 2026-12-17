/** @jest-environment node */
import CareVisitsPage from '@/app/pages/agency/care-visits/page'
import { getSession } from '@/lib/auth'
import { fetchVisitListPage } from '@/lib/visit-all-visits-dashboard'
import { fetchVisitAssignmentDashboardData, getPendingAssignmentRequestCountForBadge } from '@/lib/visit-assignment-dashboard'

jest.mock('@/db', () => ({ withUserContext: (_user: string, _role: string, _agency: string, run: () => unknown) => run() }))
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('@/lib/feature-access', () => ({ requireAgencyCapability: jest.fn() }))
jest.mock('@/components/FeatureGate', () => () => null)
jest.mock('@/components/FeatureLockedPage', () => () => null)
jest.mock('@/components/VisitManagementContent', () => () => null)
jest.mock('@/lib/visit-all-visits-dashboard', () => ({ fetchVisitListPage: jest.fn() }))
jest.mock('@/lib/visit-assignment-dashboard', () => ({
  fetchVisitAssignmentDashboardData: jest.fn(),
  getPendingAssignmentRequestCountForBadge: jest.fn(),
}))

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getSession).mockResolvedValue({
    user: { id: 'operator' }, profile: { role: 'company_owner', agency_id: 'test-agency' },
  } as Awaited<ReturnType<typeof getSession>>)
  jest.mocked(fetchVisitListPage).mockResolvedValue({ data: { allVisits: [], page: 0, totalCount: 0, visitCount: 0, filterOptions: null }, error: null })
  jest.mocked(getPendingAssignmentRequestCountForBadge).mockResolvedValue(3)
  jest.mocked(fetchVisitAssignmentDashboardData).mockResolvedValue({
    visits: [], unassignmentItems: [], resolved: [], assignmentApprovedTotal: 0,
    assignmentDeclinedTotal: 0, unassignmentApprovedTotal: 0, unassignmentDeclinedTotal: 0,
    pendingAssignmentTotal: 0, pendingUnassignmentTotal: 0, page: 0,
  })
})

test('calendar loads only the first client page of the selected week without loading request details', async () => {
  await CareVisitsPage({ searchParams: Promise.resolve({ week: '2026-12-29' }) })
  expect(fetchVisitListPage).toHaveBeenCalledWith({ week: '2026-12-29' }, true, 'calendar')
  expect(getPendingAssignmentRequestCountForBadge).toHaveBeenCalledWith('test-agency')
  expect(fetchVisitAssignmentDashboardData).not.toHaveBeenCalled()
})

test('opening one caregiver request queue skips visit cards and the independent badge query', async () => {
  await CareVisitsPage({ searchParams: Promise.resolve({ tab: 'requests', view: 'list', subtab: 'unassignment', requestPage: '2' }) })
  expect(fetchVisitAssignmentDashboardData).toHaveBeenCalledWith('unassignment', 2)
  expect(fetchVisitListPage).not.toHaveBeenCalled()
  expect(getPendingAssignmentRequestCountForBadge).not.toHaveBeenCalled()
})

test('the list loads only the first page of the selected week', async () => {
  await CareVisitsPage({ searchParams: Promise.resolve({ view: 'list', week: '2026-12-29' }) })
  expect(fetchVisitListPage).toHaveBeenCalledWith({ week: '2026-12-29' }, true, 'list')
})
