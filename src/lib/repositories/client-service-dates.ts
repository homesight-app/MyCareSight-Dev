import 'server-only'
import sql from '@/db'

/** Trusted projection for a caller-authorized patient query whose patient alias is p.
 * Uses the earliest recorded service instant, not an unworked scheduled appointment.
 * The partial patient/time index makes this a one-row lookup, not a visit payload load.
 */
export function firstRecordedClientServiceDate() {
  return sql`public.client_first_recorded_service_date(p.id,p.agency_id)`
}
