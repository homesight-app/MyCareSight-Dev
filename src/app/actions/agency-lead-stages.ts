'use server'

import { revalidatePath, revalidateTag } from 'next/cache'
import { withUserContext } from '@/db'
import { z } from 'zod'
import { ensureAgencyLeadPipeline } from '@/lib/repositories/agency-lead-pipeline'
import { BranchError } from '@/lib/repositories/agency-branches'
import { createAgencyStage, updateAgencyStage, deleteAgencyStage, reorderAgencyStages } from '@/lib/repositories/agency-lead-stage-settings'
import { createAgencyStageSchema, updateAgencyStageSchema, agencyStageOrderSchema } from '@/lib/schemas/agency-lead-stage'
import { CACHE_TAG_AGENCY_LEAD_STAGES } from '@/lib/cache-tags'
import { requirePlatformStaffOrAgencyRole } from '@/lib/permissions'
import { zodErrorToFieldErrors } from '@/lib/validation'

function refreshStages() {
  // A cache failure must not misreport a committed mutation as a failed save.
  try {
    revalidateTag(CACHE_TAG_AGENCY_LEAD_STAGES)
    revalidatePath('/pages/agency/leads', 'layout')
    revalidatePath('/pages/agency/reports/lead-pipeline')
    revalidatePath('/pages/agency/configuration')
  } catch { /* Refreshing the screen still reads the committed stage. */ }
}

function mutationError(error: unknown) {
  return error instanceof BranchError ? error.message : 'Unable to save stages. Try again.'
}

export async function getAgencyLeadStagesAction(agencyId: string) {
  if (!z.uuid().safeParse(agencyId).success) return { success: false as const, error: 'Invalid agency.', data: null }
  try {
    const { error, session } = await requirePlatformStaffOrAgencyRole(agencyId)
    if (error || !session) return { success: false as const, error: error ?? 'Not authenticated', data: null }
    const { data } = await withUserContext(session.user.id, session.profile?.role ?? '', agencyId,
      () => ensureAgencyLeadPipeline(agencyId, session.user.id))
    return { success: true as const, error: null, data }
  } catch {
    return { success: false as const, error: 'Unable to load stages. Try again.', data: null }
  }
}

export async function createAgencyLeadStageAction(
  agencyId: string,
  stageData: { label: string; color: string }
) {
  const parsed = createAgencyStageSchema.safeParse(stageData)
  if (!z.uuid().safeParse(agencyId).success || !parsed.success) {
    return { success: false as const, error: 'Check the stage label and color.', data: null,
      ...(!parsed.success ? { fieldErrors: zodErrorToFieldErrors(parsed.error) } : {}) }
  }
  try {
    const data = await createAgencyStage(agencyId, parsed.data)
    refreshStages()
    return { success: true as const, error: null, data }
  } catch (error) { return { success: false as const, error: mutationError(error), data: null } }
}

export async function updateAgencyLeadStageAction(
  agencyId: string,
  stageId: string,
  updates: { label?: string; color?: string; sort_order?: number }
) {
  const parsed = updateAgencyStageSchema.safeParse(updates)
  if (!z.uuid().safeParse(agencyId).success || !z.uuid().safeParse(stageId).success || !parsed.success) {
    return { success: false as const, error: 'Check the stage changes.', data: null,
      ...(!parsed.success ? { fieldErrors: zodErrorToFieldErrors(parsed.error) } : {}) }
  }
  try {
    const data = await updateAgencyStage(agencyId, stageId, parsed.data)
    refreshStages()
    return { success: true as const, error: null, data }
  } catch (error) { return { success: false as const, error: mutationError(error), data: null } }
}

export async function deleteAgencyLeadStageAction(agencyId: string, stageId: string) {
  if (!z.uuid().safeParse(agencyId).success || !z.uuid().safeParse(stageId).success) {
    return { success: false as const, error: 'Invalid stage.' }
  }
  try {
    await deleteAgencyStage(agencyId, stageId)
    refreshStages()
    return { success: true as const, error: null }
  } catch (error) { return { success: false as const, error: mutationError(error) } }
}

export async function reorderAgencyLeadStagesAction(agencyId: string, orderedIds: string[]) {
  const parsed = agencyStageOrderSchema.safeParse(orderedIds)
  if (!z.uuid().safeParse(agencyId).success || !parsed.success) return { success: false as const, error: 'Invalid stage order.' }
  try {
    await reorderAgencyStages(agencyId, parsed.data)
    refreshStages()
    return { success: true as const, error: null }
  } catch (error) { return { success: false as const, error: mutationError(error) } }
}
