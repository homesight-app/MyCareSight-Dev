import 'server-only'

import sql from '@/db'
import { CAREGIVER_REQUEST_PAGE_SIZE, type CaregiverRequestKind } from '@/lib/schemas/visit-list'

type PendingRequest = {
  id: string
  schedule_id: string
  caregiver_member_id: string
  created_at: string
  caregiver_note: string | null
  visit_total: number
}

function requestTable(kind: CaregiverRequestKind) {
  return kind === 'assignment' ? sql`public.schedule_assignment_requests` : sql`public.schedule_unassignment_requests`
}

function pendingRequests(agencyId: string, kind: CaregiverRequestKind) {
  const assignee = kind === 'assignment' ? sql`visit.caregiver_member_id IS NULL`
    : sql`visit.caregiver_member_id = request.caregiver_member_id`
  return sql`
    FROM ${requestTable(kind)} request
    JOIN public.scheduled_visits visit ON visit.id = request.schedule_id
    JOIN public.patients patient ON patient.id = visit.patient_id AND patient.agency_id = visit.agency_id
    JOIN public.caregiver_members caregiver ON caregiver.id = request.caregiver_member_id AND caregiver.agency_id = visit.agency_id
    WHERE visit.agency_id = ${agencyId}::uuid AND request.status = 'pending' AND ${assignee}`
}

export async function readPendingCaregiverRequestCounts(agencyId: string) {
  const [result] = await sql<{ assignment: number; unassignment: number }[]>`
    SELECT (SELECT count(*)::integer ${pendingRequests(agencyId, 'assignment')}) AS assignment,
           (SELECT count(*)::integer ${pendingRequests(agencyId, 'unassignment')}) AS unassignment`
  return result ?? { assignment: 0, unassignment: 0 }
}

export async function readCaregiverRequestQueuePage(
  agencyId: string, kind: CaregiverRequestKind, requestedPage: number
) {
  const note = kind === 'assignment' ? sql`detail.caregiver_note` : sql`NULL::text AS caregiver_note`
  const otherKind = kind === 'assignment' ? 'unassignment' : 'assignment'
  const order = sql`visit_date, scheduled_start_time NULLS FIRST, schedule_id, created_at, id`
  const [result] = await sql<{ rows: PendingRequest[]; page: number; totalCount: number; otherCount: number }[]>`
    WITH matching AS NOT MATERIALIZED (
      SELECT request.id, request.schedule_id, request.created_at,
        visit.visit_date, visit.scheduled_start_time
      ${pendingRequests(agencyId, kind)}
    ), totals AS (
      SELECT count(*)::integer AS count FROM matching
    ), paging AS (
      SELECT count, least(${requestedPage}::integer, greatest(0, (count - 1) / ${CAREGIVER_REQUEST_PAGE_SIZE}::integer)) AS page
      FROM totals
    ), selected AS (
      SELECT * FROM matching ORDER BY ${order}
      LIMIT ${CAREGIVER_REQUEST_PAGE_SIZE} OFFSET (SELECT page * ${CAREGIVER_REQUEST_PAGE_SIZE}::integer FROM paging)
    ), visit_totals AS (
      SELECT schedule_id, count(*)::integer AS visit_total
      FROM matching WHERE schedule_id IN (SELECT schedule_id FROM selected) GROUP BY schedule_id
    ), details AS (
      SELECT selected.*, detail.caregiver_member_id, visit_totals.visit_total, ${note}
      FROM selected JOIN ${requestTable(kind)} detail ON detail.id = selected.id
      JOIN visit_totals ON visit_totals.schedule_id = selected.schedule_id
    )
    SELECT (SELECT coalesce(jsonb_agg(to_jsonb(details) - 'visit_date' - 'scheduled_start_time' ORDER BY ${order}), '[]'::jsonb)
      FROM details) AS rows, page, count AS "totalCount",
      (SELECT count(*)::integer ${pendingRequests(agencyId, otherKind)}) AS "otherCount"
    FROM paging`
  return result ?? { rows: [], page: 0, totalCount: 0, otherCount: 0 }
}

export async function readResolvedCaregiverRequestCounts(agencyId: string, kind: CaregiverRequestKind) {
  const [result] = await sql<{ approved: number; declined: number }[]>`
    SELECT count(*) FILTER (WHERE request.status = 'approved')::integer AS approved,
      count(*) FILTER (WHERE request.status = 'declined')::integer AS declined
    FROM ${requestTable(kind)} request
    JOIN public.scheduled_visits visit ON visit.id = request.schedule_id
    WHERE visit.agency_id = ${agencyId}::uuid AND request.status IN ('approved', 'declined')`
  return result ?? { approved: 0, declined: 0 }
}
