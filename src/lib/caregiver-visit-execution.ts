import 'server-only'

import sql from '@/db'
import * as q from '@/lib/supabase/query'
import type { ScheduleRow } from '@/lib/supabase/query/schedules'
import { patientFullName } from '@/lib/patient-name'
import { caregiverVisitLocation } from '@/lib/visit-location-label'
import { canCaregiverStartVisit, visitStatusFromScheduleRow, visitStatusLabel } from '@/lib/visit-status'
import { extractVisitTaskToken, formatVisitTaskName, isUuidToken, visitTaskSlotKey } from '@/lib/visit-task-codes'

export type CaregiverExecutionTaskDTO = {
  id: string
  name: string
  tags: string[]
  asNeeded: boolean
  completed: boolean
  instructions: string | null
}

export type CaregiverVisitExecutionDTO = {
  visitId: string
  clientName: string
  serviceName: string
  dateLabel: string
  dateLabelLong: string
  timeLabel: string
  durationLabel: string
  locationLine: string
  locationShort: string
  visitStatus: string
  /** Caregiver-facing execution or lifecycle status. */
  statusLabel: string
  tasks: CaregiverExecutionTaskDTO[]
  timeEntryId: string | null
  clockInAt: string | null
  clockOutAt: string | null
  caregiverNotes: string | null
  canExecute: boolean
}

type PatientRow = {
  id: string
  first_name?: string | null
  last_name?: string | null
  city?: string | null
  state?: string | null
  street_address?: string | null
}

function formatDateLabel(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00`)
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
}

function formatDateLabelLong(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00`)
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' })
}

function formatTimeLabel(start: string | null, end: string | null): string {
  const s = (start ?? '').slice(0, 5)
  const e = (end ?? '').slice(0, 5)
  if (s && e) return `${s} – ${e}`
  return s || e || '-'
}

function formatDurationLabel(start: string | null, end: string | null): string {
  if (!start || !end) return ''
  const base = new Date('2000-01-01T00:00:00')
  const [sh, sm] = start.slice(0, 5).split(':').map(Number)
  const [eh, em] = end.slice(0, 5).split(':').map(Number)
  if (!Number.isFinite(sh) || !Number.isFinite(sm) || !Number.isFinite(eh) || !Number.isFinite(em)) return ''
  const a = new Date(base)
  const b = new Date(base)
  a.setHours(sh, sm, 0, 0)
  b.setHours(eh, em, 0, 0)
  const diffMin = Math.max(0, Math.round((b.getTime() - a.getTime()) / 60000))
  if (!diffMin) return ''
  return `(${diffMin} min)`
}

function serviceTypeTag(serviceType: string | null | undefined): string {
  const s = (serviceType ?? '').toLowerCase()
  if (s === 'skilled') return 'Skilled Care'
  return 'Personal Care'
}

function deriveStatusLabel(
  row: ScheduleRow,
  clockInAt: string | null,
  clockOutAt: string | null
): string {
  const status = visitStatusFromScheduleRow(row)
  if (status !== 'scheduled') return visitStatusLabel(status)
  if (clockInAt && !clockOutAt) return 'In Progress'
  return 'Not Started'
}

type FlatTaskRow = {
  id: string
  legacy_task_code: string | null
  sort_order: number
  completed_at: string | null
  notes: string | null
  task_id: string | null
  task_catalog_name: string | null
  task_catalog_code: string | null
  task_category_name: string | null
}

export type CaregiverPastVisitSummaryTaskDTO = {
  id: string
  name: string
  categoryLabel: string
  completed: boolean
  completedAtLabel: string | null
  instructions: string | null
}

export type CaregiverPastVisitSummaryDTO = {
  visitId: string
  clientName: string
  dateSubtitle: string
  serviceName: string
  locationShort: string
  scheduledTimeRange: string
  statusLabel: string
  clockInLabel: string | null
  clockOutLabel: string | null
  caregiverNotes: string | null
  scheduleNotes: string | null
  tasks: CaregiverPastVisitSummaryTaskDTO[]
}

function formatScheduleWindowAmPm(start: string | null, end: string | null): string {
  const toAmPm = (hm: string) => {
    const raw = (hm ?? '').slice(0, 5)
    if (!raw || !/^\d{2}:\d{2}$/.test(raw)) return ''
    const [h, m] = raw.split(':').map(Number)
    if (!Number.isFinite(h) || !Number.isFinite(m)) return ''
    const d = new Date(2000, 0, 1, h, m, 0, 0)
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  }
  const a = toAmPm(start ?? '')
  const b = toAmPm(end ?? '')
  if (a && b) return `${a} – ${b}`
  return a || b || '-'
}

