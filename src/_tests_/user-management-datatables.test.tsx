/** @jest-environment jsdom */
import { StrictMode } from 'react'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import AgencyPeopleTab from '@/components/AgencyPeopleTab'
import AgencyCaregiversTab from '@/components/AgencyCaregiversTab'
import StaffManagementClient from '@/components/StaffManagementClient'
import { getAgencyPeopleDirectory } from '@/app/actions/agency-people'
import {
  getAgencyCaregiverDirectory,
  updateAgencyAdminStatus,
  updateCaregiverStatus,
} from '@/app/actions/agency-users'
import type { AgencyPersonRow } from '@/lib/schemas/agency-people-directory'

const push = jest.fn(),
  refresh = jest.fn()
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh }),
  useSearchParams: () => new URLSearchParams('tab=caregivers'),
}))
jest.mock('@/app/actions/agency-people', () => ({
  getAgencyPeopleDirectory: jest.fn(),
}))
jest.mock('@/app/actions/agency-users', () => ({
  getAgencyCaregiverDirectory: jest.fn(),
  updateAgencyAdminStatus: jest.fn(),
  updateCareCoordinatorStatus: jest.fn(),
  updateCaregiverStatus: jest.fn(),
  createAndLinkAgencyAdmin: jest.fn(),
  addCareCoordinatorForAgency: jest.fn(),
  promoteKeyStaffToUser: jest.fn(),
  addCaregiverForAgency: jest.fn(),
  updateCaregiverProfile: jest.fn(),
}))
jest.mock('@/app/actions/agency-onboarding', () => ({
  addKeyStaffWithRoles: jest.fn(),
}))
jest.mock('@/components/AgencyPersonEditor', () => ({
  __esModule: true,
  default: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div role="dialog" aria-label="Person editor" /> : null,
}))
jest.mock('@/components/AddStaffMemberModal', () => ({
  __esModule: true,
  default: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div role="dialog" aria-label="Add caregiver" /> : null,
}))
jest.mock('@/components/ViewStaffDetailsModal', () => ({
  __esModule: true,
  default: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div role="dialog" aria-label="Caregiver profile" /> : null,
}))
jest.mock('@/components/EditStaffModal', () => () => null)
jest.mock('@/components/EditCaregiverSkillsModal', () => () => null)
jest.mock('@/components/ManageLicensesModal', () => () => null)
jest.mock('@/components/ManageCaregiverDocumentsModal', () => () => null)
jest.mock('@/components/PersonnelDetailsModal', () => () => null)
jest.mock('@/components/ResetPasswordModal', () => () => null)
const A = '65000000-0000-4000-8000-000000000001',
  B = '65000000-0000-4000-8000-000000000002'
const person: AgencyPersonRow = {
  rowKey: 'ks-10',
  keyStaffId: '65000000-0000-4000-8000-000000000010',
  userProfileId: '65000000-0000-4000-8000-000000000011',
  firstName: 'Synthetic',
  lastName: 'Person',
  fullName: 'Synthetic Person',
  phone: null,
  email: 'person@example.invalid',
  officerRole: 'president',
  officerRoles: ['president'],
  ownershipPercentage: null,
  credential: 'company_owner',
  adminRecordId: '65000000-0000-4000-8000-000000000012',
  coordinatorRecordId: null,
  status: 'active',
}
const people = (rows = [person], total = rows.length, page = 0) => ({
  data: {
    rows,
    totalCount: total,
    inactiveCount: 0,
    page,
    pageSize: 50,
    viewer: {
      id: A,
      role: 'company_owner',
      canReadPersonnel: true,
      canManageAccess: true,
    },
  },
  error: null,
})
const caregiver = {
  id: '65000000-0000-4000-8000-000000000020',
  user_id: person.userProfileId,
  first_name: 'Synthetic',
  last_name: 'Caregiver',
  email: 'caregiver@example.invalid',
  phone: null,
  role: 'Caregiver',
  job_title: null,
  status: 'active',
}
const caregivers = (page = 0) => ({
  data: {
    rows: [caregiver],
    totalCount: 101,
    inactiveCount: 2,
    page,
    pageSize: 50,
  },
  error: null,
})
const staffProps = {
  staffMembers: [caregiver],
  staffWithExpiringLicenses: [caregiver],
  licensesByStaff: {},
  totalStaff: 101,
  activeStaff: 99,
  expiringLicenses: 0,
  staffRoleNames: ['Caregiver'],
  agencyId: A,
  totalCount: 101,
  page: 1,
  pageSize: 50,
  initialStatus: 'active',
}
beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getAgencyPeopleDirectory).mockResolvedValue(people())
  jest.mocked(getAgencyCaregiverDirectory).mockResolvedValue(caregivers())
  jest.mocked(updateAgencyAdminStatus).mockResolvedValue({ error: null })
  jest.mocked(updateCaregiverStatus).mockResolvedValue({ error: null })
})
afterEach(() => {
  cleanup()
  jest.useRealTimers()
})

