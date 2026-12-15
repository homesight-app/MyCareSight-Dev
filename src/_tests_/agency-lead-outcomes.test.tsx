import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import AgencyLeadStageSettings from '@/components/AgencyLeadStageSettings'
import LeadPipelineReportPage from '@/app/pages/agency/reports/lead-pipeline/page'
import { getAgencyLeadStages, seedDefaultAgencyLeadStages } from '@/lib/supabase/query/leads'
import { getAgencyLeadStagesAction, reorderAgencyLeadStagesAction } from '@/app/actions/agency-lead-stages'
import { readAgencyLeadStageCounts } from '@/lib/repositories/agency-lead-reads'
import type { AgencyLeadStage } from '@/lib/constants/lead-configs'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/auth', () => ({ getSession: jest.fn(async () => ({ profile: { agency_id: 'synthetic-agency', role: 'company_owner' } })) }))
jest.mock('@/lib/agency-reports-access', () => ({ assertAgencyReportsPageAccess: jest.fn() }))
jest.mock('@/lib/repositories/agency-lead-reads', () => ({ readAgencyLeadStageCounts: jest.fn(async () => ({ data: [{ stage: 'new', count: 2 }, { stage: 'closed_signed', count: 4 }, { stage: 'closed_not_signed', count: 3 }] })) }))
jest.mock('@/lib/supabase/query', () => ({ getAgencyLeadStages: (...args: unknown[]) => jest.requireActual('@/lib/supabase/query/leads').getAgencyLeadStages(...args) }))
jest.mock('@/app/actions/agency-lead-stages', () => ({
  getAgencyLeadStagesAction: jest.fn(async (agencyId: string) => ({
    ...(await jest.requireActual('@/lib/supabase/query/leads').getAgencyLeadStages(agencyId)), success: true,
  })),
  createAgencyLeadStageAction: jest.fn(), updateAgencyLeadStageAction: jest.fn(), deleteAgencyLeadStageAction: jest.fn(),
  reorderAgencyLeadStagesAction: jest.fn(async () => ({ success: true, error: null })),
}))
jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: any) => <>{children}</> }))
jest.mock('next/navigation', () => ({ redirect: jest.fn() }))
jest.mock('@/db', () => ({ __esModule: true, default: (strings: TemplateStringsArray | Record<string, unknown>, ...values: unknown[]) => {
  if (!Array.isArray(strings)) { mockSeeds.push(strings as Record<string, unknown>); return strings }
  return Promise.resolve(strings.join('').includes('SELECT id, agency_id') ? mockStages : [])
} }))

const base = { color: 'bg-gray-100 text-gray-600', is_entry: false, is_won: false, is_lost: false }
const mockStages: AgencyLeadStage[] = [
  { ...base, id: 'entry', key: 'new', label: 'New', sort_order: 0, is_entry: true },
  { ...base, id: 'contacted', key: 'contacted', label: 'Contacted', sort_order: 10 },
  { ...base, id: 'quoted', key: 'quoted', label: 'Custom quote stage', sort_order: 20 },
  { ...base, id: 'won', key: 'closed_signed', label: 'Closed - Won', sort_order: 90, is_won: true },
  { ...base, id: 'lost', key: 'closed_not_signed', label: 'Closed - Lost', sort_order: 91, is_lost: true },
]
const mockSeeds: Record<string, unknown>[] = []
beforeEach(() => { jest.clearAllMocks(); mockSeeds.length = 0 })

test('the shared stage reader normalizes historical labels without changing keys, flags or custom labels', async () => {
  const result = await getAgencyLeadStages('synthetic-agency')
  expect(result.data?.map(stage => stage.label)).toEqual(['New', 'Contacted', 'Custom quote stage', 'Closed – Signed', 'Closed – Not Signed'])
  expect(result.data?.map(({ label, ...identity }) => identity)).toEqual(mockStages.map(({ label, ...identity }) => identity))
  expect(mockStages[3].label).toBe('Closed - Won')
})

test('new agency defaults store the new outcome labels and reporting codes', async () => {
  await seedDefaultAgencyLeadStages('synthetic-agency')
  expect(mockSeeds).toContainEqual(expect.objectContaining({ key: 'closed_signed', label: 'Closed – Signed', is_won: true }))
  expect(mockSeeds).toContainEqual(expect.objectContaining({ key: 'closed_not_signed', label: 'Closed – Not Signed', is_lost: true }))
})

test('the actual report uses new terminology and counts the new persisted outcome codes without losing leads', async () => {
  render(await LeadPipelineReportPage())
  const signedRow = screen.getByText('Closed – Signed', { exact: true }).closest('tr')!
  expect(within(signedRow).getByText('4', { exact: true })).toBeInTheDocument()
  const notSignedRow = screen.getAllByText('Closed – Not Signed', { exact: true }).find(element => element.closest('tr'))!.closest('tr')!
  expect(within(notSignedRow).getByText('3', { exact: true })).toBeInTheDocument()
  expect(screen.getByText('9', { exact: true })).toBeInTheDocument()
  expect(screen.queryByText(/Closed - (Won|Lost)/)).not.toBeInTheDocument()
  expect(screen.queryByText('Lost / Closed')).not.toBeInTheDocument()
})

test.each(['stages', 'counts'])('a failed %s read shows a local error instead of zero report totals', async source => {
  if (source === 'stages') jest.mocked(getAgencyLeadStagesAction).mockResolvedValueOnce({ success: false, error: 'Synthetic private failure', data: null })
  else jest.mocked(readAgencyLeadStageCounts).mockResolvedValueOnce({ data: null, error: { message: 'Synthetic private failure' } })
  render(await LeadPipelineReportPage())
  expect(screen.getByRole('alert')).toHaveTextContent('Unable to load lead pipeline. Please try again.')
  expect(screen.getByRole('link', { name: 'Try again' })).toHaveAttribute('href', '/pages/agency/reports/lead-pipeline')
  expect(screen.queryByText('Total Leads')).not.toBeInTheDocument()
  expect(screen.queryByText('Synthetic private failure')).not.toBeInTheDocument()
})

test('stage settings expose named blue reorder controls and retain locked/boundary ordering rules', async () => {
  render(<AgencyLeadStageSettings agencyId="synthetic-agency" initialStages={mockStages} />)
  expect(screen.getByRole('button', { name: 'Move New up' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Move Closed – Signed down' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Move Closed – Not Signed up' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Move Contacted up' })).toBeDisabled()
  const up = screen.getByRole('button', { name: 'Move Custom quote stage up' })
  expect(up).toBeEnabled()
  expect(up).toHaveClass('text-primary', 'hover:text-primary-hover')
  fireEvent.click(up)
  await waitFor(() => expect(reorderAgencyLeadStagesAction).toHaveBeenCalledWith('synthetic-agency', ['entry', 'quoted', 'contacted', 'won', 'lost']))
  expect(screen.getByRole('button', { name: 'Move Custom quote stage up' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Move Contacted down' })).toBeDisabled()
})
