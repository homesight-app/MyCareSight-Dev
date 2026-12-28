import 'server-only'

import sql from '@/db'
import { withCareOperationsManager } from '@/lib/repositories/visit-financial-reads'
import {
  TIME_BILLING_PAGE_SIZE, timeBillingMonthBounds, timeBillingMonthSchema, timeBillingQuerySchema, type TimeBillingStatus,
} from '@/lib/schemas/time-billing'
import type { VisitLocationExceptions } from '@/lib/visit-location-exceptions'
import { z } from 'zod'

export type TimeBillingRow = VisitLocationExceptions & {
  id: string
  scheduledVisitId: string
  date: string
  clientId: string
  caregiverId: string
  clientName: string
  caregiverName: string
  timeLabel: string
  actualHours: number
  billableHours: number
  serviceType: 'non_skilled' | 'skilled'
  mileageMiles: number
  note: string | null
  status: TimeBillingStatus
}

export type TimeBillingPageData = {
  rows: TimeBillingRow[]
  page: number
  counts: Record<TimeBillingStatus, number>
  approvedHours: number
  totalMileage: number
}

type FilterOption = { id: string; name: string }
export type TimeBillingFilterOptions = { clients: FilterOption[]; caregivers: FilterOption[] }

const clientName = sql`coalesce(nullif(btrim(concat_ws(' ', nullif(patient.first_name, ''), nullif(patient.last_name, ''))), ''), 'Client')`
const caregiverName = sql`CASE WHEN visit.caregiver_member_id IS NULL THEN '—'
  ELSE coalesce(nullif(concat_ws(' ', nullif(caregiver.first_name, ''), nullif(caregiver.last_name, '')), ''), 'Caregiver') END`

function monthVisits(agencyId: string, month: ReturnType<typeof timeBillingMonthBounds>) {
  return sql`
    FROM public.scheduled_visits visit
    LEFT JOIN public.patients patient ON patient.id = visit.patient_id AND patient.agency_id = visit.agency_id
    LEFT JOIN public.caregiver_members caregiver ON caregiver.id = visit.caregiver_member_id AND caregiver.agency_id = visit.agency_id
    LEFT JOIN public.visit_time_entries entry ON entry.scheduled_visit_id = visit.id AND entry.agency_id = visit.agency_id
    LEFT JOIN public.visit_approvals approval ON approval.visit_time_entry_id = entry.id
      AND approval.scheduled_visit_id = visit.id AND approval.agency_id = visit.agency_id
    LEFT JOIN public.visit_financials financial ON financial.scheduled_visit_id = visit.id AND financial.agency_id = visit.agency_id
    WHERE visit.agency_id = ${agencyId}::uuid AND visit.status = 'completed'
      AND visit.visit_date BETWEEN ${month.start}::date AND ${month.end}::date
      AND (financial.id IS NOT NULL OR approval.id IS NOT NULL)`
}

type Query = z.output<typeof timeBillingQuerySchema>

