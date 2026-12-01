import 'server-only'
import { withAgencyManagerFinancialRead, type FinancialReadActor } from './visit-financial-reads'
import { assertAgencyCapability } from '@/lib/feature-access'

/** Reuse fresh manager/membership verification; no cross-request authorization cache. */
export function withAgencyClientManager<T>(run: (actor: FinancialReadActor) => Promise<T>): Promise<T> {
  return withAgencyManagerFinancialRead(async actor => {
    await assertAgencyCapability(actor.agencyId, 'client_management')
    return run(actor)
  })
}
