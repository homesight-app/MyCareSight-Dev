import { handlers } from '@/auth'
import type { NextRequest } from 'next/server'
import { withSessionVerificationAvailability, sessionUnavailableResponse } from '@/lib/auth/session-availability'
import { SessionVerificationUnavailableError } from '@/lib/auth/session-diagnostics'

function guard(handler: (request: NextRequest) => Promise<Response>) {
  return async (request: NextRequest) => {
    try { return await withSessionVerificationAvailability(() => handler(request)) }
    catch (error) {
      if (error instanceof SessionVerificationUnavailableError) return sessionUnavailableResponse()
      throw error
    }
  }
}

export const GET = guard(handlers.GET)
export const POST = guard(handlers.POST)
