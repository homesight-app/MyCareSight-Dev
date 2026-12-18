import 'server-only'

import sql from '@/db'
import { withCareOperationsManager, type FinancialReadActor } from '@/lib/repositories/visit-financial-reads'
import { databaseTimestamp, type DatabaseTemporalValue } from '@/lib/database-date-contract'
import {
  TASK_NOTE_PAGE_SIZE, VISIT_TASK_PAGE_SIZE,
  type ManagerVisitTaskNote, type ManagerVisitTaskNotes, type ManagerVisitTaskPage,
  managerVisitTaskNotesSchema, managerVisitTaskPageSchema, managerVisitTaskUpdateSchema,
} from '@/lib/schemas/manager-visit-tasks'
import { zodErrorToFieldErrors } from '@/lib/validation'
import { extractVisitTaskToken, formatVisitTaskName, isUuidToken } from '@/lib/visit-task-codes'

async function audit(
  actor: FinancialReadActor, visitId: string, recordId: string, action: 'READ' | 'INSERT',
  details: { operation: string; count?: number; completed?: boolean; added_note?: boolean }
) {
  await sql`INSERT INTO public.audit_log
    (agency_id, table_name, record_id, action, performed_by_user_id, details)
    VALUES (${actor.agencyId}::uuid, 'visit_task_documentation', ${recordId}::uuid, ${action},
      ${actor.id}::uuid, ${JSON.stringify({ scheduled_visit_id: visitId, ...details })}::jsonb)`
}

export async function readManagerVisitTaskPage(input: unknown): Promise<{ data: ManagerVisitTaskPage } | { error: string }> {
  const parsed = managerVisitTaskPageSchema.safeParse(input)
  if (!parsed.success) return { error: 'Invalid visit request.' }
  const { visitId, page } = parsed.data

  try {
    return await withCareOperationsManager(async actor => {
      const [visit] = await sql<{ can_document: boolean }[]>`
        SELECT coalesce(caregiver_member_id IS NOT NULL AND status IN ('in_progress','completed'),false) AS can_document
        FROM public.scheduled_visits WHERE id=${visitId}::uuid AND agency_id=${actor.agencyId}::uuid
      `
      if (!visit) return { error: 'Visit not found.' }

      const rows = await sql<{
        id: string; legacy_task_code: string | null; name: string | null; notes: string | null
        completed: boolean; completed_by_manager: boolean
      }[]>`
        SELECT task.id, task.legacy_task_code, task.notes, catalog.name,
          task.completed_at IS NOT NULL AS completed,
          EXISTS (SELECT 1 FROM public.visit_task_documentation evidence
            WHERE evidence.agency_id=task.agency_id AND evidence.scheduled_visit_task_id=task.id
              AND evidence.completed_at=task.completed_at) AS completed_by_manager
        FROM public.scheduled_visit_tasks task
        LEFT JOIN public.task_catalog catalog ON catalog.id=task.task_id
        WHERE task.scheduled_visit_id=${visitId}::uuid AND task.agency_id=${actor.agencyId}::uuid
        ORDER BY task.sort_order, task.id
        LIMIT ${VISIT_TASK_PAGE_SIZE + 1} OFFSET ${page * VISIT_TASK_PAGE_SIZE}
      `
      const tasks = rows.slice(0, VISIT_TASK_PAGE_SIZE)
      const legacyIds = [...new Set(tasks.filter(task => !task.name)
        .map(task => extractVisitTaskToken(task.legacy_task_code)).filter(isUuidToken))]
      const catalog = legacyIds.length ? await sql<{ id: string; name: string; code: string }[]>`
        SELECT id, name, code FROM public.task_catalog WHERE id=ANY(${legacyIds}::uuid[])
      ` : []
      const names = new Map(catalog.map(task => [task.id, task.name?.trim() || task.code?.trim()]))

      await audit(actor, visitId, visitId, 'READ', { operation: 'list_tasks', count: tasks.length })
      return { data: {
        canDocument: visit.can_document,
        hasNext: rows.length > VISIT_TASK_PAGE_SIZE,
        tasks: tasks.map(task => {
          const token = extractVisitTaskToken(task.legacy_task_code)
          const name = task.name?.trim() || names.get(token) || (isUuidToken(token) ? '' : token) || 'Care task'
          return {
            id: task.id, name: formatVisitTaskName(name, task.legacy_task_code ?? ''),
            instructions: task.notes, completed: task.completed, completedByManager: task.completed_by_manager,
          }
        }),
      } }
    })
  } catch {
    return { error: 'Unable to load visit tasks.' }
  }
}