async function selectTimeBillingPage(agencyId: string, query: Query) {
  const client = query.client === 'all' ? sql`` : sql`AND visit.patient_id = ${query.client}::uuid`
  const caregiver = query.caregiver === 'all' ? sql`` : query.caregiver === ''
    ? sql`AND visit.caregiver_member_id IS NULL` : sql`AND visit.caregiver_member_id = ${query.caregiver}::uuid`
  const from = query.dateFrom ? sql`AND visit.visit_date >= ${query.dateFrom}::date` : sql``
  const to = query.dateTo ? sql`AND visit.visit_date <= ${query.dateTo}::date` : sql``
  const search = query.search ? sql`AND strpos(lower(${clientName} || ' ' || (${caregiverName})), lower(${query.search})) > 0` : sql``
  // Keep the prior schedule fallback at whole-minute precision, including visits spanning dates.
  const scheduledHours = sql`CASE WHEN visit.scheduled_start_time IS NULL OR visit.scheduled_end_time IS NULL THEN 0
    ELSE round(greatest(0,
      greatest(0, coalesce(visit.scheduled_end_date, visit.visit_date) - visit.visit_date) * 24
      + extract(epoch FROM (
        date_trunc('minute', visit.visit_date + visit.scheduled_end_time)
        - date_trunc('minute', visit.visit_date + visit.scheduled_start_time)
      )) / 3600
    ), 2) END`
  const [result] = await sql<TimeBillingPageData[]>`
    WITH matching AS MATERIALIZED (
      SELECT visit.id, visit.visit_date, visit.scheduled_start_time, visit.scheduled_end_time,
        visit.patient_id, visit.caregiver_member_id, ${clientName} AS client_name, ${caregiverName} AS caregiver_name,
        coalesce(financial.service_type, visit.service_type) AS service_type,
        coalesce(nullif(visit.mileage_miles, 'NaN'::numeric), 0) AS miles, approval.id AS approval_id,
        financial.id AS financial_id, entry.id AS entry_id,
        CASE WHEN financial.status = 'voided' THEN 'voided'
          WHEN financial.status = 'pending' THEN 'pending'
          WHEN financial.status = 'approved' OR approval.approval_status = 'approved' THEN 'approved' ELSE 'pending' END AS status,
        coalesce(nullif(financial.approved_actual_hours, 'NaN'::numeric), nullif(approval.approved_actual_hours, 'NaN'::numeric),
          nullif(entry.actual_hours, 'NaN'::numeric), ${scheduledHours}) AS actual_hours,
        coalesce(nullif(financial.approved_billable_hours, 'NaN'::numeric), nullif(approval.approved_billable_hours, 'NaN'::numeric),
          nullif(entry.billable_hours, 'NaN'::numeric), ${scheduledHours}) AS billable_hours
      ${monthVisits(agencyId, timeBillingMonthBounds(query))}
      ${client} ${caregiver} ${from} ${to} ${search}
    ), totals AS (
      SELECT count(*) FILTER (WHERE status = 'pending')::integer AS pending,
        count(*) FILTER (WHERE status = 'approved')::integer AS approved,
        count(*) FILTER (WHERE status = 'voided')::integer AS voided,
        coalesce(sum(billable_hours) FILTER (WHERE status = 'approved'), 0)::float8 AS hours,
        coalesce(sum(miles) FILTER (WHERE status = 'approved'), 0)::float8 AS mileage,
        count(*) FILTER (WHERE status = ${query.status})::integer AS selected_total
      FROM matching
    ), paging AS (
      SELECT *, least(${query.page}::integer, greatest(0, (selected_total - 1) / ${TIME_BILLING_PAGE_SIZE}::integer)) AS page
      FROM totals
    ), selected AS (
      SELECT * FROM matching WHERE status = ${query.status}
      ORDER BY visit_date DESC, scheduled_start_time, id
      LIMIT ${TIME_BILLING_PAGE_SIZE} OFFSET (SELECT page * ${TIME_BILLING_PAGE_SIZE}::integer FROM paging)
    )
    SELECT page, jsonb_build_object('pending', pending, 'approved', approved, 'voided', voided) AS counts,
      hours AS "approvedHours", mileage AS "totalMileage",
      (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', visit.id, 'scheduledVisitId', visit.id, 'date', visit.visit_date, 'clientId', coalesce(visit.patient_id::text, ''),
        'caregiverId', coalesce(visit.caregiver_member_id::text, ''), 'clientName', visit.client_name, 'caregiverName', visit.caregiver_name,
        'timeLabel', concat(coalesce(left(visit.scheduled_start_time::text, 5), '--:--'), ' - ',
                            coalesce(left(visit.scheduled_end_time::text, 5), '--:--')),
        'actualHours', visit.actual_hours, 'billableHours', visit.billable_hours,
        'serviceType', CASE WHEN visit.service_type = 'skilled' THEN 'skilled' ELSE 'non_skilled' END,
        'mileageMiles', visit.miles, 'note', coalesce(approval.approval_comment, financial.coordinator_note),
        'clockInLocationException', entry.clock_in_location_exception, 'clockOutLocationException', entry.clock_out_location_exception,
        'status', visit.status
      ) ORDER BY visit.visit_date DESC, visit.scheduled_start_time, visit.id), '[]'::jsonb)
      FROM selected visit
      LEFT JOIN public.visit_approvals approval ON approval.id = visit.approval_id
      LEFT JOIN public.visit_financials financial ON financial.id = visit.financial_id
      LEFT JOIN public.visit_time_entries entry ON entry.id = visit.entry_id
      ) AS rows
    FROM paging`
  if (!result) throw new Error('Time and billing page unavailable')
  return result
}

export async function fetchTimeBillingRows(input: unknown) {
  const parsed = timeBillingQuerySchema.safeParse(input)
  if (!parsed.success) return { data: null, error: 'Check the month and filters and try again.' }
  try {
    return await withCareOperationsManager(async actor => {
      const data = await selectTimeBillingPage(actor.agencyId, parsed.data)
      await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
        VALUES(${actor.agencyId}::uuid,'visit_financials',NULL,'READ',${actor.id}::uuid,
          ${JSON.stringify({
            operation: 'read_time_billing_dashboard',
            resource_ids: data.rows.map(row => row.scheduledVisitId), result_count: data.rows.length,
          })}::jsonb)`
      return { data, agencyId: actor.agencyId, error: null }
    })
  } catch {
    return { data: null, error: 'Unable to load time and billing.' }
  }
}

export async function fetchTimeBillingFilterOptions(input: unknown) {
  const parsed = timeBillingMonthSchema.safeParse(input)
  if (!parsed.success) return { data: null, error: 'Check the month and try again.' }
  try {
    return await withCareOperationsManager(async actor => {
      const [data] = await sql<TimeBillingFilterOptions[]>`
        WITH month_people AS MATERIALIZED (
          SELECT visit.patient_id::text AS client_id, ${clientName} AS client_name,
            coalesce(visit.caregiver_member_id::text, '') AS caregiver_id,
            CASE WHEN visit.caregiver_member_id IS NULL THEN 'Unassigned' ELSE ${caregiverName} END AS caregiver_name
          ${monthVisits(actor.agencyId, timeBillingMonthBounds(parsed.data))}
        )
        SELECT (SELECT coalesce(jsonb_agg(to_jsonb(option) ORDER BY lower(name), id), '[]'::jsonb)
          FROM (SELECT DISTINCT client_id AS id, client_name AS name FROM month_people WHERE client_id IS NOT NULL) option) AS clients,
          (SELECT coalesce(jsonb_agg(to_jsonb(option) ORDER BY lower(name), id), '[]'::jsonb)
          FROM (SELECT DISTINCT caregiver_id AS id, caregiver_name AS name FROM month_people) option) AS caregivers`
      await sql`INSERT INTO public.audit_log(agency_id,table_name,action,performed_by_user_id,details)
        VALUES(${actor.agencyId}::uuid,'visit_financials','READ',${actor.id}::uuid,
          ${JSON.stringify({ operation: 'read_time_billing_filter_options' })}::jsonb)`
      return { data: data ?? { clients: [], caregivers: [] }, error: null }
    })
  } catch {
    return { data: null, error: 'Unable to load filters.' }
  }
}
