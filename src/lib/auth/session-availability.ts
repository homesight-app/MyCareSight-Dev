import 'server-only'
import { AsyncLocalStorage } from 'node:async_hooks'
import { SessionVerificationUnavailableError } from '@/lib/auth/session-diagnostics'

// Auth.js catches decoder exceptions and prepares a null session/cookie deletion.
// Keep the outage distinction inside this invocation, never in a global flag.
const verification = new AsyncLocalStorage<{ unavailable: boolean }>()

export function markSessionVerificationUnavailable(): void {
  const state = verification.getStore()
  if (state) state.unavailable = true
}

export async function withSessionVerificationAvailability<T>(run: () => Promise<T>): Promise<T> {
  return verification.run({ unavailable: false }, async () => {
    const result = await run()
    if (verification.getStore()?.unavailable) throw new SessionVerificationUnavailableError()
    return result
  })
}

/** Discard the provider response entirely; in particular never forward cookie deletion on an outage. */
export function sessionUnavailableResponse(): Response {
  return Response.json({ status: 'unavailable', message: 'Session verification is temporarily unavailable. Please retry.' }, {
    status: 503, headers: { 'Cache-Control': 'no-store, private', Vary: 'Cookie', 'Retry-After': '1' },
  })
}
