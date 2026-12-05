import 'server-only'
import { z } from 'zod'
import sql, { withActorContext } from '@/db'
import { getSession } from '@/lib/auth'

export type AgencyStaffActor = { id: string; role: string; agencyId: string }
/** Fresh database identity and exact active membership; never caller-provided role claims. */
export async function withAgencyStaffAccess<T>(
  agencyId: string,
  run: (actor: AgencyStaffActor) => Promise<T>,
): Promise<T> {
  if (!z.uuid().safeParse(agencyId).success) throw new Error('Invalid agency.')
  const session = await getSession()
  if (!session || !z.uuid().safeParse(session.user.id).success)
    throw new Error('Not authenticated')
  return withActorContext(session.user.id, async () => {
    const [actor] = await sql<
      { id: string; role: string }[]
    >`SELECT id,role FROM public.user_profiles
      WHERE id=${session.user.id}::uuid AND is_active=true AND role IN ('admin','expert','company_owner','care_coordinator')`
    if (!actor) throw new Error('Forbidden')
    if (actor.role !== 'admin' && actor.role !== 'expert') {
      const [membership] =
        await sql`SELECT 1 FROM public.user_agency_roles WHERE user_id=${actor.id}::uuid
        AND agency_id=${agencyId}::uuid AND role=${actor.role} AND status='active' LIMIT 1`
      if (!membership) throw new Error('Forbidden')
    }
    await sql`SELECT set_config('app.current_user_role',${actor.role},true),set_config('app.current_agency_id',${agencyId},true)`
    return run({ ...actor, agencyId })
  })
}
