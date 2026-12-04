/** @jest-environment node */
import {
  updatePasswordWithTokenAction,
  updateCurrentUserPasswordAction,
  updateUserEmailAction,
  changePasswordAction,
} from '@/app/actions/auth'
import { updatePassword, getSession } from '@/lib/auth'
import { changePasswordWithCurrent } from '@/lib/repositories/user-email-change'
import { updateUserProfile } from '@/app/actions/query-bridge'
import { updatePersonalProfile } from '@/app/actions/users'
jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/auth', () => ({
  auth: jest.fn(async () => ({
    user: { id: 'a6000000-0000-4000-8000-000000000002' },
  })),
}))
jest.mock('@/lib/auth', () => ({
  updatePassword: jest.fn(),
  getSession: jest.fn(),
  signOut: jest.fn(),
  resetPassword: jest.fn(),
}))
jest.mock('@/lib/repositories/user-email-change', () => ({
  changePasswordWithCurrent: jest.fn(),
}))
jest.mock('@/app/actions/users', () => ({ updatePersonalProfile: jest.fn() }))
jest.mock('next/cache', () => ({
  revalidatePath: jest.fn(),
  revalidateTag: jest.fn(),
}))
jest.mock('@/lib/supabase/query', () => ({ updateUserProfile: jest.fn() }))
jest.mock('@/db', () => ({ withUserContext: jest.fn() }))
jest.mock('@/lib/repositories/manager-scheduling', () => ({}))
jest.mock('@/lib/repositories/application-access', () => ({}))
jest.mock('@/lib/repositories/client-care-plan-access', () => ({}))
jest.mock('@/lib/feature-access', () => ({}))
const ID = 'a6000000-0000-4000-8000-000000000002'
beforeEach(() => {
  jest.clearAllMocks()
  jest
    .mocked(getSession)
    .mockResolvedValue({ user: { id: ID } } as Awaited<
      ReturnType<typeof getSession>
    >)
})
test.each(['', undefined, null, 'short'])(
  'reset action requires a purpose-bound bearer token: %s',
  async (token) => {
    expect(
      (
        await updatePasswordWithTokenAction(
          token as string,
          'synthetic-new-password'
        )
      ).error
    ).toBeTruthy()
    expect(updatePassword).not.toHaveBeenCalled()
  }
)
test('valid reset tokens are forwarded and password changes require reauthentication', async () => {
  jest.mocked(updatePassword).mockResolvedValue({ error: null })
  await updatePasswordWithTokenAction('a'.repeat(43), 'synthetic-new-password')
  expect(updatePassword).toHaveBeenCalledWith(
    'synthetic-new-password',
    'a'.repeat(43)
  )
  jest.mocked(changePasswordWithCurrent).mockResolvedValue({ success: true })
  expect(
    await changePasswordAction('synthetic-current', 'synthetic-new-password')
  ).toEqual({ error: null })
  expect(changePasswordWithCurrent).toHaveBeenCalledWith(
    'synthetic-current',
    'synthetic-new-password'
  )
})
test('retired unverified email/password actions fail closed', async () => {
  expect(
    (await updateCurrentUserPasswordAction('synthetic-new-password')).error
  ).toBeTruthy()
  expect(
    (await updateUserEmailAction('new@example.invalid')).error
  ).toBeTruthy()
  expect(updatePassword).not.toHaveBeenCalled()
})
test.each([{ email: 'new@example.invalid' }, { role: 'admin' }, { id: ID }])(
  'legacy profile bridge refuses identity/privilege injection',
  async (payload) => {
    expect((await updateUserProfile(ID, payload)).error).toBeTruthy()
    expect(updatePersonalProfile).not.toHaveBeenCalled()
  }
)
test('legacy profile bridge refuses other identities', async () => {
  expect(
    (
      await updateUserProfile('a6000000-0000-4000-8000-000000000003', {
        full_name: 'Synthetic Other',
      })
    ).error
  ).toBeTruthy()
  expect(updatePersonalProfile).not.toHaveBeenCalled()
})