function formatInstantAmPm(iso: string | null | undefined): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

async function loadTasksWithCatalog(visitId: string): Promise<FlatTaskRow[]> {
  return sql<FlatTaskRow[]>`
    SELECT svt.id, svt.legacy_task_code, svt.sort_order, svt.completed_at, svt.notes, svt.task_id,
           tc.name  AS task_catalog_name,
           tc.code  AS task_catalog_code,
           tcat.name AS task_category_name
    FROM scheduled_visit_tasks svt
    LEFT JOIN task_catalog tc ON tc.id = svt.task_id
    LEFT JOIN task_categories tcat ON tcat.id = tc.category_id
    WHERE svt.scheduled_visit_id = ${visitId}
    ORDER BY svt.sort_order ASC, svt.id ASC
  `
}

async function resolveUuidTaskNames(rawTasks: FlatTaskRow[]): Promise<Map<string, string>> {
  const uuidTokens = Array.from(
    new Set(
      rawTasks
        .map((t) => extractVisitTaskToken(t.legacy_task_code ?? ''))
        .filter(isUuidToken)
    )
  )
  const taskNameById = new Map<string, string>()
  if (uuidTokens.length > 0) {
    const catRows = await sql<{ id: string; name: string | null; code: string | null }[]>`
      SELECT id, name, code FROM task_catalog WHERE id = ANY(${uuidTokens}::uuid[])
    `
    for (const r of catRows) {
      const id = (r.id ?? '').trim()
      if (!id) continue
      const label = (r.name ?? '').trim() || (r.code ?? '').trim()
      if (label) taskNameById.set(id, label)
    }
  }
  return taskNameById
}

/** Read-only summary for Past tab modal (assigned caregiver only). */
export async function fetchCaregiverPastVisitSummary(
  visitId: string,
  caregiverMemberId: string,
  caregiverAgencyId: string | null
): Promise<{ data: CaregiverPastVisitSummaryDTO | null; error?: string }> {
  const { data: rows, error: visitErr } = await q.getScheduledVisitsByIdsAsScheduleRows([visitId])
  if (visitErr || !rows?.length) {
    return { data: null, error: visitErr?.message || 'Visit not found.' }
  }
  const row = rows[0]!
  const assignedId = String(row.caregiver_id ?? '').toLowerCase()
  const memberId = String(caregiverMemberId ?? '').toLowerCase()
  if (!assignedId || assignedId !== memberId) {
    return { data: null, error: 'You are not assigned to this visit.' }
  }
  if (caregiverAgencyId && row.agency_id !== caregiverAgencyId) {
    return { data: null, error: 'Visit not found.' }
  }

  try {
    const [patient] = await sql<PatientRow[]>`
      SELECT id, first_name, last_name, city, state, street_address
      FROM patients WHERE id = ${row.patient_id} LIMIT 1
    `
    const p = patient ?? null
    const { locationShort } = caregiverVisitLocation(row, p)
    const clientName = p ? patientFullName(p as { first_name: string; last_name: string }) : 'Client'

    const rawTasks = await loadTasksWithCatalog(visitId)
    const taskNameById = await resolveUuidTaskNames(rawTasks)

    const svcTag = serviceTypeTag(row.service_type)
    const typeLabel = (row.type ?? '').trim() || svcTag

    const tasks: CaregiverPastVisitSummaryTaskDTO[] = rawTasks.map((t) => {
      const legacy = t.legacy_task_code ?? ''
      const token = extractVisitTaskToken(legacy)
      const fromCatalog = t.task_catalog_name?.trim()
      const fromMap = token ? taskNameById.get(token) : undefined
      const name = (fromCatalog && fromCatalog.length > 0 ? fromCatalog : fromMap) || token || 'Task'

      const categoryName = t.task_category_name?.trim() || null
      const categoryLabel = (categoryName || typeLabel || 'Tasks').toUpperCase()

      const completed = !!t.completed_at
      const instructions = t.notes?.trim() ? t.notes.trim() : null

      return {
        id: t.id,
        name: formatVisitTaskName(name, legacy),
        categoryLabel,
        completed,
        completedAtLabel: completed ? formatInstantAmPm(t.completed_at) : null,
        instructions,
      }
    })

    const [entry] = await sql<{
      clock_in_time: string | null
      clock_out_time: string | null
      caregiver_notes: string | null
    }[]>`
      SELECT clock_in_time, clock_out_time, caregiver_notes
      FROM visit_time_entries
      WHERE scheduled_visit_id = ${visitId}
      LIMIT 1
    `

    const clockInAt = entry?.clock_in_time ?? null
    const clockOutAt = entry?.clock_out_time ?? null
    const statusLabel = deriveStatusLabel(row, clockInAt, clockOutAt)

    return {
      data: {
        visitId: row.id,
        clientName,
        dateSubtitle: formatDateLabelLong(row.date),
        serviceName: typeLabel,
        locationShort,
        scheduledTimeRange: formatScheduleWindowAmPm(row.start_time, row.end_time),
        statusLabel,
        clockInLabel: formatInstantAmPm(clockInAt),
        clockOutLabel: formatInstantAmPm(clockOutAt),
        caregiverNotes: entry?.caregiver_notes?.trim() ? entry.caregiver_notes.trim() : null,
        scheduleNotes: row.notes?.trim() ? row.notes.trim() : null,
        tasks,
      },
    }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'Could not load visit summary.' }
  }
}

