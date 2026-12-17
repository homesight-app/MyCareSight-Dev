import 'server-only'

import { createHash } from 'node:crypto'
import sql from '@/db'
import { contractWeeklyUsage } from '@/lib/contract-weekly-usage'
import { addCalendarDays } from '@/lib/pct-week-horizon'
import { weeklyScheduleOverrideSchema, type WeeklyScheduleLimitReview, type WeeklyScheduleOverage } from '@/lib/schemas/weekly-scheduling-limits'

type Actor = { id: string; agencyId: string }
type Visit = Parameters<typeof contractWeeklyUsage>[0][number] & { id: string }
type Cap = {
  id: string
  contract_name: string | null
  contract_type: string
  effective_date: string
  end_date: string | null
  hours: number
  status: string
}

export class WeeklyScheduleReviewRequired extends Error {
  constructor(readonly limitReview: WeeklyScheduleLimitReview) {
    super('Review the weekly hours and enter an override reason to save.')
  }
}

// Acquire the client lock before the visit or caregiver locks. Contract changes
// and other manager scheduling writes already serialize on this same row.
export async function lockScheduleClientByVisit(agencyId: string, visitId: string) {
  await sql`SELECT patient.id FROM public.patients patient
    JOIN public.scheduled_visits visit ON visit.patient_id = patient.id AND visit.agency_id = patient.agency_id
    WHERE visit.agency_id = ${agencyId}::uuid AND visit.id = ${visitId}::uuid FOR UPDATE OF patient`
}

function visitColumns() {
  // Match the existing client Schedule display and contract eligibility logic.
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return sql`id, contract_id, status, scheduled_end_date::text AS end_date,
    ((visit_date + coalesce(scheduled_start_time, '00:00'::time)) AT TIME ZONE 'UTC' AT TIME ZONE ${timezone})::date::text AS date,
    to_char((visit_date + scheduled_start_time) AT TIME ZONE 'UTC' AT TIME ZONE ${timezone}, 'HH24:MI') AS start_time,
    to_char((visit_date + scheduled_end_time) AT TIME ZONE 'UTC' AT TIME ZONE ${timezone}, 'HH24:MI') AS end_time`
}

export async function readWeeklyScheduleChanges(agencyId: string, patientId: string, visitIds: string[]) {
  if (visitIds.length === 0) return []
  return sql<Visit[]>`SELECT ${visitColumns()} FROM public.scheduled_visits
    WHERE agency_id = ${agencyId}::uuid AND patient_id = ${patientId}::uuid AND id = ANY(${visitIds}::uuid[])`
}

function weekStart(date: string) {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay()
  return addCalendarDays(date, -((weekday + 6) % 7))
}

function byWeek(visits: Visit[]) {
  const grouped = new Map<string, Visit[]>()
  for (const visit of visits) {
    const week = weekStart(visit.date)
    const list = grouped.get(week)
    if (list) list.push(visit)
    else grouped.set(week, [visit])
  }
  return grouped
}

export async function enforceWeeklyScheduleLimits(
  actor: Actor, patientId: string, before: Visit[], changedVisitIds: string[], override: unknown,
) {
  if (changedVisitIds.length === 0) return
  const caps = await sql<Cap[]>`SELECT id,contract_name,contract_type,status,weekly_hours_limit AS hours,
    effective_date::text,end_date::text FROM public.patient_service_contracts
    WHERE agency_id = ${actor.agencyId}::uuid AND patient_id = ${patientId}::uuid AND weekly_hours_limit IS NOT NULL
      AND (contract_type = 'weekly_hours' OR status <> 'inactive')
    ORDER BY effective_date DESC,id DESC`
  if (caps.length === 0) return

  const changed = await readWeeklyScheduleChanges(actor.agencyId, patientId, changedVisitIds)
  const weekStarts = [...new Set(changed.map(visit => weekStart(visit.date)))].sort()
  if (weekStarts.length === 0) return
  const after = await sql<Visit[]>`SELECT DISTINCT ${visitColumns()} FROM public.scheduled_visits
    JOIN unnest(${weekStarts}::date[]) AS week(start_date)
      ON visit_date BETWEEN week.start_date - 1 AND week.start_date + 7
    WHERE agency_id = ${actor.agencyId}::uuid AND patient_id = ${patientId}::uuid
  `
  const changedIds = new Set(changedVisitIds)
  const previousWeeks = byWeek([...after.filter(visit => !changedIds.has(visit.id)), ...before])
  const updatedWeeks = byWeek(after)
  const overages: WeeklyScheduleOverage[] = []

  for (const start of weekStarts) {
    const end = addCalendarDays(start, 6)
    const previous = contractWeeklyUsage(previousWeeks.get(start) ?? [])
    const updated = contractWeeklyUsage(updatedWeeks.get(start) ?? [])
    const overall = caps.find(cap => cap.contract_type === 'weekly_hours' && cap.effective_date <= start && (!cap.end_date || cap.end_date >= start))
    const contracts = caps.filter(cap => cap.contract_type !== 'weekly_hours' && cap.effective_date <= end && (!cap.end_date || cap.end_date >= start))
    for (const cap of overall ? [overall, ...contracts] : contracts) {
      const contractId = cap.contract_type === 'weekly_hours' ? null : cap.id
      const previousHours = contractId ? previous.byContract[contractId] ?? 0 : previous.total
      const scheduled = contractId ? updated.byContract[contractId] ?? 0 : updated.total
      const limit = Number(cap.hours)
      if (scheduled - limit > 1e-8 && scheduled - previousHours > 1e-8) {
        overages.push({ weekStart: start, contractId, label: contractId ? cap.contract_name?.trim() || cap.contract_type : 'Overall client cap', limit, scheduled })
      }
    }
  }
  if (overages.length === 0) return

  // The retry must cover the currently measured overages. Recreate IDs for a rolled
  // back insert without invalidating the review of the same proposed hours.
  const proposed = changed.map(visit => JSON.stringify([
    visit.date, visit.start_time, visit.end_date, visit.end_time, visit.contract_id, visit.status,
  ])).sort()
  const reviewKey = createHash('sha256').update(JSON.stringify([actor.agencyId, patientId, proposed, overages])).digest('hex')
  const confirmed = weeklyScheduleOverrideSchema.safeParse(override)
  if (!confirmed.success || confirmed.data.reviewKey !== reviewKey) {
    throw new WeeklyScheduleReviewRequired({ reviewKey, overages })
  }

  const summary = overages.slice(0, 20).map(item =>
    `${item.weekStart} · ${item.label} · ${item.scheduled.toFixed(2)} scheduled hours, limit ${item.limit}`)
  const remaining = overages.length - summary.length
  const note = ['Weekly scheduling limit override', confirmed.data.reason, ...summary,
    ...(remaining > 0 ? [`${remaining} additional limits exceeded.`] : [])].join('\n')
  const [saved] = await sql<{ id: string }[]>`INSERT INTO public.internal_notes
    (agency_id,subject_type,subject_id,content,created_by)
    VALUES (${actor.agencyId}::uuid,'patient',${patientId}::uuid,${note},${actor.id}::uuid) RETURNING id`
  if (!saved) throw new Error('Weekly schedule override note was not created')
  await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
    VALUES (${actor.agencyId}::uuid,'internal_notes',${saved.id}::uuid,'INSERT',${actor.id}::uuid,
      ${JSON.stringify({ operation: 'weekly_schedule_limit_override', client_id: patientId, limit_count: overages.length })}::jsonb)`
}
