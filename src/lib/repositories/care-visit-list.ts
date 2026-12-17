import 'server-only'

import sql from '@/db'
import { addCalendarDays, todayPacificDate } from '@/lib/pct-week-horizon'
import { VISIT_CALENDAR_PAGE_SIZE, VISIT_LIST_PAGE_SIZE, type VisitListQuery } from '@/lib/schemas/visit-list'
import { getDefaultScheduledVisitBulkDateRange } from '@/lib/supabase/query/schedules'
import { VISIT_STATUS_VALUES } from '@/lib/visit-status'

function visitListRange(query: VisitListQuery) {
  const today = todayPacificDate()
  const range = getDefaultScheduledVisitBulkDateRange()
  switch (query.dates) {
    case 'week': return { startDate: query.week, endDate: addCalendarDays(query.week, 6) }
    case 'today': return { startDate: today, endDate: today }
    case 'next7': return { startDate: today, endDate: addCalendarDays(today, 7) }
    case 'past': return { ...range, endDate: addCalendarDays(today, -1) }
    case 'upcoming': return { ...range, startDate: today }
    default: return range
  }
}

function matchingVisits(agencyId: string, query: VisitListQuery, { startDate, endDate }: ReturnType<typeof visitListRange>) {
  const searchPredicate = query.search ? sql`
    AND (
      strpos(lower(concat_ws(' ',
        coalesce(nullif(btrim(sv.visit_type), ''), nullif(left(btrim(sv.description), 80), ''), 'Care visit'),
        coalesce(nullif(btrim(sv.visit_type), ''), 'Routine'),
        coalesce(nullif(btrim(concat_ws(' ', nullif(p.first_name, ''), nullif(p.last_name, ''))), ''), 'Client'),
        concat_ws(' ', nullif(c.first_name, ''), nullif(c.last_name, '')),
        CASE WHEN a.id IS NULL THEN 'No visit location'
          WHEN nullif(a.city, '') IS NOT NULL AND nullif(a.state, '') IS NOT NULL THEN concat(a.city, ', ', a.state)
          ELSE coalesce(nullif(a.label, ''), nullif(a.street_address, ''), 'Visit location') END,
        sv.notes)), lower(${query.search})) > 0
      OR EXISTS (
        SELECT 1 FROM public.scheduled_visit_tasks task
        CROSS JOIN LATERAL (
          SELECT btrim(CASE WHEN strpos(task.legacy_task_code, '::') > 0
            THEN split_part(task.legacy_task_code, '::', 2) ELSE task.legacy_task_code END) AS token
        ) decoded
        LEFT JOIN public.task_catalog tc ON tc.id = CASE
          WHEN decoded.token ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
          THEN decoded.token::uuid END
        WHERE task.agency_id = sv.agency_id AND task.scheduled_visit_id = sv.id
          AND strpos(lower(coalesce(nullif(btrim(tc.name), ''), nullif(btrim(tc.code), ''), decoded.token)), lower(${query.search})) > 0
      )
    )` : sql``
  const joinedNames = query.search ? sql`
    LEFT JOIN public.patients p ON p.id = sv.patient_id AND p.agency_id = sv.agency_id
    LEFT JOIN public.caregiver_members c ON c.id = sv.caregiver_member_id AND c.agency_id = sv.agency_id
    LEFT JOIN public.patient_addresses a ON a.id = sv.patient_address_id AND a.agency_id = sv.agency_id` : sql``
  const status = sql`CASE WHEN normalized.status = ANY(${[...VISIT_STATUS_VALUES]}::text[]) THEN normalized.status
    WHEN sv.caregiver_member_id IS NULL THEN 'unassigned' ELSE 'scheduled' END`
  const statusPredicate = query.status === 'all'
    ? sql`AND normalized.status <> 'voided'`
    : sql`AND (${status}) = ${query.status} AND normalized.status <> 'voided'`
  const clientPredicate = query.client === 'all' ? sql`` : sql`AND sv.patient_id = ${query.client}::uuid`
  const caregiverPredicate = query.caregiver === 'all' ? sql`` : query.caregiver === 'none'
    ? sql`AND sv.caregiver_member_id IS NULL` : sql`AND sv.caregiver_member_id = ${query.caregiver}::uuid`
  return sql`
    SELECT sv.id, sv.patient_id, sv.visit_date, sv.scheduled_start_time
    FROM public.scheduled_visits sv
    ${joinedNames}
    CROSS JOIN LATERAL (SELECT replace(lower(btrim(coalesce(sv.status, ''))), ' ', '_') AS status) normalized
    WHERE sv.agency_id = ${agencyId}::uuid AND sv.visit_date BETWEEN ${startDate}::date AND ${endDate}::date
    ${statusPredicate} ${clientPredicate} ${caregiverPredicate} ${searchPredicate}`
}