test('People uses one shared toolbar and opens its existing editor through the row or primary button', async () => {
  render(
    <StrictMode>
      <AgencyPeopleTab agencyId={A} />
    </StrictMode>
  )
  const open = await screen.findByRole('button', {
    name: 'Edit Synthetic Person',
  })
  expect(getAgencyPeopleDirectory).toHaveBeenCalledTimes(1)
  expect(screen.getAllByRole('button', { name: 'Add Person' })).toHaveLength(1)
  expect(screen.queryByRole('dialog', { name: 'Person editor' })).toBeNull()
  open.focus()
  expect(document.activeElement).toBe(open)
  fireEvent.click(screen.getByText('Synthetic Person').closest('tr')!)
  expect(
    await screen.findByRole('dialog', { name: 'Person editor' })
  ).toBeDefined()
})

test('People pagination, filtering and sorting request server pages instead of slicing a fetched page', async () => {
  jest
    .mocked(getAgencyPeopleDirectory)
    .mockImplementation(async (_agency, input) => {
      const page = (input as { page?: number }).page ?? 0
      return people(
        [
          {
            ...person,
            rowKey: 'page-' + page,
            fullName: 'Synthetic Page ' + page,
          },
        ],
        101,
        page
      )
    })
  render(<AgencyPeopleTab agencyId={A} />)
  await screen.findByRole('button', { name: 'Edit Synthetic Page 0' })
  fireEvent.click(screen.getByRole('button', { name: /Next/ }))
  await screen.findByRole('button', { name: 'Edit Synthetic Page 1' })
  expect(getAgencyPeopleDirectory).toHaveBeenLastCalledWith(
    A,
    expect.objectContaining({ page: 1 })
  )
  fireEvent.change(screen.getByLabelText('Filter people by officer role'), {
    target: { value: 'president' },
  })
  await waitFor(() =>
    expect(getAgencyPeopleDirectory).toHaveBeenLastCalledWith(
      A,
      expect.objectContaining({ page: 0, role: 'president' })
    )
  )
  await screen.findByRole('button', { name: 'Edit Synthetic Page 0' })
  fireEvent.click(screen.getByRole('button', { name: 'Sort by Email' }))
  await waitFor(() =>
    expect(getAgencyPeopleDirectory).toHaveBeenLastCalledWith(
      A,
      expect.objectContaining({ page: 0, sortKey: 'email', sortDir: 'asc' })
    )
  )
})

test('Inactive shows archived contacts without credentials, labels them Inactive and hides login provisioning',async()=>{
  const contact:AgencyPersonRow={...person,rowKey:'archived-contact',fullName:'Archived Synthetic Contact',
    userProfileId:null,credential:null,adminRecordId:null,coordinatorRecordId:null,status:'inactive'}
  jest.mocked(getAgencyPeopleDirectory).mockImplementation(async(_agency,input)=>{
    const inactive=(input as {status?:string}).status==='inactive'
    const result=people(inactive?[contact]:[])
    result.data.inactiveCount=1
    return result
  })
  render(<AgencyPeopleTab agencyId={A}/> )
  const inactive=await screen.findByRole('button',{name:'Inactive (1)'})
  expect(screen.queryByText('Archived Synthetic Contact')).toBeNull()
  fireEvent.click(inactive)
  const row=(await screen.findByRole('button',{name:'Edit Archived Synthetic Contact'})).closest('tr')!
  expect(row).toHaveTextContent('Inactive')
  expect(row).not.toHaveTextContent('Give System Access')
  fireEvent.click(screen.getByRole('button',{name:'Actions for Archived Synthetic Contact'}))
  expect(screen.queryByRole('menuitem',{name:'Give System Access'})).toBeNull()
  expect(screen.queryByRole('menuitem',{name:'Activate'})).toBeNull()
  expect(getAgencyPeopleDirectory).toHaveBeenLastCalledWith(A,expect.objectContaining({status:'inactive'}))
})

