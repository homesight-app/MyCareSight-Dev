import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { effectiveCapabilities, hasCapabilityPrerequisites } from '@/lib/constants/feature-keys'
import { featurePlanInputSchema, updateFeaturePlanInputSchema } from '@/lib/schemas/feature-plans'
import PlanManagementContent from '@/components/PlanManagementContent'
import ClientDetailTabs from '@/components/ClientDetailTabs'
import { createPlan } from '@/app/actions/feature-plans'
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))
jest.mock('@/app/actions/feature-plans', () => ({ createPlan: jest.fn(), updatePlan: jest.fn(), deletePlan: jest.fn() }))
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))
const id = '91000000-0000-4000-8000-000000000001'
beforeEach(() => { jest.clearAllMocks(); jest.mocked(createPlan).mockResolvedValue({ success: true, data: { id } }) })

test('create/update schemas reject care-only; runtime never grants the missing dependency', () => {
  const input = { name: 'Synthetic', sortOrder: 0, capabilityKeys: ['care_operations'] }
  expect(featurePlanInputSchema.safeParse(input).success).toBe(false)
  expect(updateFeaturePlanInputSchema.safeParse({ ...input, planId: id }).success).toBe(false)
  expect(featurePlanInputSchema.safeParse({ ...input, capabilityKeys: ['care_operations', 'client_management'] }).success).toBe(true)
  expect(effectiveCapabilities(['care_operations', 'homesights_services'])).toEqual(['homesights_services'])
  expect(effectiveCapabilities(['client_management', 'care_operations'])).toEqual(['client_management', 'care_operations'])
  expect(hasCapabilityPrerequisites(['care_operations'], 'care_operations')).toBe(false)
})
test('plan editor selects and retains Client Management when enabling Care Operations', async () => {
  render(<PlanManagementContent plans={[]} />)
  fireEvent.click(screen.getByRole('button', { name: 'New Plan' }))
  fireEvent.change(screen.getByLabelText(/Plan Name/), { target: { value: 'Synthetic plan' } })
  const care = screen.getByRole('checkbox', { name: /^Care Operations/ })
  const clients = screen.getByRole('checkbox', { name: /^Client Management/ })
  fireEvent.click(care)
  expect(clients).toBeChecked()
  expect(clients).toBeDisabled()
  fireEvent.click(care)
  expect(clients).toBeChecked()
  expect(clients).toBeEnabled()
  fireEvent.click(care)
  fireEvent.click(screen.getByRole('button', { name: 'Create Plan' }))
  await waitFor(() => expect(createPlan).toHaveBeenCalledWith(expect.objectContaining({ capabilityKeys: expect.arrayContaining(['care_operations', 'client_management']) })))
})
test('invalid legacy plan is flagged without adding an entitlement on read', () => {
  render(<PlanManagementContent plans={[{ id, name: 'Synthetic legacy', description: null, sort_order: 0, created_at: '', updated_at: '', plan_capabilities: [{ capability_key: 'care_operations' }] }]} />)
  expect(screen.getByText('Missing Client Management required by Care Operations.')).toBeVisible()
})
test.each([false, true])('three care tabs share one lock rule; Contracts and Overview remain available: care=%s', async canUseCareOperations => {
  const onLocked = jest.fn(), onNavigate = jest.fn()
  render(<ClientDetailTabs activeTab="overview" tabs={[{ id: 'overview', label: 'Overview' }, { id: 'contracts', label: 'Service Contracts' }, { id: 'schedule', label: 'Schedule' }, { id: 'adls', label: 'Non-Skilled Tasks' }, { id: 'skilled-tasks', label: 'Skilled Tasks' }]}
    canUseCareOperations={canUseCareOperations} onLocked={onLocked} onNavigate={onNavigate} />)
  fireEvent.click(screen.getByRole('button', { name: 'Service Contracts' }))
  for (const name of ['Schedule', 'Non-Skilled Tasks', 'Skilled Tasks']) fireEvent.click(screen.getByRole('button', { name: name + (canUseCareOperations ? '' : ' (locked)') }))
  await act(async () => {})
  expect(onLocked).toHaveBeenCalledTimes(canUseCareOperations ? 0 : 3)
  expect(onNavigate).toHaveBeenCalledTimes(canUseCareOperations ? 4 : 1)
  fireEvent.click(screen.getByRole('button', { name: 'Overview' }))
  expect(onNavigate).toHaveBeenLastCalledWith('overview')
})
