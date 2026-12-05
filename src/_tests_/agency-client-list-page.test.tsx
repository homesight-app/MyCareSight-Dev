import ClientsPage from '@/app/pages/agency/clients/page'
import * as q from '@/lib/supabase/query/patients'
import { withAuthorizedAgencyClientListRead } from '@/lib/repositories/agency-client-reads'

const agency = '76000000-0000-4000-8000-000000000010'
const state = { inContext: false, branchesEnabled: true }
jest.mock('@/lib/auth', () => ({ getSession: jest.fn(async () => ({ user: { id: 'synthetic-owner' }, profile: { role: 'company_owner', agency_id: agency } })) }))
jest.mock('@/lib/feature-access', () => ({ requireAgencyCapability: jest.fn(async () => {}) }))
jest.mock('@/lib/agency-branches', () => ({ agencyBranchesEnabled: () => state.branchesEnabled }))
jest.mock('@/components/ClientsContent', () => () => null)
jest.mock('@/components/FeatureGate', () => () => null)
jest.mock('@/components/FeatureLockedPage', () => () => null)
jest.mock('next/navigation', () => ({ redirect: jest.fn(() => { throw new Error('unexpected redirect') }) }))
jest.mock('@/lib/repositories/agency-client-reads', () => ({
  withAuthorizedAgencyClientListRead: jest.fn(
    async (_agency: string, read: () => Promise<unknown>) => {
  expect(state.inContext).toBe(false)
  state.inContext = true
  try { return await read() } finally { state.inContext = false }
},
  ),
}))
jest.mock('@/lib/supabase/query/patients', () => ({
  getPatientsByAgencyId: jest.fn(async () => { expect(state.inContext).toBe(true); return { data: [], count: 0, error: null } }),
  getPatientCountsByAgencyId: jest.fn(async () => { expect(state.inContext).toBe(true); return { active: 0, total: 0 } }),
}))
beforeEach(() => { jest.clearAllMocks(); state.branchesEnabled = true })

test.each(['in_progress','active','on_hold','inactive'])('filters %s in the bounded server query', async status => {
  await ClientsPage({searchParams:Promise.resolve({status})})
  expect(q.getPatientsByAgencyId).toHaveBeenCalledWith(agency,expect.objectContaining({status,pageSize:50,page:0}))
})

test('old Intake bookmarks use In-Progress and invalid status input falls back safely',async()=>{
  await ClientsPage({searchParams:Promise.resolve({status:'pending'})})
  expect(q.getPatientsByAgencyId).toHaveBeenLastCalledWith(agency,expect.objectContaining({status:'in_progress'}))
  await ClientsPage({searchParams:Promise.resolve({status:'unsafe-status'})})
  expect(q.getPatientsByAgencyId).toHaveBeenLastCalledWith(agency,expect.objectContaining({status:'active'}))
})

test('the client page keeps authorized context and bounded server sort/filter/page inputs', async () => {
  const result = await ClientsPage({ searchParams: Promise.resolve({ branch: agency, status: 'all', q: 'synthetic', sortKey: 'branch_name', sortDir: 'asc', page: '2' }) })
  expect(withAuthorizedAgencyClientListRead).toHaveBeenCalledWith(
    agency,
    expect.any(Function),
  )
  expect(q.getPatientsByAgencyId).toHaveBeenCalledWith(agency, { page: 2, pageSize: 50, search: 'synthetic', status: 'all', branchId: agency, sortKey: 'branch_name', sortDir: 'asc' })
  expect(result.props.children.props).toMatchObject({ branchesEnabled: true, branchFilter: agency, sortKey: 'branch_name', sortDir: 'asc' })
  expect(state.inContext).toBe(false)
})
test.each(['unexpected;SQL', 'branch_name'])('feature-off/invalid sort=%s safely falls back without schema use', async sortKey => {
  state.branchesEnabled = false
  await ClientsPage({ searchParams: Promise.resolve({ sortKey, sortDir: 'unsafe', branch: 'ignored-when-disabled' }) })
  expect(q.getPatientsByAgencyId).toHaveBeenCalledWith(agency, expect.objectContaining({ branchId: undefined, pageSize: 50, sortKey: 'created_at', sortDir: 'desc' }))
})
test('invalid branch filter returns local feedback before any patient reads', async () => {
  const result = await ClientsPage({ searchParams: Promise.resolve({ branch: 'not-a-uuid' }) })
  expect(result.props.role).toBe('alert')
  expect(q.getPatientsByAgencyId).not.toHaveBeenCalled()
})

test('loads the visible page and filtered count without unused agency summary queries',async()=>{
  await ClientsPage({searchParams:Promise.resolve({})})
  expect(q.getPatientsByAgencyId).toHaveBeenCalledTimes(1)
  expect(q.getPatientCountsByAgencyId).not.toHaveBeenCalled()
})
