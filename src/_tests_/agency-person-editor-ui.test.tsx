import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import AgencyPersonEditor from '@/components/AgencyPersonEditor'
import PersonnelDetailsModal from '@/components/PersonnelDetailsModal'
import {
  getPersonnelDetailsAction,
  savePersonnelDetailsAction,
} from '@/app/actions/personnel-details'
import { saveAgencyPersonAction } from '@/app/actions/agency-person-editor'

jest.mock('@/app/actions/personnel-details', () => ({
  getPersonnelDetailsAction: jest.fn(),
  savePersonnelDetailsAction: jest.fn(),
}))
jest.mock('@/app/actions/agency-person-editor', () => ({
  saveAgencyPersonAction: jest.fn(),
}))
jest.mock('@/components/EmailChangeForm', () => ({
  __esModule: true,
  default: () => <div>Verified email controls</div>,
}))
jest.mock('@/components/ChangePasswordModal', () => ({
  __esModule: true,
  default: () => null,
}))
jest.mock('@/components/ResetPasswordModal', () => ({
  __esModule: true,
  default: () => null,
}))

const agencyId = 'a6000000-0000-4000-8000-000000000003'
const person = {
  keyStaffId: 'a6000000-0000-4000-8000-000000000004',
  userProfileId: 'a6000000-0000-4000-8000-000000000002',
  firstName: 'Synthetic',
  lastName: 'Person',
  fullName: 'Synthetic Person',
  phone: '',
  email: 'synthetic@example.invalid',
  officerRoles: ['legacy_responsibility'],
  credential: 'company_owner' as const,
}
const privateData = {
  birth_date: '',
  hire_date: '',
  job_title: 'Existing title',
  department: '',
  work_location: '',
  ssn_last4: '1234',
  home_address_street: '',
  home_address_city: '',
  home_address_state: '',
  home_address_zip: '',
  can_edit_sensitive: true,
}
function open(canManage = true) {
  const onSuccess = jest.fn(),
    onClose = jest.fn()
  render(
    <AgencyPersonEditor
      isOpen
      onClose={onClose}
      onSuccess={onSuccess}
      agencyId={agencyId}
      person={person}
      viewer={{
        id: 'a6000000-0000-4000-8000-000000000001',
        role: canManage ? 'company_owner' : 'care_coordinator',
        canReadPersonnel: true,
        canManageAccess: canManage,
      }}
    />
  )
  return { onSuccess, onClose }
}
beforeEach(() => {
  jest.clearAllMocks()
  jest
    .mocked(getPersonnelDetailsAction)
    .mockResolvedValue({ success: true, data: privateData })
  jest.mocked(saveAgencyPersonAction).mockResolvedValue({ success: true })
})

