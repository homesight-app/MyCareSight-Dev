import type { NextRequest, NextFetchEvent } from 'next/server'
import { auth } from '@/auth'
import { withSessionVerificationAvailability, sessionUnavailableResponse } from '@/lib/auth/session-availability'
import { SessionVerificationUnavailableError } from '@/lib/auth/session-diagnostics'

const providerMiddleware = auth((_request: NextRequest, _event: NextFetchEvent) => undefined)

export async function middleware(request: NextRequest, event: NextFetchEvent) {
  try { return await withSessionVerificationAvailability(() => Promise.resolve(providerMiddleware(request, event))) }
  catch (error) {
    if (error instanceof SessionVerificationUnavailableError) return sessionUnavailableResponse()
    throw error
  }
}

export const runtime = 'nodejs'

export const config = {
  matcher: [
    // These routes authenticate independently. Upload avoids cloning large bodies;
    // lifecycle status preserves its explicit 503 versus 401 distinction on outages.
    '/((?!api/storage/upload|api/session/status|_next/static|_next/image|favicon\\.ico|.*\\.png|.*\\.jpg|.*\\.svg|.*\\.webp).*)',
  ],
}
