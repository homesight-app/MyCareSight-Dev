import { z } from 'zod'

export const VISIT_TASK_PAGE_SIZE = 25
export const TASK_NOTE_PAGE_SIZE = 10

export const managerVisitTaskFormSchema = z.object({
  complete: z.boolean(),
  note: z.string().trim().max(4000, 'Use 4,000 characters or fewer.'),
}).refine(values => values.complete || values.note.length > 0, {
  path: ['note'],
  message: 'Mark the task complete or add a note.',
})

const visitId = z.uuid()
const taskId = z.uuid()
export const managerVisitTaskPageSchema = z.object({
  visitId,
  page: z.number().int().nonnegative().max(10_000),
})
export const managerVisitTaskNotesSchema = z.object({
  visitId,
  taskId,
  before: z.uuid().nullable(),
})
export const managerVisitTaskUpdateSchema = z.object({
  visitId,
  taskId,
  values: managerVisitTaskFormSchema,
})

export type ManagerVisitTaskForm = z.infer<typeof managerVisitTaskFormSchema>
export type ManagerVisitTask = {
  id: string
  name: string
  instructions: string | null
  completed: boolean
  completedByManager: boolean
}
export type ManagerVisitTaskPage = {
  tasks: ManagerVisitTask[]
  canDocument: boolean
  hasNext: boolean
}
export type ManagerVisitTaskNote = {
  id: string
  note: string
  recordedAt: string
  recordedByRole: 'company_owner' | 'care_coordinator'
  recordedByName: string | null
}
export type ManagerVisitTaskNotes = {
  notes: ManagerVisitTaskNote[]
  next: string | null
}
