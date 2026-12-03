/** @jest-environment node */
import sql from '@/db'
import { getSession } from '@/lib/auth'
import * as q from '@/lib/supabase/query'
import { hashPassword } from '@/lib/auth/password'
import { createExpert } from '@/app/actions/experts'
import {
  createUserAccount,
  createAgencyAdminAccount,
  createStaffUserAccount,
} from '@/app/actions/users'
jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('@/lib/auth/password', () => ({ hashPassword: jest.fn() }))
jest.mock('@/lib/repositories/auth-identity', () => ({
  clearLoginAccountFailures: jest.fn(),
}))
jest.mock('@/lib/email', () => ({ sendInvitationEmail: jest.fn() }))
jest.mock('@/lib/supabase/query', () => ({
  getUserProfileByEmail: jest.fn(),
  getLicensingExpertByUserId: jest.fn(),
  updateLicensingExpertById: jest.fn(),
  getLicensingExpertById: jest.fn(async () => ({data:null,error:null})),
}))
jest.mock('@/db', () => ({
  __esModule: true,
  default: jest.fn(),
  withUserContext: jest.fn(),
}))
const ID = 'a6000000-0000-4000-8000-000000000001'
const mockSql = sql as unknown as jest.Mock
beforeEach(() => jest.clearAllMocks())
test.each([null, 'staff_member', 'expert', 'company_owner'])(
  'expert provisioning rejects actors outside platform administration: %s',
  async (role) => {
    jest
      .mocked(getSession)
      .mockResolvedValue(
        role
          ? ({ user: { id: ID }, profile: { role } } as Awaited<
              ReturnType<typeof getSession>
            >)
          : null
      )
    expect(
      await createExpert({
        firstName: 'Synthetic',
        lastName: 'Expert',
        email: 'expert@example.invalid',
        password: 'synthetic-password',
      })
    ).toMatchObject({ error: 'Forbidden' })
    expect(sql).not.toHaveBeenCalled()
    expect(hashPassword).not.toHaveBeenCalled()
  }
)
test.each(['general', 'agency-admin', 'staff'])(
  'provisioning cannot bypass own current-password verification: %s',
  async (flow) => {
    jest
      .mocked(getSession)
      .mockResolvedValue({
        user: { id: ID },
        profile: { role: 'admin' },
      } as Awaited<ReturnType<typeof getSession>>)
    jest
      .mocked(q.getUserProfileByEmail)
      .mockResolvedValue({ data: { id: ID }, error: null } as Awaited<
        ReturnType<typeof q.getUserProfileByEmail>
      >)
    mockSql.mockResolvedValue([{ id: ID }] as never)
    const result =
      flow === 'general'
        ? await createUserAccount(
            'own@example.invalid',
            'synthetic-password',
            'Synthetic Admin',
            'admin'
          )
        : flow === 'agency-admin'
          ? await createAgencyAdminAccount(
              'Synthetic',
              'Admin',
              'own@example.invalid',
              '',
              undefined,
              undefined,
              'Synthetic Office'
            )
          : await createStaffUserAccount(
              'own@example.invalid',
              'Synthetic',
              'Admin'
            )
    expect(result.error).toContain('current password')
    expect(hashPassword).not.toHaveBeenCalled()
  }
)
test('an authenticated platform administrator retains the existing expert creation workflow', async () => {
  jest
    .mocked(getSession)
    .mockResolvedValue({
      user: { id: ID },
      profile: { role: 'admin' },
    } as Awaited<ReturnType<typeof getSession>>)
  mockSql.mockResolvedValue([
      { id: 'a6000000-0000-4000-8000-000000000002' },
    ] as never)
  jest
    .mocked(q.getLicensingExpertByUserId)
    .mockResolvedValue({
      data: { id: 'a6000000-0000-4000-8000-000000000003' },
      error: null,
    } as Awaited<ReturnType<typeof q.getLicensingExpertByUserId>>)
  jest
    .mocked(q.updateLicensingExpertById)
    .mockResolvedValue({ error: null, data: null })
  expect(
    await createExpert({
      firstName: 'Synthetic',
      lastName: 'Expert',
      email: 'expert@example.invalid',
      password: 'synthetic-password',
    })
  ).toMatchObject({ error: null })
  expect(q.updateLicensingExpertById).toHaveBeenCalled()
})
