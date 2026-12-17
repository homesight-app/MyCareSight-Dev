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
  default: ({
    onOpenChange,
    stackedModal,
  }: {
    onOpenChange?: (open: boolean) => void
    stackedModal?: boolean
  }) => (
    <div data-testid="email-controls" data-stacked={String(stackedModal)}>
      <span>Verified email controls</span>
      <button type="button" onClick={() => onOpenChange?.(true)}>
        Open email editor
      </button>
      <button type="button" onClick={() => onOpenChange?.(false)}>
        Close email editor
      </button>
    </div>
  ),
}))
jest.mock('@/components/ChangePasswordModal', () => ({
  __esModule: true,
  default: ({ onClose }: { onClose: () => void }) => (
    <div role="dialog" aria-label="Change own password">
      <button onClick={onClose}>Close password</button>
    </div>
  ),
}))
jest.mock('@/components/ResetPasswordModal', () => ({
  __esModule: true,
  default: ({ onClose }: { onClose: () => void }) => (
    <div role="dialog" aria-label="Reset account password">
      <button onClick={onClose}>Close password</button>
    </div>
  ),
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
function open(
  canManage = true,
  self = false,
  selectedPerson: Parameters<typeof AgencyPersonEditor>[0]['person'] = person
) {
  const onSuccess = jest.fn(),
    onClose = jest.fn()
  render(
    <AgencyPersonEditor
      isOpen
      onClose={onClose}
      onSuccess={onSuccess}
      agencyId={agencyId}
      person={selectedPerson}
      viewer={{
        id: self
          ? person.userProfileId
          : 'a6000000-0000-4000-8000-000000000001',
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

test('an SSN service error keeps the private and General drafts for a retry with local feedback',async()=>{
  const {onSuccess,onClose}=open()
  fireEvent.change(screen.getByLabelText(/First Name/),{target:{value:'Draft'}})
  fireEvent.click(screen.getByRole('tab',{name:'Employment & Private Details'}))
  const input=await screen.findByLabelText(/SSN/)
  fireEvent.change(input,{target:{value:'000000000'}})
  const error='Unable to securely save the SSN. Please try again or contact support.'
  jest.mocked(saveAgencyPersonAction).mockResolvedValueOnce({success:false,error})
  fireEvent.click(screen.getByRole('button',{name:'Save Changes'}))
  expect(await screen.findByText(error)).toBeVisible()
  expect(input).toHaveValue('000000000')
  expect(onSuccess).not.toHaveBeenCalled();expect(onClose).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('tab',{name:'General'}))
  expect(screen.getByLabelText(/First Name/)).toHaveValue('Draft')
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
  fireEvent.click(screen.getByRole('tab', { name: 'Access & Security' }))
  expect(screen.getByRole('radio', { name: 'Agency Admin' })).toBeDisabled()
  expect(
    screen.queryByRole('button', { name: /Change Password/ })
  ).not.toBeInTheDocument()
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
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() =>
    expect(saveAgencyPersonAction).toHaveBeenCalledWith(
      expect.objectContaining({
        values: expect.objectContaining({ credential: 'company_owner' }),
      })
    )
  )
})

test('General has only person responsibilities and one footer; access choices are radios on their own tab', async () => {
  open()
  expect(screen.getAllByRole('button', { name: 'Save Changes' })).toHaveLength(
    1
  )
  expect(screen.getAllByRole('button', { name: 'Cancel' })).toHaveLength(1)
  expect(screen.queryByRole('radio')).not.toBeInTheDocument()
  expect(screen.queryByText('Verified email controls')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('tab', { name: 'Access & Security' }))
  expect(screen.getByRole('radio', { name: 'Agency Admin' })).toBeChecked()
  fireEvent.click(screen.getByRole('radio', { name: 'Care Coordinator' }))
  expect(screen.getByRole('radio', { name: 'Care Coordinator' })).toBeChecked()
  expect(getPersonnelDetailsAction).not.toHaveBeenCalled()
  expect(screen.getByText('Verified email controls')).toBeVisible()
  fireEvent.click(screen.getByRole('tab', { name: 'General' }))
  expect(screen.queryByRole('radio')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() =>
    expect(saveAgencyPersonAction).toHaveBeenCalledWith(
      expect.objectContaining({
        values: expect.objectContaining({ credential: 'care_coordinator' }),
      })
    )
  )
})

test('self-edit keeps credentials read-only while retaining the own-password flow and draft', async () => {
  const { onClose } = open(true, true)
  fireEvent.change(screen.getByLabelText(/First Name/), {
    target: { value: 'Draft' },
  })
  fireEvent.click(screen.getByRole('tab', { name: 'Access & Security' }))
  expect(screen.getByRole('radio', { name: 'Agency Admin' })).toBeDisabled()
  expect(screen.getByRole('radio', { name: 'Care Coordinator' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Change Password' }))
  expect(
    screen.getByRole('dialog', { name: 'Change own password' })
  ).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(onClose).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Close password' }))
  fireEvent.click(screen.getByRole('tab', { name: 'General' }))
  expect(screen.getByLabelText(/First Name/)).toHaveValue('Draft')
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() =>
    expect(saveAgencyPersonAction).toHaveBeenCalledWith(
      expect.objectContaining({
        values: expect.objectContaining({
          firstName: 'Draft',
          credential: 'company_owner',
        }),
      })
    )
  )
})

test('another-account password operation uses the existing reset flow', () => {
  open()
  fireEvent.click(screen.getByRole('tab', { name: 'Access & Security' }))
  fireEvent.click(screen.getByRole('button', { name: /Change Password/ }))
  expect(
    screen.getByRole('dialog', { name: 'Reset account password' })
  ).toBeVisible()
  expect(saveAgencyPersonAction).not.toHaveBeenCalled()
})

test('the email modal pauses the person editor without discarding its draft or closing on Escape', () => {
  const { onClose } = open()
  fireEvent.change(screen.getByLabelText(/First Name/), {
    target: { value: 'Draft' },
  })
  fireEvent.click(screen.getByRole('tab', { name: 'Access & Security' }))
  expect(screen.getByTestId('email-controls')).toHaveAttribute(
    'data-stacked',
    'true'
  )
  fireEvent.click(screen.getByRole('button', { name: 'Open email editor' }))
  expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  expect(screen.getByRole('button', { name: /Change Password/ })).toBeDisabled()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(onClose).not.toHaveBeenCalled()
  expect(saveAgencyPersonAction).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('tab', { name: 'General' }))
  expect(
    screen.getByRole('tab', { name: 'Access & Security' })
  ).toHaveAttribute('aria-selected', 'true')
  fireEvent.click(screen.getByRole('button', { name: 'Close email editor' }))
  fireEvent.click(screen.getByRole('tab', { name: 'General' }))
  expect(screen.getByLabelText(/First Name/)).toHaveValue('Draft')
  expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled()
})

test('an unlinked contact keeps its contact-email editor and defers its available private tab', async () => {
  open(true, false, { ...person, userProfileId: null, credential: null })
  expect(screen.getByLabelText('Email', { exact: true })).toHaveValue(
    person.email
  )
  expect(
    screen.queryByRole('tab', { name: 'Access & Security' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('tab', { name: 'Employment & Private Details' })
  ).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Email', { exact: true }), {
    target: { value: 'contact@example.invalid' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() =>
    expect(saveAgencyPersonAction).toHaveBeenCalledWith(
      expect.objectContaining({
        userProfileId: null,
        values: expect.objectContaining({
          contactEmail: 'contact@example.invalid',
        }),
      })
    )
  )
  expect(getPersonnelDetailsAction).not.toHaveBeenCalled()
})

test('agency administrator edits contact personnel in the same lazy tab and single Save without creating access',async()=>{
  const {onSuccess}=open(true,false,{...person,userProfileId:null,credential:null})
  expect(getPersonnelDetailsAction).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('tab',{name:'Employment & Private Details'}))
  fireEvent.change(await screen.findByLabelText('Job title'),{target:{value:'Contact job title'}})
  expect(getPersonnelDetailsAction).toHaveBeenCalledWith(expect.objectContaining({agencyId,keyStaffId:person.keyStaffId,userProfileId:undefined}))
  fireEvent.click(screen.getByRole('tab',{name:'General'}))
  fireEvent.change(screen.getByLabelText(/First Name/),{target:{value:'Updated'}})
  fireEvent.click(screen.getByRole('tab',{name:'Employment & Private Details'}))
  expect(screen.getByLabelText('Job title')).toHaveValue('Contact job title')
  expect(getPersonnelDetailsAction).toHaveBeenCalledTimes(1)
  expect(screen.getAllByRole('button',{name:'Save Changes'})).toHaveLength(1)
  fireEvent.click(screen.getByRole('button',{name:'Save Changes'}))
  await waitFor(()=>expect(onSuccess).toHaveBeenCalledTimes(1))
  expect(saveAgencyPersonAction).toHaveBeenCalledWith(expect.objectContaining({keyStaffId:person.keyStaffId,userProfileId:null,
    values:expect.objectContaining({firstName:'Updated',credential:''}),personnel:expect.objectContaining({job_title:'Contact job title'})}))
  expect(savePersonnelDetailsAction).not.toHaveBeenCalled()
})

test('coordinators do not see or load the private tab for an unlinked contact',()=>{
  open(false,false,{...person,userProfileId:null,credential:null})
  expect(screen.queryByRole('tab',{name:'Employment & Private Details'})).not.toBeInTheDocument()
  expect(getPersonnelDetailsAction).not.toHaveBeenCalled()
})

test('server field errors select the tab containing the field without dropping the draft', async () => {
  jest.mocked(saveAgencyPersonAction).mockResolvedValueOnce({
    success: false,
    error: 'Check the highlighted fields.',
    fieldErrors: { 'values.credential': ['Synthetic access validation.'] },
  })
  open()
  fireEvent.change(screen.getByLabelText(/First Name/), {
    target: { value: 'Draft' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
  await screen.findByText('Synthetic access validation.')
  expect(
    screen.getByRole('tab', { name: 'Access & Security' })
  ).toHaveAttribute('aria-selected', 'true')
  fireEvent.click(screen.getByRole('tab', { name: 'General' }))
  expect(screen.getByLabelText(/First Name/)).toHaveValue('Draft')
  fireEvent.click(screen.getByRole('tab', { name: 'Access & Security' }))
  fireEvent.change(screen.getByLabelText(/First Name/), {
    target: { value: '' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
  await screen.findByText('First name is required')
  expect(screen.getByRole('tab', { name: 'General' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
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
