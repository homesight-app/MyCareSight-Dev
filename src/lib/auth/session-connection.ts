import 'server-only'
import { isLoginConnectionFailure } from '@/lib/auth/login-connection'

/** One fresh validity SELECT after a known transient transport failure. Never retry a mutation or a null/rejected result. */
export async function withSessionConnectionRetry<T>(read: () => Promise<T>): Promise<T> {
  try { return await read() }
  catch (error) {
    if (!isLoginConnectionFailure(error)) throw error
    console.warn('[auth] Retrying session verification', { stage: 'opaque-session', reason: 'connection' })
    await new Promise(resolve => setTimeout(resolve, 200))
    return read()
  }
}
