import 'server-only'
import { z } from 'zod'
import sql, { withUserContext } from '@/db'
import { getSession } from '@/lib/auth'
import { assertAgencyCapability, CapabilityAccessError } from '@/lib/feature-access'
import { PLATFORM_OR_AGENCY_MANAGER_ROLES } from '@/lib/role-capabilities'

type Target = { patientId: string } | { rowId: string }
type Operation = 'read_non_skilled' | 'read_non_skilled_days' | 'read_skilled' | 'read_skilled_days'
  | 'insert_non_skilled' | 'delete_non_skilled' | 'save_non_skilled_days' | 'save_skilled_days'
  | 'delete_skilled' | 'update_non_skilled_note' | 'update_skilled_note'
const denied = () => ({ data: null, error: new Error('Care Operations access is required for this care plan.') })

/** Preserve supported roles/RLS; independently scope the target, check the plan and audit atomically. */
export async function withClientCarePlanAccess<T>(target: Target, operation: Operation, run: () => Promise<T>): Promise<T> {
  try {
    const session = await getSession()
    if (!session || !z.uuid().safeParse(session.user.id).success || !PLATFORM_OR_AGENCY_MANAGER_ROLES.has(session.profile.role)) return denied() as T
    const identifier = 'patientId' in target ? target.patientId : target.rowId
    if (!z.uuid().safeParse(identifier).success) return denied() as T
    return await withUserContext(session.user.id, session.profile.role, session.profile.agency_id ?? null, async () => {
      const [actor] = await sql<{ id: string; role: string; agency_id: string | null }[]>`SELECT id, role, agency_id FROM public.user_profiles
        WHERE id = ${session.user.id}::uuid AND is_active = true AND role = ${session.profile.role}`
      if (!actor) return denied() as T
      const platform = actor.role === 'admin' || actor.role === 'expert'
      if (!platform) {
        const [membership] = await sql`SELECT 1 FROM public.user_agency_roles WHERE user_id = ${actor.id}::uuid
          AND agency_id = ${actor.agency_id}::uuid AND role = ${actor.role} AND status = 'active' LIMIT 1`
        if (!membership || actor.agency_id !== session.profile.agency_id) return denied() as T
      }
      const rows = 'patientId' in target
        ? await sql<{ id: string; agency_id: string }[]>`SELECT id, agency_id FROM public.patients WHERE id = ${identifier}::uuid
            AND (${platform} OR agency_id = ${actor.agency_id}::uuid) LIMIT 1 FOR SHARE`
        : await sql<{ id: string; agency_id: string }[]>`SELECT p.id, p.agency_id FROM public.patient_care_plan_tasks task
            JOIN public.patients p ON p.id = task.patient_id AND p.agency_id = task.agency_id WHERE task.id = ${identifier}::uuid
            AND (${platform} OR p.agency_id = ${actor.agency_id}::uuid) LIMIT 1 FOR SHARE OF task, p`
      const record = rows[0]
      const auditTable = 'patientId' in target ? 'patients' : 'patient_care_plan_tasks'
      const audit = async (action: string, result: 'allowed' | 'denied') => {
        await sql`INSERT INTO public.audit_log (agency_id, table_name, record_id, action, performed_by_user_id, details)
          VALUES (${record?.agency_id ?? actor.agency_id}::uuid, ${auditTable}, ${identifier}::uuid, ${action}, ${actor.id}::uuid,
          ${JSON.stringify({ operation, result })}::jsonb)`
      }
      if (!record) { await audit('ACCESS_DENIED', 'denied'); return denied() as T }
      try { await assertAgencyCapability(record.agency_id, 'care_operations') }
      catch (error) {
        if (!(error instanceof CapabilityAccessError)) throw error
        await audit('ACCESS_DENIED', 'denied'); return denied() as T
      }
      const result = await run()
      // DAL errors must roll back partial batch writes and cannot commit without the audit.
      if (result && typeof result === 'object' && 'error' in result && result.error) throw new Error('care_plan_failed')
      await audit(operation.startsWith('read_') ? 'READ' : operation.startsWith('delete_') ? 'DELETE' : 'UPDATE', 'allowed')
      return result
    })
  } catch { return { data: null, error: new Error('Unable to complete this care-plan request. Please refresh and try again.') } as T }
}
