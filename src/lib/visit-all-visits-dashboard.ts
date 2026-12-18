import sql from '@/db'
import * as q from '@/lib/supabase/query'
import type { ScheduleRow } from '@/lib/supabase/query/schedules'
import { patientFullName } from '@/lib/patient-name'
import { selectCareVisitCalendarPage, selectCareVisitListPage } from '@/lib/repositories/care-visit-list'
import { withCareOperationsManager } from '@/lib/repositories/visit-financial-reads'
import { visitListQuerySchema } from '@/lib/schemas/visit-list'
import { visitStatusFromScheduleRow, visitStatusLabel, type VisitStatus } from '@/lib/visit-status'
import { decodeVisitTaskCodes, extractVisitTaskToken, isUuidToken } from '@/lib/visit-task-codes'
import { visitLocationLabel } from '@/lib/visit-location-label'

export type { VisitStatus } from '@/lib/visit-status'

export type ReassignCandidateDTO = {
  id: string
  caregiverName: string
  caregiverTitle: string
  distanceMiles: number
  skillMatchPercent: number
  proximityPercent: number
  overallPercent: number
  matchedSkills: string[]
  isCurrent: boolean
}

export type AllVisitCardDTO = {
  id: string
  date: string
  dateLabel: string
  timeLabel: string
  visitTitle: string
  status: VisitStatus
  statusLabel: string
  correctionCount: number
  typeLabel: string
  clientId: string
  clientName: string
  locationLabel: string
  caregiverId: string | null
  caregiverName: string | null
  adlTasks: string[]
  notes: string | null
  statusReason: string | null
  clientRequiredSkills: string[]
  clientPreferredSkills: string[]
  reassignCandidates: ReassignCandidateDTO[]
  shiftOffer: {
    id: string
    notifiedCount: number
    interestedCount: number
    declinedCount: number
  } | null
}

export type VisitListPageDTO = {
  allVisits: AllVisitCardDTO[]
  page: number
  totalCount: number
  visitCount?: number
}

type PatientRow = {
  id: string
  first_name?: string | null
  last_name?: string | null
}

type NameRow = { id: string; first_name: string | null; last_name: string | null }

function formatScheduleDate(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00`)
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
}

function formatTimePart(t: string | null | undefined): string {
  if (!t) return ''
  return String(t).slice(0, 5)
}

function formatTimeRange(start: string | null | undefined, end: string | null | undefined): string {
  const a = formatTimePart(start)
  const b = formatTimePart(end)
  if (a && b) return `${a} - ${b}`
  return a || b || '-'
}

function visitTitleFromSchedule(s: ScheduleRow): string {
  const t = (s.type ?? '').trim()
  if (t) return t
  const d = (s.description ?? '').trim()
  if (d) return d.length > 80 ? `${d.slice(0, 77)}...` : d
  return 'Care visit'
}

function typeLabel(s: ScheduleRow): string {
  const t = (s.type ?? '').trim()
  return t || 'Routine'
}

async function fetchVisitFilterOptions(agencyId: string) {
  const [patients, caregivers] = await Promise.all([
    sql<NameRow[]>`
      SELECT id, first_name, last_name
      FROM patients
      WHERE agency_id = ${agencyId}::uuid
      ORDER BY last_name, first_name, id
    `,
    sql<NameRow[]>`
      SELECT id, first_name, last_name
      FROM caregiver_members
      WHERE agency_id = ${agencyId}::uuid
      ORDER BY first_name, last_name, id
    `,
  ])
  return {
    allClients: patients.map(p => ({
      id: p.id,
      name: patientFullName({ first_name: p.first_name ?? '', last_name: p.last_name ?? '' }),
    })),
    allCaregivers: caregivers.map(c => ({ id: c.id, name: [c.first_name, c.last_name].filter(Boolean).join(' ') || 'Caregiver' })),
  }
}

export async function fetchVisitListPage(input: unknown, includeFilterOptions = false, view: 'calendar' | 'list' = 'list') {
  const query = visitListQuerySchema.safeParse(input)
  if (!query.success) return { data: null, error: 'Check the visit filters and try again.' }
  try {
    const data = await withCareOperationsManager(async actor => {
      const selectPage = view === 'calendar' ? selectCareVisitCalendarPage : selectCareVisitListPage
      const [page, filterOptions] = await Promise.all([
        selectPage(actor.agencyId, query.data),
        includeFilterOptions ? fetchVisitFilterOptions(actor.agencyId) : null,
      ])
      const result = await q.getScheduledVisitsByIdsAsScheduleRows(page.ids)
      if (result.error) throw result.error
      const byId = new Map((result.data ?? []).map(visit => [visit.id, visit]))
      const schedules = page.ids.flatMap(id => byId.get(id) ?? [])
      const caregiverIds = [...new Set(schedules.flatMap(visit => visit.caregiver_id ?? []))]
      const caregivers = filterOptions?.allCaregivers ?? (caregiverIds.length ? (await sql<NameRow[]>`
        SELECT id, first_name, last_name FROM public.caregiver_members
        WHERE agency_id = ${actor.agencyId}::uuid AND id = ANY(${caregiverIds}::uuid[])
      `).map(c => ({ id: c.id, name: [c.first_name, c.last_name].filter(Boolean).join(' ') })) : [])
      const allVisits = await buildVisitCards(actor.agencyId, schedules, caregivers)
      await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
        VALUES(${actor.agencyId}::uuid,'scheduled_visits',NULL,'READ',${actor.id}::uuid,
          ${JSON.stringify({ operation: view === 'calendar' ? 'read_agency_calendar_page' : 'read_agency_visit_page', result_count: allVisits.length })}::jsonb)`
      const visitCount = 'visitCount' in page && typeof page.visitCount === 'number' ? page.visitCount : page.totalCount
      return { allVisits, page: page.page, totalCount: page.totalCount, visitCount, filterOptions }
    })
    return { data, error: null }
  } catch {
    return { data: null, error: 'Unable to load visits.' }
  }
}

