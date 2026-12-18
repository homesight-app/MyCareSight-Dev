'use server'

import { revalidatePath, revalidateTag } from 'next/cache'
import { CACHE_TAG_CAREGIVER_VISIT_EXECUTION, caregiverVisitExecutionTag } from '@/lib/cache-tags'
import {
  readManagerVisitTaskNotes, readManagerVisitTaskPage, updateManagerVisitTask,
} from '@/lib/repositories/manager-visit-tasks'
import { managerVisitTaskUpdateSchema } from '@/lib/schemas/manager-visit-tasks'

export async function readManagerVisitTaskPageAction(visitId: string, page: number) {
  return readManagerVisitTaskPage({ visitId, page })
}

export async function readManagerVisitTaskNotesAction(visitId: string, taskId: string, before: string | null) {
  return readManagerVisitTaskNotes({ visitId, taskId, before })
}

export async function updateManagerVisitTaskAction(input: unknown) {
  const result = await updateManagerVisitTask(input)
  if (result.success) {
    const { visitId } = managerVisitTaskUpdateSchema.parse(input)
    revalidatePath(`/pages/caregiver/my-care-visits/${visitId}`)
    revalidateTag(caregiverVisitExecutionTag(visitId))
    revalidateTag(CACHE_TAG_CAREGIVER_VISIT_EXECUTION)
  }
  return result
}
