import 'server-only'
import sql from '@/db'
import { BranchError, withBranchActor } from '@/lib/repositories/agency-branches'
import { createAgencyLeadStage, reorderAgencyLeadStages } from '@/lib/supabase/query/leads'
import type { AgencyLeadStage } from '@/lib/constants/lead-configs'
import type { z } from 'zod'
import type { createAgencyStageSchema, updateAgencyStageSchema } from '@/lib/schemas/agency-lead-stage'

type Actor = { id: string; agencyId: string }

// Fresh active profile and membership, then the submitted agency is checked again
// inside the same authorized transaction. RLS is additional protection only.
function asOwner<T>(agencyId: string, run: (actor: Actor) => Promise<T>) {
  return withBranchActor(true, actor => {
    if (actor.agencyId !== agencyId) throw new BranchError('Forbidden')
    return run(actor)
  }, false)
}

async function audit(actor: Actor, stageId: string | null, action: 'CREATE' | 'UPDATE' | 'DELETE', operation: string) {
  await sql`INSERT INTO public.audit_log
    (agency_id, table_name, record_id, action, performed_by_user_id, details)
    VALUES (${actor.agencyId}::uuid, 'agency_lead_stages', ${stageId}::uuid, ${action},
      ${actor.id}::uuid, ${JSON.stringify({ operation })}::jsonb)`
}

async function lockStage(agencyId: string, stageId: string) {
  const [stage] = await sql<AgencyLeadStage[]>`SELECT id, key, label, color, sort_order, is_entry, is_won, is_lost
    FROM public.agency_lead_stages WHERE agency_id = ${agencyId}::uuid AND id = ${stageId}::uuid FOR UPDATE`
  if (!stage) throw new BranchError('Stage not found or not authorized.')
  if (stage.is_entry || stage.is_won || stage.is_lost) throw new BranchError('This stage is locked and cannot be changed.')
  return stage
}

export function createAgencyStage(agencyId: string, data: z.infer<typeof createAgencyStageSchema>) {
  return asOwner(agencyId, async actor => {
    const [agency] = await sql`SELECT id FROM public.agencies WHERE id = ${agencyId}::uuid FOR UPDATE`
    if (!agency) throw new BranchError('Agency not found.')
    const result = await createAgencyLeadStage(agencyId, data)
    if (result.error || !result.data) throw new Error('Stage not saved')
    await audit(actor, result.data.id, 'CREATE', 'create_agency_lead_stage')
    return result.data as AgencyLeadStage
  })
}

export function updateAgencyStage(agencyId: string, stageId: string, updates: z.infer<typeof updateAgencyStageSchema>) {
  return asOwner(agencyId, async actor => {
    const stage = await lockStage(agencyId, stageId)
    // Explicit columns preserve the immutable key, ownership and outcome flags.
    const [saved] = await sql<AgencyLeadStage[]>`UPDATE public.agency_lead_stages
      SET label = ${updates.label ?? stage.label}, color = ${updates.color ?? stage.color},
        sort_order = ${updates.sort_order ?? stage.sort_order}
      WHERE agency_id = ${agencyId}::uuid AND id = ${stageId}::uuid
      RETURNING id, key, label, color, sort_order, is_entry, is_won, is_lost`
    if (!saved) throw new Error('Stage not saved')
    await audit(actor, stageId, 'UPDATE', 'update_agency_lead_stage')
    return saved
  })
}

export function deleteAgencyStage(agencyId: string, stageId: string) {
  return asOwner(agencyId, async actor => {
    // Lead assignment takes FOR KEY SHARE on this row in its transaction.
    // Wait for an assignment to commit before checking usage; a later assignment
    // waits here and fails validation after deletion. Never lock lead rows here.
    const stage = await lockStage(agencyId, stageId)
    const [usage] = await sql<{ used: boolean }[]>`SELECT EXISTS (
      SELECT 1 FROM public.leads WHERE agency_id = ${agencyId}::uuid AND stage = ${stage.key}
    ) AS used`
    if (usage.used) throw new BranchError('This stage is used by existing leads. Rename it instead, or reassign editable leads before deleting it.')
    const removed = await sql`DELETE FROM public.agency_lead_stages
      WHERE agency_id = ${agencyId}::uuid AND id = ${stageId}::uuid
        AND NOT is_entry AND NOT is_won AND NOT is_lost RETURNING id`
    if (removed.length !== 1) throw new Error('Stage not deleted')
    await audit(actor, stageId, 'DELETE', 'delete_agency_lead_stage')
  })
}

export function reorderAgencyStages(agencyId: string, orderedIds: string[]) {
  return asOwner(agencyId, async actor => {
    await sql`SELECT id FROM public.agencies WHERE id = ${agencyId}::uuid FOR UPDATE`
    const current = await sql<{ id: string }[]>`SELECT id FROM public.agency_lead_stages
      WHERE agency_id = ${agencyId}::uuid ORDER BY id FOR UPDATE`
    const submitted = new Set(orderedIds)
    if (current.length !== submitted.size || current.some(stage => !submitted.has(stage.id))) {
      throw new BranchError('The stage list changed. Refresh before reordering.')
    }
    const result = await reorderAgencyLeadStages(agencyId, orderedIds)
    if (result.error) throw new Error('Stages not reordered')
    await audit(actor, null, 'UPDATE', 'reorder_agency_lead_stages')
  })
}
