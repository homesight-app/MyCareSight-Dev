'use server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { clientStatusChangeSchema } from '@/lib/schemas/client-status'
import { zodErrorToFieldErrors } from '@/lib/validation'
import { changeClientStatus } from '@/lib/repositories/client-status'
import { BranchError } from '@/lib/repositories/agency-branches'
import { CACHE_TAG_AGENCY_CLIENT_DETAIL } from '@/lib/cache-tags'
import { z } from 'zod'
import { cancelClientStatusSchedule } from '@/lib/repositories/client-status-schedules'
import { reportDatabaseDiagnostic } from '@/lib/observability/database-diagnostics'

export async function changeClientStatusAction(input: unknown) {
  const parsed = clientStatusChangeSchema.safeParse(input)
  if (!parsed.success) return { success: false as const, fieldErrors: zodErrorToFieldErrors(parsed.error) }
  try {
    const result = await changeClientStatus(parsed.data)
    try {
      revalidatePath('/pages/agency/clients')
      revalidatePath(`/pages/agency/clients/${parsed.data.patientId}`)
      revalidateTag(CACHE_TAG_AGENCY_CLIENT_DETAIL)
    } catch { /* The committed save remains successful when invalidation is unavailable. */ }
    return { success: true as const, ...result }
  } catch (error) {
    return { success: false as const, error: error instanceof BranchError ? error.message : 'Unable to change client status. Refresh before retrying.' }
  }
}

export async function cancelClientStatusScheduleAction(input: unknown) {
  const parsed = z.object({ patientId: z.uuid(), scheduleId: z.uuid() }).strict().safeParse(input)
  if (!parsed.success) return { success: false as const, error: 'Invalid scheduled change.' }
  try {
    const result = await cancelClientStatusSchedule(parsed.data.patientId, parsed.data.scheduleId)
    try {
      revalidatePath('/pages/agency/clients')
      revalidatePath(`/pages/agency/clients/${parsed.data.patientId}`)
      revalidateTag(CACHE_TAG_AGENCY_CLIENT_DETAIL)
    } catch { /* The committed cancellation remains successful. */ }
    return { success: true as const, ...result }
  } catch (error) {
    if (!(error instanceof BranchError)) reportDatabaseDiagnostic('client-status-cancel','failed',error)
    return { success: false as const, error: error instanceof BranchError ? error.message : 'Unable to cancel scheduled status change. Refresh before retrying.' }
  }
}