export async function readManagerVisitTaskNotes(input: unknown): Promise<{ data: ManagerVisitTaskNotes } | { error: string }> {
  const parsed = managerVisitTaskNotesSchema.safeParse(input)
  if (!parsed.success) return { error: 'Invalid task request.' }
  const { visitId, taskId, before } = parsed.data

  try {
    return await withCareOperationsManager(async actor => {
      const [task] = await sql`SELECT id FROM public.scheduled_visit_tasks
        WHERE id=${taskId}::uuid AND scheduled_visit_id=${visitId}::uuid AND agency_id=${actor.agencyId}::uuid`
      if (!task) return { error: 'Task not found.' }

      const rows = await sql<(Omit<ManagerVisitTaskNote, 'recordedAt'> & { recordedAt: DatabaseTemporalValue })[]>`
        SELECT entry.id, entry.note, entry.recorded_at AS "recordedAt", entry.recorded_by_role AS "recordedByRole",
          profile.full_name AS "recordedByName"
        FROM public.visit_task_documentation entry
        LEFT JOIN public.user_profiles profile
          ON profile.id=entry.recorded_by_user_id AND profile.agency_id=entry.agency_id
        WHERE entry.agency_id=${actor.agencyId}::uuid AND entry.scheduled_visit_task_id=${taskId}::uuid
          AND entry.note IS NOT NULL AND (${before}::uuid IS NULL OR (entry.recorded_at,entry.id) < (
            SELECT recorded_at,id FROM public.visit_task_documentation
            WHERE id=${before}::uuid AND scheduled_visit_task_id=${taskId}::uuid
              AND agency_id=${actor.agencyId}::uuid AND note IS NOT NULL
          ))
        ORDER BY entry.recorded_at DESC,entry.id DESC LIMIT ${TASK_NOTE_PAGE_SIZE + 1}
      `
      const notes = rows.slice(0, TASK_NOTE_PAGE_SIZE).map(note => ({
        ...note, recordedAt: databaseTimestamp(note.recordedAt),
      }))
      await audit(actor, visitId, taskId, 'READ', { operation: 'list_task_notes', count: notes.length })
      return { data: {
        notes, next: rows.length > TASK_NOTE_PAGE_SIZE ? notes.at(-1)!.id : null,
      } }
    })
  } catch {
    return { error: 'Unable to load task notes.' }
  }
}

type UpdateResult =
  | { success: true; completed: boolean; completedByManager: boolean }
  | { success: false; error: string; fieldErrors?: Record<string, string[]> }

export async function updateManagerVisitTask(input: unknown): Promise<UpdateResult> {
  const parsed = managerVisitTaskUpdateSchema.safeParse(input)
  if (!parsed.success) {
    const { ['values.note']: note } = zodErrorToFieldErrors(parsed.error)
    return { success: false, error: 'Check the task update and try again.', fieldErrors: note ? { note } : undefined }
  }
  const { visitId, taskId, values } = parsed.data

  try {
    return await withCareOperationsManager(async actor => {
      const [visit] = await sql<{ caregiver_member_id: string | null; status: string }[]>`
        SELECT caregiver_member_id,status FROM public.scheduled_visits
        WHERE id=${visitId}::uuid AND agency_id=${actor.agencyId}::uuid FOR UPDATE
      `
      if (!visit) return { success: false, error: 'Visit not found.' }
      if (!visit.caregiver_member_id || !['in_progress', 'completed'].includes(visit.status)) {
        return { success: false, error: 'Only in-progress or completed visits with an assigned caregiver can be documented.' }
      }

      const [task] = await sql<{ completed: boolean; completed_by_manager: boolean }[]>`
        SELECT task.completed_at IS NOT NULL AS completed,
          EXISTS(SELECT 1 FROM public.visit_task_documentation evidence
            WHERE evidence.scheduled_visit_task_id=task.id AND evidence.agency_id=task.agency_id
              AND evidence.completed_at=task.completed_at) AS completed_by_manager
        FROM public.scheduled_visit_tasks task
        WHERE id=${taskId}::uuid AND scheduled_visit_id=${visitId}::uuid AND agency_id=${actor.agencyId}::uuid
      `
      if (!task) return { success: false, error: 'Task not found.' }
      const complete = values.complete && !task.completed
      if (complete) {
        const [changed] = await sql`UPDATE public.scheduled_visit_tasks
          SET completed_at=transaction_timestamp(),updated_at=transaction_timestamp()
          WHERE id=${taskId}::uuid AND scheduled_visit_id=${visitId}::uuid AND agency_id=${actor.agencyId}::uuid
            AND completed_at IS NULL RETURNING id`
        if (!changed) throw new Error('Task completion did not update a row')
      }

      if (complete || values.note) {
        const [entry] = await sql<{ id: string }[]>`INSERT INTO public.visit_task_documentation
          (agency_id, scheduled_visit_task_id, caregiver_member_id, completed_at, note)
          VALUES (${actor.agencyId}::uuid,${taskId}::uuid,${visit.caregiver_member_id}::uuid,
            CASE WHEN ${complete} THEN transaction_timestamp() END,${values.note || null}) RETURNING id`
        if (!entry) throw new Error('Task documentation did not return a row')
        await audit(actor, visitId, entry.id, 'INSERT', {
          operation: 'document_task', completed: complete, added_note: Boolean(values.note),
        })
      }
      return {
        success: true, completed: task.completed || complete,
        completedByManager: task.completed_by_manager || complete,
      }
    })
  } catch {
    return { success: false, error: 'Unable to save the task update. Try again.' }
  }
}