test('People debounces search, preserves a failed status change, and does not open the editor from its menu', async () => {
  render(<AgencyPeopleTab agencyId={A} />)
  await screen.findByRole('button', { name: 'Edit Synthetic Person' })
  jest.useFakeTimers()
  fireEvent.change(screen.getByRole('textbox', { name: 'Search people' }), {
    target: { value: 'Synthetic' },
  })
  expect(getAgencyPeopleDirectory).toHaveBeenCalledTimes(1)
  await act(async () => {
    jest.advanceTimersByTime(400)
  })
  expect(getAgencyPeopleDirectory).toHaveBeenCalledTimes(2)
  expect(getAgencyPeopleDirectory).toHaveBeenLastCalledWith(
    A,
    expect.objectContaining({ search: 'Synthetic', page: 0 })
  )
  jest.useRealTimers()
  jest
    .mocked(updateAgencyAdminStatus)
    .mockResolvedValueOnce({ error: 'Synthetic refusal' })
  fireEvent.click(
    await screen.findByRole('button', { name: 'Actions for Synthetic Person' })
  )
  fireEvent.click(screen.getByText('Deactivate'))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Synthetic refusal'
  )
  expect(
    screen.getByRole('button', { name: 'Edit Synthetic Person' })
  ).toBeDefined()
  expect(screen.queryByRole('dialog', { name: 'Person editor' })).toBeNull()
})

test('People rejects stale responses when the agency changes and renders retryable failures', async () => {
  let resolveOld!: (value: ReturnType<typeof people>) => void
  jest.mocked(getAgencyPeopleDirectory).mockImplementation(async (agency) =>
    agency === A
      ? new Promise((resolve) => {
          resolveOld = resolve
        })
      : people([{ ...person, fullName: 'Other Synthetic Person' }])
  )
  const view = render(<AgencyPeopleTab agencyId={A} />)
  view.rerender(<AgencyPeopleTab agencyId={B} />)
  await screen.findByRole('button', { name: 'Edit Other Synthetic Person' })
  await act(async () => resolveOld(people()))
  expect(
    screen.queryByRole('button', { name: 'Edit Synthetic Person' })
  ).toBeNull()
  jest
    .mocked(getAgencyPeopleDirectory)
    .mockResolvedValueOnce({ data: null, error: 'Synthetic list error' })
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Synthetic list error'
  )
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await screen.findByRole('button', { name: 'Edit Other Synthetic Person' })
})

test('agency Caregivers renders the complete server page and retains the profile and action destinations', async () => {
  render(<StaffManagementClient {...staffProps} />)
  expect(
    screen.getByRole('button', { name: 'View Synthetic Caregiver' })
  ).toBeDefined()
  expect(screen.getAllByRole('button', { name: 'Add Caregiver' })).toHaveLength(
    1
  )
  expect(screen.queryByRole('dialog', { name: 'Caregiver profile' })).toBeNull()
  fireEvent.click(screen.getByText('Synthetic Caregiver').closest('tr')!)
  expect(
    screen.getByRole('dialog', { name: 'Caregiver profile' })
  ).toBeDefined()
})

test('caregiver sorting and role filtering reset the URL page once and preserve the parent tab', async () => {
  render(<StaffManagementClient {...staffProps} />)
  fireEvent.click(
    screen.getByRole('button', { name: 'Sort by Caregiver' })
  )
  expect(push).toHaveBeenCalledTimes(1)
  expect(push).toHaveBeenLastCalledWith(
    '?tab=caregivers&status=active&sort=name&dir=asc',
    { scroll: false }
  )
  fireEvent.change(screen.getByLabelText('Filter caregivers by role'), {
    target: { value: 'Caregiver' },
  })
  expect(push).toHaveBeenCalledTimes(2)
  expect(push).toHaveBeenLastCalledWith(
    '?tab=caregivers&role=Caregiver&status=active',
    { scroll: false }
  )
})

test('caregiver search waits for debounce without immediately requesting an obsolete page zero', async () => {
  render(<StaffManagementClient {...staffProps} />)
  jest.useFakeTimers()
  fireEvent.change(screen.getByRole('textbox', { name: 'Search caregivers' }), {
    target: { value: 'synthetic' },
  })
  expect(push).not.toHaveBeenCalled()
  await act(async () => {
    jest.advanceTimersByTime(400)
  })
  expect(push).toHaveBeenCalledTimes(1)
  expect(push).toHaveBeenLastCalledWith(
    '?tab=caregivers&q=synthetic&status=active',
    { scroll: false }
  )
})

test('admin caregiver table preserves edit/settings, server paging and local retry', async () => {
  render(
    <StrictMode>
      <AgencyCaregiversTab agencyId={A} />
    </StrictMode>
  )
  await screen.findByRole('button', { name: 'Edit Synthetic Caregiver' })
  expect(getAgencyCaregiverDirectory).toHaveBeenCalledTimes(1)
  fireEvent.click(
    screen.getByRole('button', { name: 'Edit Synthetic Caregiver' })
  )
  expect(screen.getByText('Caregiver Settings')).toBeDefined()
  cleanup()
  jest
    .mocked(getAgencyCaregiverDirectory)
    .mockRejectedValueOnce(new Error('Synthetic transport issue'))
  render(<AgencyCaregiversTab agencyId={A} />)
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Unable to load caregivers'
  )
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await screen.findByRole('button', { name: 'Edit Synthetic Caregiver' })
})
