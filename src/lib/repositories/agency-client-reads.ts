import 'server-only'
import { z } from 'zod'
import sql from '@/db'
import { withAgencyManagerFinancialRead } from './visit-financial-reads'

/** Return a page only after its required read audit commits in the same actor transaction. */
export async function withAuthorizedAgencyClientListRead<T>(
  agencyId: string,
  read: () => Promise<T>,
): Promise<T> {
  if (!z.uuid().safeParse(agencyId).success) throw new Error('Invalid agency.')
  return withAgencyManagerFinancialRead(async (actor) => {
    if (actor.agencyId !== agencyId) throw new Error('Forbidden')
    const result = await read()
    await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES (${actor.agencyId}::uuid,'patients',NULL,'READ',${actor.id}::uuid,
        '{"operation":"read_client_list"}'::jsonb)`
    return result
  })
}
