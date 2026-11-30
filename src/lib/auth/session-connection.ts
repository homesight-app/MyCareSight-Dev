import 'server-only'
import { isLoginConnectionFailure } from '@/lib/auth/login-connection'
import { reportDatabaseDiagnostic } from '@/lib/observability/database-diagnostics'
import { measureSessionVerification } from '@/lib/observability/performance'

/** One fresh validity SELECT after a known transient transport failure. Never retry a mutation or a null/rejected result. */
export async function withSessionConnectionRetry<T>(read: () => Promise<T>): Promise<T> {
  const started=performance.now()
  let firstError:unknown
  for (const attempt of [1,2] as const) {
    const attemptStarted=performance.now()
    try {
      const result=await measureSessionVerification(read)
      if(attempt===2) reportDatabaseDiagnostic('session-validity-read','recovered',firstError,{attempt,elapsedMs:performance.now()-attemptStarted,totalMs:performance.now()-started})
      return result
    } catch(error) {
      const retry=attempt===1&&isLoginConnectionFailure(error)
      reportDatabaseDiagnostic('session-validity-read',retry?'retrying':'failed',error,{attempt,elapsedMs:performance.now()-attemptStarted,totalMs:performance.now()-started})
      if(!retry) throw error
      firstError=error
      console.warn('[auth] Retrying session verification', { stage: 'opaque-session', reason: 'connection' })
      await new Promise(resolve => setTimeout(resolve, 200))
    }
  }
  throw firstError // Both attempts either return or throw above.
}
