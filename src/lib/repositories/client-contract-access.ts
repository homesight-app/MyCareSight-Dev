import 'server-only'
import { type FinancialReadActor } from './visit-financial-reads'
import { withAgencyClientManager } from './client-management-access'

/** Reuse fresh manager/membership/tenant verification without granting visit-financial access. */
export function withClientContractManager<T>(run: (actor: FinancialReadActor) => Promise<T>): Promise<T> {
  return withAgencyClientManager(run)
}
