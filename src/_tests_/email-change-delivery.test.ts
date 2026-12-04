/** @jest-environment node */
import { sendEmailChangeConfirmation, sendEmailChangeNotice } from '@/lib/email'
const create = jest.fn()
jest.mock('mailgun.js', () => ({
  __esModule: true,
  default: class Mailgun {
    client() {
      return { messages: { create: (...args: unknown[]) => create(...args) } }
    }
  },
}))
const prior = {
  MAILGUN_API_KEY: process.env.MAILGUN_API_KEY,
  MAILGUN_DOMAIN: process.env.MAILGUN_DOMAIN,
  MAILGUN_FROM_EMAIL: process.env.MAILGUN_FROM_EMAIL,
}
let warning: jest.SpyInstance
beforeEach(() => {
  jest.clearAllMocks()
  warning = jest.spyOn(console, 'warn').mockImplementation(() => {})
  process.env.MAILGUN_API_KEY = 'synthetic-key'
  process.env.MAILGUN_DOMAIN = 'mg.example.invalid'
  process.env.MAILGUN_FROM_EMAIL = 'auth@example.invalid'
  create.mockResolvedValue({ id: 'synthetic-message' })
})
afterEach(() => {
  warning.mockRestore()
  for (const [key, value] of Object.entries(prior)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})
test('confirmation and security notice disable Mailgun tracking without exposing tokens to results', async () => {
  const link =
    'https://app.example.test/pages/auth/confirm-email#token=' + 'a'.repeat(43)
  expect(
    await sendEmailChangeConfirmation('new@example.invalid', link)
  ).toEqual({ success: true })
  expect(create).toHaveBeenCalledWith(
    'mg.example.invalid',
    expect.objectContaining({
      to: ['new@example.invalid'],
      'o:tracking': 'no',
      'o:tracking-clicks': 'no',
      'o:tracking-opens': 'no',
      text: expect.stringContaining(link),
    })
  )
  expect(await sendEmailChangeNotice('old@example.invalid')).toEqual({
    success: true,
  })
  const notice = create.mock.calls[1][1]
  expect(notice.text).not.toContain('new@example.invalid')
  expect(notice.text).not.toContain(link)
  expect(warning).not.toHaveBeenCalled()
})
test('provider failures never expose recipient, token or raw provider errors', async () => {
  create.mockRejectedValue(Error('synthetic-private-provider-error'))
  expect(
    await sendEmailChangeConfirmation(
      'new@example.invalid',
      'https://app.example.test/#token=synthetic-private-token'
    )
  ).toEqual({ success: false })
  expect(await sendEmailChangeNotice('old@example.invalid')).toEqual({
    success: false,
  })
  const output = JSON.stringify(warning.mock.calls)
  for (const value of [
    'synthetic-private-provider-error',
    'example.invalid',
    'synthetic-private-token',
  ])
    expect(output).not.toContain(value)
})
