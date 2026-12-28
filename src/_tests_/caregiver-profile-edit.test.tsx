import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import StaffManagementClient from '@/components/StaffManagementClient'
import { saveCaregiverProfileAction } from '@/app/actions/caregiver-pay-rates'
import { getCaregiverPayRateHistoryAction } from '@/app/actions/caregiver-profile'

const refresh = jest.fn()
const push = jest.fn()
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push }),
  useSearchParams: () => new URLSearchParams('tab=caregivers'),
}))
jest.mock('@/app/actions/caregiver-pay-rates', () => ({ saveCaregiverProfileAction: jest.fn() }))
jest.mock('@/app/actions/caregiver-profile', () => ({
  getCaregiverPayRateHistoryAction: jest.fn(),
  getCaregiverSchedulesAction: jest.fn().mockResolvedValue({ data: [], error: null }),
}))
jest.mock('@/app/actions/query-bridge', () => ({ getCaregiverSkillCatalogFromTaskRequirements: jest.fn().mockResolvedValue({ data: [] }) }))
jest.mock('@/app/actions/patients', () => ({ getPatientNamesByIdsAction: jest.fn() }))
jest.mock('@/app/actions/agency-users', () => ({ updateCaregiverStatus: jest.fn() }))
jest.mock('@/components/CaregiverDocumentsPanel', () => ({ CaregiverDocumentsPanel: () => null }))
jest.mock('@/components/InternalNotesPanel', () => () => null)
jest.mock('@/components/AddStaffMemberModal', () => () => null)
jest.mock('@/components/EditCaregiverSkillsModal', () => () => null)
jest.mock('@/components/ManageLicensesModal', () => () => null)
jest.mock('@/components/ManageCaregiverDocumentsModal', () => () => null)
jest.mock('@/components/PersonnelDetailsModal', () => () => null)
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const caregiver = {
  id: '10000000-0000-4000-8000-000000000001', first_name: 'Synthetic', last_name: 'Caregiver',
  email: 'synthetic@example.invalid', role: 'Caregiver', status: 'active', currentPayRate: null,
  phone: '', employee_id: 'TEST-001',
}
const props = {
  staffMembers: [caregiver], staffWithExpiringLicenses: [caregiver], licensesByStaff: {},
  totalStaff: 1, activeStaff: 1, expiringLicenses: 0, staffRoleNames: ['Caregiver'],
  agencyId: '10000000-0000-4000-8000-000000000002', totalCount: 1, page: 0, pageSize: 50,
  initialStatus: 'active', canEditInformation: true,
}
const profileTitle = /Caregiver Profile — Synthetic Caregiver/

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getCaregiverPayRateHistoryAction).mockResolvedValue({ data: [], error: null })
  jest.mocked(saveCaregiverProfileAction).mockResolvedValue({ success: true })
})

function openProfile() {
  fireEvent.click(screen.getByRole('button', { name: 'View Synthetic Caregiver' }))
  expect(screen.getByRole('heading', { name: profileTitle })).toBeInTheDocument()
}

test('direct profile edit uses the existing editor and Cancel returns to the same caregiver', async () => {
  render(<StaffManagementClient {...props} />)
  expect(getCaregiverPayRateHistoryAction).not.toHaveBeenCalled()
  openProfile()
  fireEvent.click(screen.getByRole('button', { name: 'Edit Information' }))
  expect(screen.queryByRole('heading', { name: profileTitle })).not.toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Edit Caregiver' })).toBeInTheDocument()
  expect(screen.getByLabelText(/First Name/)).toHaveValue('Synthetic')
  fireEvent.change(screen.getByLabelText(/First Name/), { target: { value: 'Discarded' } })
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.getByRole('heading', { name: profileTitle })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Edit Caregiver' })).not.toBeInTheDocument()
  expect(saveCaregiverProfileAction).not.toHaveBeenCalled()
  expect(push).not.toHaveBeenCalled()
})

test('save returns to the updated profile and displays its current effective pay rate even off the filtered page', async () => {
  const view = render(<StaffManagementClient {...props} />)
  openProfile()
  await waitFor(() => expect(getCaregiverPayRateHistoryAction).toHaveBeenCalledWith(caregiver.id))
  fireEvent.click(screen.getByRole('button', { name: 'Edit Information' }))
  expect(screen.getByLabelText('Hourly pay')).toHaveValue(null)
  fireEvent.change(screen.getByLabelText(/First Name/), { target: { value: 'Updated' } })
  fireEvent.change(screen.getByLabelText('Hourly pay'), { target: { value: '25.50' } })
  fireEvent.change(screen.getByLabelText('Effective date (for pay change)'), { target: { value: '2020-01-01' } })
  jest.mocked(getCaregiverPayRateHistoryAction).mockResolvedValue({ data: [
    { id: 'new', pay_rate: 25.5, unit_type: 'hour', service_type: null, effective_start: '2020-01-01', effective_end: null, created_at: '2020-01-01' },
    { id: 'future', pay_rate: 99, unit_type: 'hour', service_type: null, effective_start: '2099-01-01', effective_end: null, created_at: '2020-01-01' },
  ], error: null })
  fireEvent.click(screen.getByRole('button', { name: 'Update Caregiver' }))
  await screen.findByRole('heading', { name: /Caregiver Profile — Updated Caregiver/ })
  expect(saveCaregiverProfileAction).toHaveBeenCalledWith(caregiver.id, expect.objectContaining({ first_name: 'Updated', pay_rate_hourly: '25.50', pay_rate_effective_date: '2020-01-01' }))
  expect(refresh).toHaveBeenCalledTimes(1)
  view.rerender(<StaffManagementClient {...props} staffMembers={[]} staffWithExpiringLicenses={[]} totalCount={0} />)
  expect(screen.getByRole('heading', { name: /Caregiver Profile — Updated Caregiver/ })).toBeInTheDocument()
  expect(await screen.findByText('$25.50/hr')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Edit Information' }))
  expect(screen.getByLabelText('Hourly pay')).toHaveValue(25.5)
})

test('read-only profile users do not see an edit action', () => {
  render(<StaffManagementClient {...props} canEditInformation={false} />)
  openProfile()
  expect(screen.queryByRole('button', { name: 'Edit Information' })).not.toBeInTheDocument()
})
