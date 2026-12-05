import 'server-only'
import { z } from 'zod'
import sql, { withActorContext } from '@/db'
import { getSession } from '@/lib/auth'
import {
  withAgencyStaffAccess,
  type AgencyStaffActor,
} from './agency-staff-access'
import { assertAgencyCapability } from '@/lib/feature-access'
import type { PatientDocument } from '@/lib/supabase/query/patients'

export async function withCaregiverDocumentAccess<T>(
  id: string,
  run: (actor: AgencyStaffActor) => Promise<T>,
): Promise<T> {
  if (!z.uuid().safeParse(id).success) throw new Error('Invalid caregiver.')
  const session = await getSession()
  if (!session) throw new Error('Not authenticated')
  return withActorContext(session.user.id, async () => {
    const [actor] = await sql<
      { role: string; agency_id: string | null }[]
    >`SELECT role,agency_id FROM public.user_profiles
      WHERE id=${session.user.id}::uuid AND is_active=true AND role IN ('admin','expert','company_owner','care_coordinator')`
    if (!actor) throw new Error('Forbidden')
    await sql`SELECT set_config('app.current_user_role',${actor.role},true),set_config('app.current_agency_id',${actor.agency_id ?? ''},true)`
    const [record] = await sql<
      { agency_id: string }[]
    >`SELECT agency_id FROM public.caregiver_members WHERE id=${id}::uuid`
    if (!record) throw new Error('Caregiver unavailable.')
    return withAgencyStaffAccess(record.agency_id, async (current) => {
      if (current.role !== 'admin' && current.role !== 'expert')
        await assertAgencyCapability(record.agency_id, 'caregiver_management')
      return run(current)
    })
  })
}

/** Only server-generated additions or a persisted exact deletion are accepted; client snapshots are ignored. */
export async function changeCaregiverDocuments(
  id: string,
  change: { append: PatientDocument[] } | { remove: string },
) {
  return withCaregiverDocumentAccess(id, async (actor) => {
    const [record] = await sql<
      { documents: PatientDocument[] | null }[]
    >`SELECT documents FROM public.caregiver_members
      WHERE id=${id}::uuid AND agency_id=${actor.agencyId}::uuid FOR UPDATE`
    if (!record) throw new Error('Caregiver unavailable.')
    const existing = record.documents ?? []
    let removed: PatientDocument | undefined
    if ('remove' in change) {
      removed = existing.find((document) => document.path === change.remove)
      if (!removed)
        throw new Error('Document unavailable. Refresh before retrying.')
    }
    const documents =
      'append' in change
        ? [...existing, ...change.append]
        : existing.filter((document) => document.path !== change.remove)
    await sql`UPDATE public.caregiver_members SET documents=${JSON.stringify(documents)}::jsonb
      WHERE id=${id}::uuid AND agency_id=${actor.agencyId}::uuid`
    await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES(${actor.agencyId}::uuid,'caregiver_members',${id}::uuid,'UPDATE',${actor.id}::uuid,
        ${JSON.stringify({ operation: 'append' in change ? 'append_caregiver_documents' : 'remove_caregiver_document', document_count: documents.length })}::jsonb)`
    return { documents, removed }
  })
}
