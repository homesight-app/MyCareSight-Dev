/** @jest-environment node */
import { headers } from 'next/headers'
import { revalidatePath } from 'next/cache'
import { getAuthOrigin } from '@/lib/auth/url'
import { sendEmailChangeConfirmation, sendEmailChangeNotice } from '@/lib/email'
import {
  createEmailChangeRequest,
  recordEmailChangeDelivery,
  consumeEmailChangeRequest,
} from '@/lib/repositories/user-email-change'
import {
  requestUserEmailChangeAction,
  confirmUserEmailChangeAction,
} from '@/app/actions/user-email-change'
jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('next/headers', () => ({ headers: jest.fn() }))
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))
jest.mock('@/lib/auth/url', () => ({ getAuthOrigin: jest.fn() }))
jest.mock('@/lib/email', () => ({
  sendEmailChangeConfirmation: jest.fn(),
  sendEmailChangeNotice: jest.fn(),
}))
jest.mock('@/lib/repositories/user-email-change', () => ({
  createEmailChangeRequest: jest.fn(),
  recordEmailChangeDelivery: jest.fn(),
  consumeEmailChangeRequest: jest.fn(),
}))
let warning: jest.SpyInstance
beforeEach(() => {
  jest.clearAllMocks()
  warning = jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.mocked(getAuthOrigin).mockReturnValue('https://app.example.test')
  jest
    .mocked(headers)
    .mockResolvedValue(
      new Headers({ 'x-forwarded-for': '192.0.2.1' }) as Awaited<
        ReturnType<typeof headers>
      >
    )
  jest
    .mocked(createEmailChangeRequest)
    .mockResolvedValue({
      success: true,
      id: 'synthetic-id',
      token: 'a'.repeat(43),
      email: 'new@example.invalid',
    })
  jest.mocked(recordEmailChangeDelivery).mockResolvedValue(undefined)
  jest.mocked(sendEmailChangeConfirmation).mockResolvedValue({ success: true })
  jest.mocked(sendEmailChangeNotice).mockResolvedValue({ success: true })
  jest
    .mocked(consumeEmailChangeRequest)
    .mockResolvedValue({ success: true, oldEmail: 'old@example.invalid' })
})
afterEach(() => warning.mockRestore())
test('request returns no token/address and sends an unlogged fragment link on the canonical origin', async () => {
  expect(await requestUserEmailChangeAction({})).toEqual({ success: true })
  const [address, link] = jest.mocked(sendEmailChangeConfirmation).mock.calls[0]
  expect(address).toBe('new@example.invalid')
  const url = new URL(link)
  expect(url.origin).toBe('https://app.example.test')
  expect(url.pathname).toBe('/pages/auth/confirm-email')
  expect(url.search).toBe('')
  expect(url.hash).toBe('#token=' + 'a'.repeat(43))
  expect(recordEmailChangeDelivery).toHaveBeenCalledWith('synthetic-id', true)
  expect(consumeEmailChangeRequest).not.toHaveBeenCalled()
})
test('failed email delivery cancels the pending request and does not report a successful email change', async () => {
  jest.mocked(sendEmailChangeConfirmation).mockResolvedValue({ success: false })
  expect(await requestUserEmailChangeAction({})).toMatchObject({
    success: false,
    error: expect.stringContaining('unchanged'),
  })
  expect(recordEmailChangeDelivery).toHaveBeenCalledWith('synthetic-id', false)
})
test('configuration and provider exceptions expose no private details', async () => {
  jest.mocked(getAuthOrigin).mockImplementation(() => {
    throw Error('synthetic-private-key')
  })
  expect((await requestUserEmailChangeAction({})).success).toBe(false)
  expect(createEmailChangeRequest).not.toHaveBeenCalled()
  expect(JSON.stringify(warning.mock.calls)).not.toContain(
    'synthetic-private-key'
  )
})
test('confirmation returns only success, sends the old-address notice and refreshes affected profiles', async () => {
  expect(await confirmUserEmailChangeAction({ token: 'a'.repeat(43) })).toEqual(
    { success: true }
  )
  expect(consumeEmailChangeRequest).toHaveBeenCalledWith(
    { token: 'a'.repeat(43) },
    '192.0.2.1'
  )
  expect(sendEmailChangeNotice).toHaveBeenCalledWith('old@example.invalid')
  expect(revalidatePath).toHaveBeenCalledWith('/pages/admin/users')
})
test('post-commit notice/cache failures still report the committed identity change', async () => {
  jest
    .mocked(sendEmailChangeNotice)
    .mockRejectedValue(Error('synthetic-private-notice-error'))
  jest.mocked(revalidatePath).mockImplementation(() => {
    throw Error('synthetic-cache-error')
  })
  expect(await confirmUserEmailChangeAction({ token: 'a'.repeat(43) })).toEqual(
    { success: true }
  )
  expect(JSON.stringify(warning.mock.calls)).not.toContain(
    'synthetic-private-notice-error'
  )
  jest.mocked(revalidatePath).mockReset()
})
test('failed confirmation does not notify or refresh and raw errors are suppressed', async () => {
  jest
    .mocked(consumeEmailChangeRequest)
    .mockRejectedValue(Error('synthetic-private-database-error'))
  expect(
    (await confirmUserEmailChangeAction({ token: 'a'.repeat(43) })).success
  ).toBe(false)
  expect(sendEmailChangeNotice).not.toHaveBeenCalled()
  expect(revalidatePath).not.toHaveBeenCalled()
  expect(JSON.stringify(warning.mock.calls)).not.toContain(
    'synthetic-private-database-error'
  )
})