async function buildVisitCards(
  agencyId: string,
  schedules: ScheduleRow[],
  caregivers: Array<{ id: string; name: string }>
): Promise<AllVisitCardDTO[]> {
  if (schedules.length === 0) return []

  const patientIds = Array.from(new Set(schedules.map((s) => s.patient_id)))
  const visitIds = schedules.map(schedule => schedule.id)
  const [patientsData, reqResult, offerRows, correctionRows] = await Promise.all([
    sql<PatientRow[]>`
      SELECT id, first_name, last_name
      FROM patients WHERE agency_id = ${agencyId}::uuid AND id = ANY(${patientIds}::uuid[])
    `,
    q.getCaregiverRequirementsByPatientIds(patientIds),
    sql<{
      id: string
      scheduled_visit_id: string
      notified_count: number
      interested_count: number
      declined_count: number
    }[]>`
      SELECT offer.id, offer.scheduled_visit_id,
        count(recipient.id)::integer AS notified_count,
        count(recipient.id) FILTER (WHERE recipient.status = 'interested')::integer AS interested_count,
        count(recipient.id) FILTER (WHERE recipient.status = 'not_interested')::integer AS declined_count
      FROM public.visit_shift_offers offer
      LEFT JOIN public.visit_shift_offer_recipients recipient ON recipient.offer_id = offer.id
      WHERE offer.agency_id = ${agencyId}::uuid
        AND offer.scheduled_visit_id = ANY(${visitIds}::uuid[])
        AND offer.status = 'open'
        AND offer.expires_at > now()
      GROUP BY offer.id, offer.scheduled_visit_id
    `,
    sql<{ scheduled_visit_id: string; correction_count: number }[]>`
      SELECT scheduled_visit_id, count(*)::integer AS correction_count
      FROM public.visit_corrections
      WHERE agency_id = ${agencyId}::uuid
        AND scheduled_visit_id = ANY(${visitIds}::uuid[])
      GROUP BY scheduled_visit_id
    `,
  ])

  const patientById = new Map(patientsData.map((p) => [p.id, p]))
  const staffById = new Map(caregivers.map(caregiver => [caregiver.id, caregiver.name]))

  const requirementsByPatient = new Map<string, { required: string[]; preferred: string[] }>()
  for (const row of reqResult.data ?? []) {
    const pr = row as { patient_id?: string; skill_codes?: string[]; preferred_skill_codes?: string[] }
    if (pr.patient_id) requirementsByPatient.set(pr.patient_id, {
      required: Array.isArray(pr.skill_codes) ? pr.skill_codes : [],
      preferred: Array.isArray(pr.preferred_skill_codes) ? pr.preferred_skill_codes : [],
    })
  }
  const offerByVisit = new Map(offerRows.map(row => [row.scheduled_visit_id, {
    id: row.id,
    notifiedCount: Number(row.notified_count),
    interestedCount: Number(row.interested_count),
    declinedCount: Number(row.declined_count),
  }]))
  const correctionCountByVisit = new Map(correctionRows.map(row => [row.scheduled_visit_id, Number(row.correction_count)]))

  const taskIdTokens = Array.from(
    new Set(
      schedules
        .flatMap((s) => s.adl_codes ?? [])
        .map((raw) => extractVisitTaskToken(raw))
        .filter(isUuidToken)
    )
  )
  const taskNameById = new Map<string, string>()
  if (taskIdTokens.length > 0) {
    try {
      const taskRows = await sql<{ id: string; name: string | null; code: string | null }[]>`
        SELECT id, name, code FROM task_catalog WHERE id = ANY(${taskIdTokens}::uuid[])
      `
      for (const row of taskRows) {
        const id = (row.id ?? '').trim()
        if (!id) continue
        const label = (row.name ?? '').trim() || (row.code ?? '').trim()
        if (label) taskNameById.set(id, label)
      }
    } catch {
      // Non-fatal: task names fall back to raw tokens
    }
  }

  return schedules.filter((s) => visitStatusFromScheduleRow(s) !== 'voided').map((s) => {
    const patient = patientById.get(s.patient_id)
    const currentCaregiver = s.caregiver_id ? staffById.get(s.caregiver_id) : undefined
    const skillRequirements = requirementsByPatient.get(s.patient_id) ?? { required: [], preferred: [] }
    const status = visitStatusFromScheduleRow(s)
    return {
      id: s.id,
      date: s.date,
      dateLabel: formatScheduleDate(s.date),
      timeLabel: formatTimeRange(s.start_time, s.end_time),
      visitTitle: visitTitleFromSchedule(s),
      status,
      statusLabel: visitStatusLabel(status),
      correctionCount: correctionCountByVisit.get(s.id) ?? 0,
      typeLabel: typeLabel(s),
      clientId: s.patient_id,
      clientName: patient ? patientFullName(patient as { first_name: string; last_name: string }) : 'Client',
      locationLabel: visitLocationLabel(s),
      caregiverId: s.caregiver_id,
      caregiverName: currentCaregiver ?? null,
      adlTasks: decodeVisitTaskCodes(s.adl_codes, taskNameById),
      notes: s.notes,
      statusReason: s.status_reason ?? null,
      clientRequiredSkills: skillRequirements.required,
      clientPreferredSkills: skillRequirements.preferred,
      reassignCandidates: [],
      shiftOffer: offerByVisit.get(s.id) ?? null,
    }
  })

}