export async function fetchCaregiverVisitExecutionDetail(
  visitId: string,
  caregiverMemberId: string,
  caregiverAgencyId: string | null
): Promise<{ data: CaregiverVisitExecutionDTO | null; error?: string }> {
  const { data: rows, error: visitErr } = await q.getScheduledVisitsByIdsAsScheduleRows([visitId])
  if (visitErr || !rows?.length) {
    return { data: null, error: visitErr?.message || 'Visit not found.' }
  }
  const row = rows[0]!
  const assignedId = String(row.caregiver_id ?? '').toLowerCase()
  const memberId = String(caregiverMemberId ?? '').toLowerCase()
  if (!assignedId || assignedId !== memberId) {
    return { data: null, error: 'You are not assigned to this visit.' }
  }
  if (caregiverAgencyId && row.agency_id !== caregiverAgencyId) {
    return { data: null, error: 'Visit not found.' }
  }

  try {
    const [patient] = await sql<PatientRow[]>`
      SELECT id, first_name, last_name, city, state, street_address
      FROM patients WHERE id = ${row.patient_id} LIMIT 1
    `
    const p = patient ?? null
    const { locationShort, locationLine } = caregiverVisitLocation(row, p)
    const clientName = p ? patientFullName(p as { first_name: string; last_name: string }) : 'Client'

    const rawTasks = await loadTasksWithCatalog(visitId)
    const taskNameById = await resolveUuidTaskNames(rawTasks)

    const svcTag = serviceTypeTag(row.service_type)
    const typeLabel = (row.type ?? '').trim() || svcTag

    const tasks: CaregiverExecutionTaskDTO[] = rawTasks.map((t) => {
      const legacy = t.legacy_task_code ?? ''
      const token = extractVisitTaskToken(legacy)
      const asNeeded = visitTaskSlotKey(legacy) === 'as_needed'
      const fromCatalog = t.task_catalog_name?.trim()
      const fromMap = token ? taskNameById.get(token) : undefined
      const name = (fromCatalog && fromCatalog.length > 0 ? fromCatalog : fromMap) || token || 'Task'

      const categoryName = t.task_category_name?.trim() || null
      const tags = [categoryName, typeLabel !== categoryName ? typeLabel : null].filter(Boolean) as string[]

      return {
        id: t.id,
        name: formatVisitTaskName(name, legacy),
        tags,
        asNeeded,
        completed: !!t.completed_at,
        instructions: t.notes?.trim() || null,
      }
    })

    const [entry] = await sql<{
      id: string
      clock_in_time: string | null
      clock_out_time: string | null
      caregiver_notes: string | null
    }[]>`
      SELECT id, clock_in_time, clock_out_time, caregiver_notes
      FROM visit_time_entries
      WHERE scheduled_visit_id = ${visitId}
      LIMIT 1
    `

    const clockInAt = entry?.clock_in_time ?? null
    const clockOutAt = entry?.clock_out_time ?? null
    const statusLabel = deriveStatusLabel(row, clockInAt, clockOutAt)

    const canExecute = canCaregiverStartVisit(visitStatusFromScheduleRow(row))

    return {
      data: {
        visitId: row.id,
        clientName,
        serviceName: typeLabel,
        dateLabel: formatDateLabel(row.date),
        dateLabelLong: formatDateLabelLong(row.date),
        timeLabel: formatTimeLabel(row.start_time, row.end_time),
        durationLabel: formatDurationLabel(row.start_time, row.end_time),
        locationLine,
        locationShort,
        visitStatus: row.status ?? 'scheduled',
        statusLabel,
        tasks,
        timeEntryId: entry?.id ?? null,
        clockInAt,
        clockOutAt,
        caregiverNotes: entry?.caregiver_notes?.trim() ? entry.caregiver_notes : null,
        canExecute,
      },
    }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'Could not load visit detail.' }
  }
}
