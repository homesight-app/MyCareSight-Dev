import AgencyLeadsPage from '@/app/pages/agency/leads/page'
import { withAuthorizedAgencyLeadListRead } from '@/lib/repositories/agency-lead-reads'
import * as q from '@/lib/supabase/query'
import { branchOptionsAction } from '@/app/actions/agency-branches'
import { agencyBranchesEnabled } from '@/lib/agency-branches'
import { requireAgencyCapability } from '@/lib/feature-access'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/repositories/agency-lead-pipeline',()=>({ensureAgencyLeadPipeline:jest.fn(async()=>({data:[],error:null}))}))
jest.mock('@/app/actions/agency-branches', () => ({ branchOptionsAction: jest.fn(async () => ({ success: true, data: [] })) }))

const agency = '73000000-0000-4000-8000-000000000002'
const state = { inContext: false }
jest.mock('@/lib/auth', () => ({ getSession: jest.fn(async () => ({ user: { id: '73000000-0000-4000-8000-000000000001' }, profile: { role: 'company_owner', agency_id: agency } })) }))
jest.mock('@/lib/feature-access', () => ({ requireAgencyCapability: jest.fn(async () => {}) }))
jest.mock('@/lib/agency-branches', () => ({ agencyBranchesEnabled: jest.fn(() => true) }))
jest.mock('@/components/AgencyBranchFilter', () => () => null)
jest.mock('@/components/LeadsContent', () => () => null)
jest.mock('@/components/FeatureGate', () => () => null)
jest.mock('@/components/FeatureLockedPage', () => () => null)
jest.mock('next/navigation', () => ({ redirect: jest.fn(() => { throw new Error('unexpected redirect') }) }))
jest.mock('@/lib/repositories/agency-lead-reads', () => ({ withAuthorizedAgencyLeadListRead: jest.fn(async (_agency: string, read: () => Promise<unknown>) => {
  expect(state.inContext).toBe(false)
  state.inContext = true
  try { return await read() } finally { state.inContext = false }
}) }))
jest.mock('@/lib/supabase/query', () => {
  const scoped = (result: unknown) => jest.fn(async () => {
    expect(state.inContext).toBe(true)
    return result
  })
  return {
    getLeadsPaginated: scoped({ data: [{ id: '73000000-0000-4000-8000-000000000004', status: 'active', branch_id: '73000000-0000-4000-8000-000000000009', branch_name: 'Main Branch' }], count: 1 }),
    getLeadStageCounts: scoped({ active: 1 }), getLeadDistinctSources: scoped([]),
    getLeadOwnerOptions: scoped({ data: [] }), getAgencyLeadStages: scoped({ data: [] }), getLeadTaskStatusByLeadIds: scoped({ data: [] }),
  }
})

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(agencyBranchesEnabled).mockReturnValue(true)
  jest.mocked(requireAgencyCapability).mockResolvedValue(undefined as never)
  jest.mocked(branchOptionsAction).mockResolvedValue({ success: true, data: [] })
})

test('the actual agency list page loads its page, metadata and task summary inside one authorized context', async () => {
  await AgencyLeadsPage({ searchParams: Promise.resolve({ sortKey: 'branch_name' }) })
  expect(withAuthorizedAgencyLeadListRead).toHaveBeenCalledTimes(1)
  expect(withAuthorizedAgencyLeadListRead).toHaveBeenCalledWith(agency, expect.any(Function))
  expect(q.getLeadsPaginated).toHaveBeenCalledWith(expect.objectContaining({ agencyId: agency, leadType: 'patient', pageSize: 50, sortKey: 'branch_name' }))
  expect(q.getLeadTaskStatusByLeadIds).toHaveBeenCalledTimes(1)
  expect(state.inContext).toBe(false)
  expect(branchOptionsAction).toHaveBeenCalledTimes(1)
})

test('passes the authorized branch result with the initial page, including a local retryable failure', async () => {
  const seed = { success: false as const, error: 'Unable to load branches.' }
  jest.mocked(branchOptionsAction).mockResolvedValue(seed)
  const result = await AgencyLeadsPage({ searchParams: Promise.resolve({}) })
  expect(result.props.children.props.initialBranchOptions).toBe(seed)
  expect(q.getLeadsPaginated).toHaveBeenCalledTimes(1)
})

test('disabled branches, invalid filters and denied capabilities do not load choices', async () => {
  jest.mocked(agencyBranchesEnabled).mockReturnValue(false)
  const result = await AgencyLeadsPage({ searchParams: Promise.resolve({}) })
  expect(result.props.children.props.initialBranchOptions).toBeUndefined()
  expect(branchOptionsAction).not.toHaveBeenCalled()
  jest.clearAllMocks()
  jest.mocked(agencyBranchesEnabled).mockReturnValue(true)
  await AgencyLeadsPage({ searchParams: Promise.resolve({ branch: 'invalid' }) })
  expect(branchOptionsAction).not.toHaveBeenCalled()
  expect(q.getLeadsPaginated).not.toHaveBeenCalled()
  jest.mocked(requireAgencyCapability).mockRejectedValueOnce(Error('Forbidden'))
  await AgencyLeadsPage({ searchParams: Promise.resolve({}) })
  expect(branchOptionsAction).not.toHaveBeenCalled()
  expect(withAuthorizedAgencyLeadListRead).not.toHaveBeenCalled()
})

test('passes the applied branch to the table filter and normalizes a hidden Price sort',async()=>{
  const branch='73000000-0000-4000-8000-000000000009'
  const result=await AgencyLeadsPage({searchParams:Promise.resolve({branch,sortKey:'price'})})
  expect(result.props.children.props).toMatchObject({branchesEnabled:true,initialBranchFilter:branch,initialSortKey:'created_at'})
  expect(q.getLeadsPaginated).toHaveBeenLastCalledWith(expect.objectContaining({branchId:branch,sortKey:'created_at'}))
})