/** Find and page lightweight visit keys before reading task lists and notes for display. */
export async function selectCareVisitListPage(agencyId: string, query: VisitListQuery) {
  const order = query.sort === 'oldest'
    ? sql`visit_date ASC, scheduled_start_time ASC NULLS FIRST, id ASC`
    : sql`visit_date DESC, scheduled_start_time DESC NULLS LAST, id DESC`
  const [result] = await sql<{ ids: string[]; totalCount: number; page: number }[]>`
    WITH matching AS NOT MATERIALIZED (${matchingVisits(agencyId, query, visitListRange(query))}), total AS (
      SELECT count(*)::integer AS count FROM matching
    ), paging AS (
      SELECT count, least(${query.page}::integer, greatest(0, (count - 1) / ${VISIT_LIST_PAGE_SIZE}::integer)) AS page FROM total
    )
    SELECT ARRAY(SELECT id FROM matching ORDER BY ${order}
      LIMIT ${VISIT_LIST_PAGE_SIZE} OFFSET (SELECT page * ${VISIT_LIST_PAGE_SIZE}::integer FROM paging)) AS ids,
      count AS "totalCount", page FROM paging`
  return result ?? { ids: [], totalCount: 0, page: 0 }
}

/** Page whole client rows so a client's week stays together. */
export async function selectCareVisitCalendarPage(agencyId: string, query: VisitListQuery) {
  const week = { startDate: query.week, endDate: addCalendarDays(query.week, 6) }
  const today = todayPacificDate()
  const filtered = query.dates === 'past' ? { ...week, endDate: addCalendarDays(today, -1) }
    : query.dates === 'upcoming' ? { ...week, startDate: today }
    : query.dates === 'all' ? week
    : visitListRange(query)
  const range = {
    startDate: filtered.startDate > week.startDate ? filtered.startDate : week.startDate,
    endDate: filtered.endDate < week.endDate ? filtered.endDate : week.endDate,
  }
  const [result] = await sql<{ ids: string[]; totalCount: number; visitCount: number; page: number }[]>`
    WITH matching AS MATERIALIZED (${matchingVisits(agencyId, query, range)}),
    clients AS (
      SELECT patient_id, count(*)::integer AS visits FROM matching GROUP BY patient_id
    ), totals AS (
      SELECT count(*)::integer AS count, coalesce(sum(visits), 0)::integer AS visits FROM clients
    ), paging AS (
      SELECT count, visits, least(${query.page}::integer, greatest(0, (count - 1) / ${VISIT_CALENDAR_PAGE_SIZE}::integer)) AS page
      FROM totals
    ), client_page AS (
      SELECT clients.patient_id FROM clients
      LEFT JOIN public.patients p ON p.id = clients.patient_id AND p.agency_id = ${agencyId}::uuid
      ORDER BY lower(coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), 'Client')), clients.patient_id
      LIMIT ${VISIT_CALENDAR_PAGE_SIZE} OFFSET (SELECT page * ${VISIT_CALENDAR_PAGE_SIZE}::integer FROM paging)
    )
    SELECT ARRAY(SELECT visit.id FROM matching visit JOIN client_page client USING (patient_id)
      ORDER BY visit.visit_date, visit.scheduled_start_time, visit.id) AS ids,
      count AS "totalCount", visits AS "visitCount", page FROM paging`
  return result ?? { ids: [], totalCount: 0, visitCount: 0, page: 0 }
}
