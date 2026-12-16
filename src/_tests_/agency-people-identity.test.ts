/** @jest-environment node */
import sql from '@/db'
import { getPeopleForAgency } from '@/app/actions/agency-people'
import { requirePlatformStaffOrAgencyRole } from '@/lib/permissions'
import { withAgencyStaffAccess } from '@/lib/repositories/agency-staff-access'
import {
  getAgencyKeyStaff,
  getAgencyAdmins,
  getAgencyCareCoordinators,
} from '@/lib/supabase/query/agency-people'
jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/db', () => ({ __esModule: true, default: jest.fn() }))
jest.mock('@/lib/permissions', () => ({
  requirePlatformStaffOrAgencyRole: jest.fn(),
}))
jest.mock('@/lib/repositories/agency-staff-access', () => ({
  withAgencyStaffAccess: jest.fn(),
}))
jest.mock('@/lib/supabase/query/agency-people', () => ({
  getAgencyKeyStaff: jest.fn(),
  getAgencyAdmins: jest.fn(),
  getAgencyCareCoordinators: jest.fn(),
}))
const ID = 'a6000000-0000-4000-8000-000000000002',
  AGENCY = 'a6000000-0000-4000-8000-000000000003'
beforeEach(() => {
  jest.clearAllMocks()
  jest
    .mocked(withAgencyStaffAccess)
    .mockImplementation(async (agencyId, run) =>
      run({ id: ID, role: 'company_owner', agencyId })
    )
  jest.mocked(requirePlatformStaffOrAgencyRole).mockResolvedValue({
    error: null,
    session: {
      user: { id: ID },
      profile: { role: 'company_owner', agency_id: AGENCY },
    },
  } as Awaited<ReturnType<typeof requirePlatformStaffOrAgencyRole>>)
  jest.mocked(getAgencyKeyStaff).mockResolvedValue({
    data: [
      {
        id: 'linked',
        user_profile_id: ID,
        full_legal_name: 'Legacy Name',
        email: 'legacy@example.invalid',
        telephone: '2025550199',
      },
      {
        id: 'contact',
        user_profile_id: null,
        full_legal_name: 'Independent Contact',
        email: 'current@example.invalid',
        telephone: '2025550101',
      },
    ],
    error: null,
  } as Awaited<ReturnType<typeof getAgencyKeyStaff>>)
  jest.mocked(getAgencyAdmins).mockResolvedValue({
    data: [
      {
        id: 'admin',
        user_id: ID,
        contact_name: 'Legacy Name',
        contact_email: 'legacy@example.invalid',
        contact_phone: '2025550199',
      },
    ],
    error: null,
  } as Awaited<ReturnType<typeof getAgencyAdmins>>)
  jest.mocked(getAgencyCareCoordinators).mockResolvedValue({
    data: [
      {
        id: 'coordinator',
        user_id: ID,
        first_name: 'Legacy',
        last_name: 'Name',
        email: 'legacy@example.invalid',
      },
    ],
    error: null,
  } as Awaited<ReturnType<typeof getAgencyCareCoordinators>>)
  ;(sql as unknown as jest.Mock).mockImplementation(
    (text: TemplateStringsArray) =>
      text.join(' ').includes('SELECT id, is_active')
        ? [
            {
              id: ID,
              full_name: 'Current Account',
              email: 'current@example.invalid',
              phone: null,
              is_active: true,
              role:'company_owner',
            },
          ]
        : []
  )
})
test('linked People entries project one account identity while unlinked contacts remain independent', async () => {
  const result = await getPeopleForAgency(AGENCY)
  expect(result.error).toBeNull()
  expect(result.keyStaff[0]).toMatchObject({
    full_legal_name: 'Current Account',
    email: 'current@example.invalid',
    telephone: null,
  })
  expect(result.admins[0]).toMatchObject({
    contact_name: 'Current Account',
    contact_email: 'current@example.invalid',
    contact_phone: null,
  })
  expect(result.coordinators).toEqual([])
  expect(result.keyStaff[1]).toMatchObject({
    full_legal_name: 'Independent Contact',
    telephone: '2025550101',
    user_profile_id: null,
  })
  expect(
    (sql as unknown as jest.Mock).mock.calls.filter(([query]) =>
      (query as TemplateStringsArray).join(' ').includes('SELECT id, is_active')
    )
  ).toHaveLength(1)
  expect(
    JSON.stringify(
      (sql as unknown as jest.Mock).mock.calls.find(([query]) =>
        (query as TemplateStringsArray)
          .join(' ')
          .includes('INSERT INTO public.audit_log')
      )
    )
  ).not.toContain('Current Account')
})
test('an unauthorized directory request cannot fetch account identities or private details', async () => {
  jest.mocked(withAgencyStaffAccess).mockRejectedValueOnce(new Error('Forbidden'))
  jest
    .mocked(requirePlatformStaffOrAgencyRole)
    .mockResolvedValue({ error: 'Forbidden', session: null } as Awaited<
      ReturnType<typeof requirePlatformStaffOrAgencyRole>
    >)
  expect((await getPeopleForAgency(AGENCY)).error).toBe('Forbidden')
  expect(sql).not.toHaveBeenCalled()
  expect(getAgencyKeyStaff).not.toHaveBeenCalled()
})