test('General saves without requesting private data and preserves an existing legacy role', async () => {
  const { onSuccess } = open()
  expect(getPersonnelDetailsAction).not.toHaveBeenCalled()
  expect(
    screen.getByRole('checkbox', { name: 'legacy_responsibility' })
  ).toBeChecked()
  fireEvent.change(screen.getByLabelText(/First Name/), {
    target: { value: 'Updated' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
  expect(saveAgencyPersonAction).toHaveBeenCalledWith(
    expect.objectContaining({
      values: expect.objectContaining({
        firstName: 'Updated',
        officerRoles: ['legacy_responsibility'],
      }),
    })
  )
  expect(
    jest.mocked(saveAgencyPersonAction).mock.calls[0][0]
  ).not.toHaveProperty('personnel')
  expect(getPersonnelDetailsAction).not.toHaveBeenCalled()
})

test('private details load once, both drafts survive tab switches, and one Save submits both', async () => {
  const { onSuccess } = open()
  fireEvent.change(screen.getByLabelText(/First Name/), {
    target: { value: 'Updated' },
  })
  fireEvent.click(
    screen.getByRole('tab', { name: 'Employment & Private Details' })
  )
  await screen.findByLabelText('Job title')
  fireEvent.change(screen.getByLabelText('Job title'), {
    target: { value: 'Reviewed title' },
  })
  fireEvent.change(screen.getByLabelText('State', { exact: true }), {
    target: { value: 'California' },
  })
  fireEvent.click(screen.getByRole('tab', { name: 'General' }))
  expect(screen.getByLabelText(/First Name/)).toHaveValue('Updated')
  fireEvent.click(
    screen.getByRole('tab', { name: 'Employment & Private Details' })
  )
  expect(screen.getByLabelText('Job title')).toHaveValue('Reviewed title')
  expect(getPersonnelDetailsAction).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
  expect(saveAgencyPersonAction).toHaveBeenCalledTimes(1)
  expect(saveAgencyPersonAction).toHaveBeenCalledWith(
    expect.objectContaining({
      values: expect.objectContaining({ firstName: 'Updated' }),
      personnel: expect.objectContaining({
        job_title: 'Reviewed title',
        home_address_state: 'CA',
      }),
    })
  )
})

test('removing an SSN alone is a dirty change included in the combined save', async () => {
  open()
  fireEvent.click(
    screen.getByRole('tab', { name: 'Employment & Private Details' })
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Remove SSN' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() =>
    expect(saveAgencyPersonAction).toHaveBeenCalledWith(
      expect.objectContaining({
        personnel: expect.objectContaining({ ssn_action: 'clear' }),
      })
    )
  )
})

test('coordinator employment stays read-only while permitted address controls remain editable', async () => {
  jest.mocked(getPersonnelDetailsAction).mockResolvedValue({
    success: true,
    data: { ...privateData, can_edit_sensitive: false },
  })
  open(false)
  expect(screen.getByRole('button', { name: 'Agency Admin' })).toBeDisabled()
  fireEvent.click(
    screen.getByRole('tab', { name: 'Employment & Private Details' })
  )
  expect(await screen.findByLabelText('Job title')).toHaveAttribute('readonly')
  expect(screen.getByLabelText(/Hire date/)).toHaveAttribute('readonly')
  expect(screen.getByLabelText(/Street address/)).not.toHaveAttribute(
    'readonly'
  )
  expect(
    screen.queryByRole('button', { name: 'Remove SSN' })
  ).not.toBeInTheDocument()
})

test('a failed private load never submits blank private fields', async () => {
  jest
    .mocked(getPersonnelDetailsAction)
    .mockResolvedValue({ success: false, error: 'Temporarily unavailable.' })
  open()
  fireEvent.click(
    screen.getByRole('tab', { name: 'Employment & Private Details' })
  )
  await screen.findByText(/Temporarily unavailable/)
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() => expect(saveAgencyPersonAction).toHaveBeenCalledTimes(1))
  expect(
    jest.mocked(saveAgencyPersonAction).mock.calls[0][0]
  ).not.toHaveProperty('personnel')
})

test('the existing standalone caregiver dialog reuses the fields and clears prior save errors when reopened', async () => {
  jest
    .mocked(savePersonnelDetailsAction)
    .mockResolvedValueOnce({ success: false, error: 'Synthetic save outage.' })
    .mockResolvedValue({ success: true })
  const onClose = jest.fn(),
    onSuccess = jest.fn()
  const props = {
    onClose,
    onSuccess,
    target: {
      agencyId,
      caregiverMemberId: 'a6000000-0000-4000-8000-000000000005',
    },
    personName: 'Synthetic Caregiver',
  }
  const { rerender } = render(
    <PersonnelDetailsModal {...props} isOpen={false} />
  )
  expect(getPersonnelDetailsAction).not.toHaveBeenCalled()
  rerender(<PersonnelDetailsModal {...props} isOpen />)
  fireEvent.change(await screen.findByLabelText('Job title'), {
    target: { value: 'Reviewed caregiver title' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Save Details' }))
  await screen.findByText('Synthetic save outage.')
  rerender(<PersonnelDetailsModal {...props} isOpen={false} />)
  rerender(<PersonnelDetailsModal {...props} isOpen />)
  await screen.findByLabelText('Job title')
  expect(screen.queryByText('Synthetic save outage.')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Save Details' }))
  await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
  expect(savePersonnelDetailsAction).toHaveBeenCalledWith(
    props.target,
    expect.objectContaining({ job_title: 'Existing title' })
  )
})
