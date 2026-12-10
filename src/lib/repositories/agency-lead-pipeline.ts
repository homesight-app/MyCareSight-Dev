import 'server-only'

import sql from '@/db'
import { getAgencyLeadStages, seedDefaultAgencyLeadStages } from '@/lib/supabase/query/leads'

/**
 * Called only inside an authenticated, agency-authorized database transaction.
 * Existing pipelines are read unchanged. A successful empty read is initialized
 * once under the agency lock; read/write/audit failures roll back the caller.
 */
export async function ensureAgencyLeadPipeline(agencyId: string, actorId: string) {
  const initial = await getAgencyLeadStages(agencyId)
  if (initial.error) throw new Error('Unable to load agency lead stages.')
  if (initial.data?.length) return { data: initial.data, error: null }

  const [agency] = await sql`SELECT id FROM public.agencies WHERE id = ${agencyId}::uuid FOR UPDATE`
  if (!agency) throw new Error('Agency not available.')
  // Another first request may have initialized this agency while we waited.
  const current = await getAgencyLeadStages(agencyId)
  if (current.error) throw new Error('Unable to load agency lead stages.')
  if (current.data?.length) return { data: current.data, error: null }

  const seeded = await seedDefaultAgencyLeadStages(agencyId)
  if (seeded.error || !seeded.data?.length) throw new Error('Unable to initialize agency lead stages.')
  await sql`INSERT INTO public.audit_log
    (agency_id, table_name, record_id, action, performed_by_user_id, details)
    VALUES (${agencyId}::uuid, 'agency_lead_stages', NULL, 'CREATE', ${actorId}::uuid,
      '{"operation":"initialize_default_lead_pipeline"}'::jsonb)`
  return { data: seeded.data, error: null }
}
