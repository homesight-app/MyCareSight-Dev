import ClientDetailPage from '@/app/pages/agency/clients/[id]/page'
import { getAgencyAllowedCapabilities } from '@/lib/feature-access'
import { getCachedAgencyClientDetailBundle } from '@/lib/server-cache/agency-client-detail-bundle'
import * as q from '@/lib/supabase/query'
jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/auth', () => ({ getSession: jest.fn(async () => ({ user: { id: 'synthetic-user' }, profile: { role: 'company_owner', agency_id: 'synthetic-agency' } })) }))
jest.mock('@/lib/feature-access', () => ({ getAgencyAllowedCapabilities: jest.fn() }))
jest.mock('@/lib/server-cache/agency-client-detail-bundle', () => ({ normalizeAgencyClientDetailTab: (value: string) => value || 'overview', getCachedAgencyClientDetailBundle: jest.fn() }))
jest.mock('@/db', () => ({ withUserContext: async (_user: string, _role: string, _agency: string, run: () => Promise<unknown>) => run() }))
jest.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Error('REDIRECT:' + url) } }))
jest.mock('@/components/ClientDetailContent', () => () => null)
jest.mock('@/components/FeatureLockedPage', () => () => null)
jest.mock('@/lib/supabase/query', () => ({ getPatientAddresses: jest.fn(async () => ({ data: [], error: null })) }))
const load = (tab = 'overview') => ClientDetailPage({ params: Promise.resolve({ id: 'synthetic-patient' }), searchParams: Promise.resolve({ tab }) })
beforeEach(() => { jest.clearAllMocks(); jest.mocked(getAgencyAllowedCapabilities).mockResolvedValue(['client_management']) })
test.each(['schedule','adls','skilled-tasks'])('direct %s links are blocked before any patient or task payload loads', async tab => {
  await expect(load(tab)).rejects.toThrow('REDIRECT:/pages/agency/clients/synthetic-patient')
  expect(getCachedAgencyClientDetailBundle).not.toHaveBeenCalled()
  expect(q.getPatientAddresses).not.toHaveBeenCalled()
})
test('a missing Client Management entitlement blocks the record itself before payload loading', async () => {
  jest.mocked(getAgencyAllowedCapabilities).mockResolvedValue([])
  const result = await load()
  expect(result.props.capabilityKey).toBe('client_management')
  expect(getCachedAgencyClientDetailBundle).not.toHaveBeenCalled()
})

test('Client Management alone permits a direct Service Contracts link', async () => {
  jest.mocked(getCachedAgencyClientDetailBundle).mockResolvedValue({client:{id:'synthetic-patient'}} as Awaited<ReturnType<typeof getCachedAgencyClientDetailBundle>>)
  await load('contracts')
  expect(getCachedAgencyClientDetailBundle).toHaveBeenCalledWith('synthetic-patient','synthetic-user','contracts')
  expect(q.getPatientAddresses).not.toHaveBeenCalled()
})

test('a contracts link still requires Client Management',async()=>{
  jest.mocked(getAgencyAllowedCapabilities).mockResolvedValue([])
  const result=await load('contracts')
  expect(result.props.capabilityKey).toBe('client_management')
  expect(getCachedAgencyClientDetailBundle).not.toHaveBeenCalled()
})
