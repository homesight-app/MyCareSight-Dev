'use server'

import { previewRecurringCarePlan } from '@/lib/repositories/recurring-care-plan-tasks'
import { withCareOperationsManager } from '@/lib/repositories/visit-financial-reads'

export async function previewRecurringCarePlanAction(input: unknown) {
  try {
    return await withCareOperationsManager(actor => previewRecurringCarePlan(actor, input))
  } catch {
    return { error: 'Unable to load the care plan preview.' }
  }
}
