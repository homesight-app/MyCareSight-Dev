/** @jest-environment node */
import { getSession } from '@/lib/auth'
import { requirePlatformStaffOrAgencyRole } from '@/lib/permissions'
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
const agency = '77000000-0000-4000-8000-000000000001'
const other = '77000000-0000-4000-8000-000000000002'
const session = (
  role = 'company_owner',
  home: string | null = agency,
  membershipRole = role,
  status = 'active'
) => ({
  user: { id: '77000000-0000-4000-8000-000000000003' },
  profile: { role, agency_id: home, is_active: true },
  agencyRoles: [{ agency_id: agency, role: membershipRole, status }],
})
const login = (value: ReturnType<typeof session> | null) =>
  jest
    .mocked(getSession)
    .mockResolvedValue(value as Awaited<ReturnType<typeof getSession>>)
beforeEach(() => jest.clearAllMocks())
test.each(['company_owner', 'care_coordinator'])(
  'permits the current active %s in its own agency',
  async (role) => {
    login(session(role))
    expect((await requirePlatformStaffOrAgencyRole(agency)).error).toBeNull()
  }
)
test.each(['invited', 'pending', 'inactive'])(
  'refuses %s membership',
  async (status) => {
    login(session('company_owner', agency, 'company_owner', status))
    expect((await requirePlatformStaffOrAgencyRole(agency)).session).toBeNull()
  }
)
test('a membership for another role does not authorize the current account role', async () => {
  login(session('care_coordinator', agency, 'company_owner'))
  expect((await requirePlatformStaffOrAgencyRole(agency)).error).toBe(
    'Forbidden'
  )
})
test.each([other, null])(
  'active membership cannot override the account agency: %s',
  async (home) => {
    login(session('company_owner', home))
    expect((await requirePlatformStaffOrAgencyRole(agency)).error).toBe(
      'Forbidden'
    )
  }
)
test('missing, inactive and caregiver sessions cannot manage agency people', async () => {
  login(null)
  expect((await requirePlatformStaffOrAgencyRole(agency)).session).toBeNull()
  const inactive = session()
  inactive.profile.is_active = false
  login(inactive)
  expect((await requirePlatformStaffOrAgencyRole(agency)).session).toBeNull()
  login(session('staff_member'))
  expect((await requirePlatformStaffOrAgencyRole(agency)).session).toBeNull()
})
test.each(['admin', 'expert'])(
  'retains established platform %s agency access',
  async (role) => {
    login(session(role, null))
    expect((await requirePlatformStaffOrAgencyRole(other)).error).toBeNull()
  }
)
