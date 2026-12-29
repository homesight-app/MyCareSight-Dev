import 'server-only'

import sql from '@/db'
import { PAYROLL_REPORT_PAGE_SIZE, FINANCIAL_EXPORT_MAX_VISITS, type PayrollBillingDetailRow, type PayrollReportPage, type ReportTotals } from '@/lib/payroll-report-types'
import type { PayrollReportQuery } from '@/lib/schemas/financial-maintenance'
export type { PayrollBillingDetailRow } from '@/lib/payroll-report-types'

type Range = { agencyId: string; dateFrom: string; dateTo: string }

/** The financial record supplies approved quantities, base amounts, and rate units.
 * Work-week calculations include all approved visits before applying report filters.
 * Select context by both scheduled dates and indexed worked-time weeks because
 * manager corrections can move actual work well outside its scheduled window.
 */
function reportCtes({ agencyId, dateFrom, dateTo }: Range, includePayrollCorrections = false) {
  const contextExports = includePayrollCorrections ? sql`OR (EXISTS (
        SELECT 1 FROM work_windows w WHERE w.caregiver_member_id=v.caregiver_member_id
          AND (v.starts AT TIME ZONE v.zone)::date < w.end_day
          AND (v.ends AT TIME ZONE v.zone)::date >= w.start_day
      ) AND (SELECT item.payload IS NOT NULL FROM public.financial_export_items item
        WHERE item.agency_id=v.agency_id AND item.kind='payroll' AND item.visit_id=v.id
        ORDER BY item.revision DESC LIMIT 1))` : sql``
  return sql`
    WITH config AS MATERIALIZED (
      SELECT coalesce(c.work_week_start,0)::integer AS week_start,
        greatest(0,coalesce(c.overtime_threshold_weekly,40))::numeric AS weekly_limit,
        c.overtime_threshold_daily::numeric AS daily_limit,
        greatest(1,coalesce(c.overtime_rate_multiplier,1.5))::numeric AS ot_multiplier,
        CASE WHEN coalesce(c.allow_weekends,true) THEN c.weekend_rate_multiplier END::numeric AS weekend_multiplier,
        coalesce(c.holidays,'[]'::jsonb) AS holidays,
        c.mileage_reimbursement_enabled, c.mileage_reimbursement_start_date,
        coalesce(c.mileage_rate_per_mile,0)::numeric AS mileage_rate
      FROM (SELECT 1) seed LEFT JOIN public.agency_configurations c ON c.agency_id=${agencyId}::uuid
    ), requested_times AS MATERIALIZED (
      SELECT v.caregiver_member_id,
        coalesce(f.calculation_basis->>'service_timezone',v.visit_timezone,'UTC') AS zone,
        coalesce(f.calculation_basis->>'service_date',((v.visit_date+coalesce(v.scheduled_start_time,'00:00'::time)) AT TIME ZONE 'UTC' AT TIME ZONE coalesce(v.visit_timezone,'UTC'))::date::text)::date AS service_date,
        CASE WHEN coalesce(e.adjusted_end_time,e.clock_out_time)>coalesce(e.adjusted_start_time,e.clock_in_time)
          THEN coalesce(e.adjusted_start_time,e.clock_in_time) ELSE (v.visit_date+coalesce(v.scheduled_start_time,'00:00'::time)) AT TIME ZONE 'UTC' END AS starts,
        CASE WHEN coalesce(e.adjusted_end_time,e.clock_out_time)>coalesce(e.adjusted_start_time,e.clock_in_time)
          THEN coalesce(e.adjusted_end_time,e.clock_out_time) ELSE (coalesce(v.scheduled_end_date,v.visit_date)+coalesce(v.scheduled_end_time,'00:00'::time)) AT TIME ZONE 'UTC' END AS ends
      FROM public.scheduled_visits v
      LEFT JOIN public.visit_time_entries e ON e.scheduled_visit_id=v.id AND e.agency_id=v.agency_id
      LEFT JOIN public.visit_financials f ON f.scheduled_visit_id=v.id AND f.agency_id=v.agency_id
      WHERE v.agency_id=${agencyId}::uuid AND (v.status='completed' OR f.status='voided') AND v.caregiver_member_id IS NOT NULL
        AND v.visit_date BETWEEN ${dateFrom}::date-1 AND ${dateTo}::date+1
    ), requested_weeks AS (
      SELECT DISTINCT r.caregiver_member_id, days.day::date-((extract(dow FROM days.day)::integer-config.week_start+7)%7) AS week_start
      FROM requested_times r CROSS JOIN config
      CROSS JOIN LATERAL generate_series((r.starts AT TIME ZONE r.zone)::date::timestamp,
        greatest((r.starts AT TIME ZONE r.zone)::date,least((r.ends AT TIME ZONE r.zone)::date,(r.starts AT TIME ZONE r.zone)::date+32))::timestamp,interval '1 day') days(day)
      WHERE r.service_date BETWEEN ${dateFrom}::date AND ${dateTo}::date
    ), numbered_weeks AS (
      SELECT *,week_start-(7*row_number() OVER (PARTITION BY caregiver_member_id ORDER BY week_start)::integer) AS contiguous_group
      FROM requested_weeks
    ), work_windows AS MATERIALIZED (
      SELECT caregiver_member_id,min(week_start) AS start_day,max(week_start)+7 AS end_day FROM numbered_weeks GROUP BY caregiver_member_id,contiguous_group
    ), candidate_visits AS MATERIALIZED (
      SELECT id FROM public.scheduled_visits WHERE agency_id=${agencyId}::uuid AND status='completed'
        AND visit_date BETWEEN ${dateFrom}::date-38 AND ${dateTo}::date+38
      UNION
      SELECT v.id FROM work_windows w JOIN public.scheduled_visits v ON v.agency_id=${agencyId}::uuid
        AND v.caregiver_member_id=w.caregiver_member_id AND v.visit_date BETWEEN w.start_day-33 AND w.end_day+1
        AND v.status='completed'
      UNION
      SELECT e.scheduled_visit_id FROM work_windows w JOIN public.visit_time_entries e ON e.agency_id=${agencyId}::uuid
        AND e.caregiver_member_id=w.caregiver_member_id
        AND coalesce(e.adjusted_start_time,e.clock_in_time)>=(w.start_day-33)::timestamp AT TIME ZONE 'UTC'
        AND coalesce(e.adjusted_start_time,e.clock_in_time)<(w.end_day+1)::timestamp AT TIME ZONE 'UTC'
        AND coalesce(e.adjusted_end_time,e.clock_out_time, e.adjusted_start_time,e.clock_in_time)>=(w.start_day-1)::timestamp AT TIME ZONE 'UTC'
    ), source AS MATERIALIZED (
      SELECT v.id, v.patient_id, v.caregiver_member_id, v.agency_id, v.visit_type,
        coalesce(f.calculation_basis->>'service_timezone',v.visit_timezone,'UTC') AS zone,
        (v.visit_date+coalesce(v.scheduled_start_time,'00:00'::time)) AT TIME ZONE 'UTC' AS scheduled_start,
        (coalesce(v.scheduled_end_date,v.visit_date)+coalesce(v.scheduled_end_time,'00:00'::time)) AT TIME ZONE 'UTC' AS scheduled_end,
        coalesce(e.adjusted_start_time,e.clock_in_time) AS recorded_start,
        coalesce(e.adjusted_end_time,e.clock_out_time) AS recorded_end,
        f.id AS financial_id, f.contract_id, f.billing_code_id, f.service_type,
        f.approved_actual_hours AS actual_hours, f.approved_billable_hours AS billable_hours,
        f.pay_rate, f.pay_unit_type, f.pay_amount AS base_pay, f.bill_rate, f.bill_unit_type, f.bill_amount AS base_bill,
        f.calculation_basis->'mileage' AS mileage_snapshot, f.calculation_basis->>'service_date' AS frozen_service_date,
        coalesce(v.mileage_miles,0)::numeric AS current_miles,
        contract.bill_mileage, contract.mileage_bill_rate_per_mile,
        coalesce(nullif(btrim(concat_ws(' ',p.first_name,p.last_name)),''),'Client') AS client_name,
        coalesce(nullif(btrim(concat_ws(' ',cg.first_name,cg.last_name)),''),'Caregiver') AS caregiver_name,
        cg.employee_id,
        CASE WHEN f.status='voided' THEN 'voided'
          WHEN f.status='approved' AND a.approval_status='approved' THEN 'approved'
          WHEN f.status='approved' OR (f.id IS NULL AND a.approval_status='approved') THEN 'incomplete'
          ELSE 'pending' END AS state
      FROM candidate_visits candidate JOIN public.scheduled_visits v ON v.id=candidate.id AND v.agency_id=${agencyId}::uuid
      LEFT JOIN public.visit_time_entries e ON e.scheduled_visit_id=v.id AND e.agency_id=v.agency_id
      LEFT JOIN public.visit_financials f ON f.scheduled_visit_id=v.id AND f.agency_id=v.agency_id
      LEFT JOIN public.visit_approvals a ON a.visit_time_entry_id=e.id AND a.scheduled_visit_id=v.id AND a.agency_id=v.agency_id
      LEFT JOIN public.patient_service_contracts contract ON contract.id=f.contract_id AND contract.agency_id=v.agency_id AND contract.patient_id=v.patient_id
      LEFT JOIN public.patients p ON p.id=v.patient_id AND p.agency_id=v.agency_id
      LEFT JOIN public.caregiver_members cg ON cg.id=v.caregiver_member_id AND cg.agency_id=v.agency_id
      WHERE v.status='completed' OR f.status='voided'
    ), timed AS MATERIALIZED (
      SELECT source.*, coalesce(frozen_service_date::date,(scheduled_start AT TIME ZONE zone)::date) AS service_date,
        CASE WHEN recorded_end>recorded_start THEN recorded_start ELSE scheduled_start END AS starts,
        CASE WHEN recorded_end>recorded_start THEN recorded_end ELSE scheduled_end END AS ends,
        NOT coalesce(recorded_end>recorded_start,false) AS estimated_timing
      FROM source
    ), classified AS MATERIALIZED (
      SELECT timed.*, CASE WHEN state='approved' AND (
        actual_hours IS NULL OR billable_hours IS NULL OR caregiver_member_id IS NULL OR patient_id IS NULL
        OR actual_hours NOT BETWEEN 0 AND 744 OR billable_hours NOT BETWEEN 0 AND 744
        OR base_pay IS NULL OR base_bill IS NULL OR base_pay NOT BETWEEN 0 AND 99999999.99 OR base_bill NOT BETWEEN 0 AND 99999999.99
        OR pay_rate IS NULL OR bill_rate IS NULL OR pay_rate NOT BETWEEN 0 AND 99999999.99 OR bill_rate NOT BETWEEN 0 AND 99999999.99
        OR pay_unit_type IS NULL OR bill_unit_type IS NULL OR pay_unit_type NOT IN ('hour','visit','15_min_unit') OR bill_unit_type NOT IN ('hour','visit','15_min_unit')
        OR (mileage_snapshot IS NULL AND current_miles NOT BETWEEN 0 AND 100000)
        OR (mileage_snapshot IS NOT NULL AND CASE
          WHEN jsonb_typeof(mileage_snapshot->'miles')='number' AND jsonb_typeof(mileage_snapshot->'payAmount')='number' AND jsonb_typeof(mileage_snapshot->'billAmount')='number'
          THEN (mileage_snapshot->>'miles')::numeric NOT BETWEEN 0 AND 100000 OR (mileage_snapshot->>'payAmount')::numeric<0 OR (mileage_snapshot->>'billAmount')::numeric<0
          ELSE true END)
        OR (actual_hours>0 AND (ends<=starts OR ends-starts>interval '32 days'))
      ) THEN 'incomplete' ELSE state END AS report_state
      FROM timed
    ), period_weeks AS (
      SELECT ${dateFrom}::date-((extract(dow FROM ${dateFrom}::date)::integer-week_start+7)%7) AS first_day,
        ${dateTo}::date+(6-((extract(dow FROM ${dateTo}::date)::integer-week_start+7)%7)) AS last_day
      FROM config
    ), day_spans AS (
      SELECT v.id, v.caregiver_member_id, v.zone, v.starts, v.ends, v.actual_hours, v.base_pay,
        d.day::date AS work_day,
        greatest(v.starts,d.day AT TIME ZONE v.zone) AS segment_start,
        CASE WHEN v.ends>v.starts THEN extract(epoch FROM greatest(interval '0',least(v.ends,(d.day+interval '1 day') AT TIME ZONE v.zone)-greatest(v.starts,d.day AT TIME ZONE v.zone)))
          ELSE 0 END AS seconds,
        greatest(0,extract(epoch FROM v.ends-v.starts)) AS total_seconds
      FROM classified v
      CROSS JOIN LATERAL generate_series(date_trunc('day',v.starts AT TIME ZONE v.zone),
        date_trunc('day',CASE WHEN v.actual_hours=0 THEN v.starts AT TIME ZONE v.zone ELSE v.ends AT TIME ZONE v.zone END),interval '1 day') d(day)
      WHERE v.report_state='approved'
    ), cumulative_segments AS (
      SELECT *, sum(seconds) OVER (PARTITION BY id ORDER BY work_day ROWS UNBOUNDED PRECEDING) AS elapsed
      FROM day_spans
    ), segments AS (
      SELECT s.*, CASE WHEN total_seconds>0 THEN round(actual_hours*elapsed/total_seconds,2)-round(actual_hours*(elapsed-seconds)/total_seconds,2) ELSE 0 END AS hours,
        work_day-((extract(dow FROM work_day)::integer-config.week_start+7)%7) AS work_week,
        config.weekly_limit,config.daily_limit,config.ot_multiplier,
        (SELECT max((h->>'rate_multiplier')::numeric) FROM jsonb_array_elements(config.holidays) h WHERE h->>'date'=work_day::text) AS holiday_multiplier,
        CASE WHEN extract(dow FROM work_day) IN (0,6) THEN config.weekend_multiplier END AS weekend_multiplier
      FROM cumulative_segments s CROSS JOIN config
    ), prior_hours AS (
      SELECT *, coalesce(sum(hours) OVER (PARTITION BY caregiver_member_id,work_week ORDER BY segment_start,id,work_day ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS prior_week,
        coalesce(sum(hours) OVER (PARTITION BY caregiver_member_id,work_day ORDER BY segment_start,id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS prior_day
      FROM segments
    ), premium_hours AS (
      SELECT *, greatest(0, hours-greatest(0,weekly_limit-prior_week),
          CASE WHEN daily_limit IS NOT NULL THEN hours-greatest(0,daily_limit-prior_day) ELSE 0 END) AS overtime
      FROM prior_hours
    ), breakdown AS (
      SELECT id,
        sum(CASE WHEN holiday_multiplier IS NULL AND weekend_multiplier IS NULL THEN hours-overtime ELSE 0 END) AS reg_hours,
        sum(overtime) AS ot_hours,
        sum(CASE WHEN holiday_multiplier IS NOT NULL AND holiday_multiplier>=coalesce(weekend_multiplier,holiday_multiplier) THEN hours-overtime ELSE 0 END) AS holiday_hours,
        sum(CASE WHEN weekend_multiplier IS NOT NULL AND (holiday_multiplier IS NULL OR weekend_multiplier>holiday_multiplier) THEN hours-overtime ELSE 0 END) AS weekend_hours,
        sum(overtime*(greatest(ot_multiplier,coalesce(holiday_multiplier,1),coalesce(weekend_multiplier,1))-1)) AS ot_premium,
        sum(CASE WHEN holiday_multiplier IS NOT NULL AND holiday_multiplier>=coalesce(weekend_multiplier,holiday_multiplier) THEN (hours-overtime)*(greatest(1,holiday_multiplier)-1) ELSE 0 END) AS holiday_premium,
        sum(CASE WHEN weekend_multiplier IS NOT NULL AND (holiday_multiplier IS NULL OR weekend_multiplier>holiday_multiplier) THEN (hours-overtime)*(greatest(1,weekend_multiplier)-1) ELSE 0 END) AS weekend_premium
      FROM premium_hours GROUP BY id
    ), amounts AS (
      SELECT v.*, coalesce(b.reg_hours,0) AS reg_hours, coalesce(b.ot_hours,0) AS ot_hours,
        coalesce(b.holiday_hours,0) AS holiday_hours,coalesce(b.weekend_hours,0) AS weekend_hours,
        CASE WHEN v.actual_hours>0 THEN round(v.base_pay*b.reg_hours/v.actual_hours,2) ELSE v.base_pay END AS reg_pay,
        CASE WHEN v.actual_hours>0 THEN round(v.base_pay*(b.reg_hours+b.ot_hours)/v.actual_hours,2)-round(v.base_pay*b.reg_hours/v.actual_hours,2)+round(v.base_pay*b.ot_premium/v.actual_hours,2) ELSE 0 END AS ot_pay,
        CASE WHEN v.actual_hours>0 THEN round(v.base_pay*(b.reg_hours+b.ot_hours+b.holiday_hours)/v.actual_hours,2)-round(v.base_pay*(b.reg_hours+b.ot_hours)/v.actual_hours,2)+round(v.base_pay*b.holiday_premium/v.actual_hours,2) ELSE 0 END AS holiday_pay,
        CASE WHEN v.actual_hours>0 THEN v.base_pay-round(v.base_pay*(b.reg_hours+b.ot_hours+b.holiday_hours)/v.actual_hours,2)+round(v.base_pay*b.weekend_premium/v.actual_hours,2) ELSE 0 END AS weekend_pay,
        coalesce((v.mileage_snapshot->>'miles')::numeric,v.current_miles) AS miles,
        coalesce((v.mileage_snapshot->>'payAmount')::numeric,CASE WHEN config.mileage_reimbursement_enabled AND (config.mileage_reimbursement_start_date IS NULL OR v.service_date>=config.mileage_reimbursement_start_date) THEN round(v.current_miles*config.mileage_rate,2) ELSE 0 END) AS mileage_pay,
        coalesce((v.mileage_snapshot->>'billAmount')::numeric,CASE WHEN v.bill_mileage THEN round(v.current_miles*coalesce(v.mileage_bill_rate_per_mile,config.mileage_rate),2) ELSE 0 END) AS mileage_bill
      FROM classified v LEFT JOIN breakdown b ON b.id=v.id CROSS JOIN config
      WHERE v.report_state='approved' AND (v.service_date BETWEEN ${dateFrom}::date AND ${dateTo}::date ${contextExports})
    ), detail AS MATERIALIZED (
      SELECT id::text, patient_id::text AS "clientId",caregiver_member_id::text AS "caregiverId",client_name AS "clientName",caregiver_name AS "caregiverName",
        employee_id AS "employeeId",contract_id::text AS "contractId",billing_code_id::text AS "billingCodeId",
        coalesce(nullif(btrim(visit_type),''),CASE WHEN service_type='skilled' THEN 'Skilled' ELSE 'Non-skilled' END) AS "serviceTypeLabel",
        CASE WHEN service_type='skilled' THEN 'skilled' ELSE 'non_skilled' END AS "serviceType",
        service_date::text AS "visitDate",to_char(scheduled_start AT TIME ZONE zone,'HH24:MI') AS "startTime",to_char(scheduled_end AT TIME ZONE zone,'HH24:MI') AS "endTime",
        actual_hours AS "actualHours",billable_hours AS "billableHours",reg_hours AS "regHours",ot_hours AS "otHours",holiday_hours AS "holidayHours",weekend_hours AS "weekendHours",
        reg_pay AS "regPay",ot_pay AS "otPay",holiday_pay AS "holidayPay",weekend_pay AS "weekendPay",miles AS "mileageMiles",mileage_pay AS "mileagePayAmount",
        pay_rate AS "payRate",pay_unit_type AS "payUnit",reg_pay+ot_pay+holiday_pay+weekend_pay+mileage_pay AS "payAmount",
        bill_rate AS "billRate",bill_unit_type AS "billUnit",mileage_bill AS "mileageBillAmount",base_bill+mileage_bill AS "billAmount",
        mileage_snapshot IS NULL AND current_miles>0 AS "legacyMileage",estimated_timing AS "estimatedTiming"
      FROM amounts
    )`
}

const totalsFields = sql`coalesce(sum("actualHours"),0) AS "actualHours",coalesce(sum("billableHours"),0) AS "billableHours",
  coalesce(sum("regHours"),0) AS "regHours",coalesce(sum("otHours"),0) AS "otHours",coalesce(sum("holidayHours"),0) AS "holidayHours",coalesce(sum("weekendHours"),0) AS "weekendHours",
  coalesce(sum("regPay"),0) AS "regPay",coalesce(sum("otPay"),0) AS "otPay",coalesce(sum("holidayPay"),0) AS "holidayPay",coalesce(sum("weekendPay"),0) AS "weekendPay",
  coalesce(sum("mileageMiles"),0) AS "mileageMiles",coalesce(sum("mileagePayAmount"),0) AS "mileagePayAmount",coalesce(sum("payAmount"),0) AS "payAmount",
  coalesce(sum("mileageBillAmount"),0) AS "mileageBillAmount",coalesce(sum("billAmount"),0) AS "billAmount"`

function reportTotals(range: Range) {
  const affectedWeeks=sql`((least(service_date,(starts AT TIME ZONE zone)::date)<=last_day AND greatest(service_date,(ends AT TIME ZONE zone)::date)>=first_day)
    OR EXISTS (SELECT 1 FROM work_windows w WHERE w.caregiver_member_id=classified.caregiver_member_id
      AND (classified.starts AT TIME ZONE classified.zone)::date<w.end_day
      AND (classified.ends AT TIME ZONE classified.zone)::date>=w.start_day))`
  return sql`SELECT ${totalsFields},count(*)::integer AS "visitCount",count(DISTINCT "caregiverId")::integer AS "caregiverCount",count(DISTINCT "clientId")::integer AS "clientCount",
    count(*) FILTER (WHERE "legacyMileage")::integer AS "legacyMileageCount",count(*) FILTER (WHERE "estimatedTiming")::integer AS "estimatedTimingCount",
    (SELECT count(*)::integer FROM classified WHERE report_state='pending' AND service_date BETWEEN ${range.dateFrom}::date AND ${range.dateTo}::date) AS "pendingCount",
    (SELECT count(*)::integer FROM classified CROSS JOIN period_weeks WHERE report_state='pending'
      AND ${affectedWeeks}) AS "pendingWeekCount",
    (SELECT count(*)::integer FROM classified WHERE report_state='incomplete' AND service_date BETWEEN ${range.dateFrom}::date AND ${range.dateTo}::date) AS "incompleteCount",
    (SELECT count(*)::integer FROM classified CROSS JOIN period_weeks WHERE report_state='incomplete'
      AND ${affectedWeeks}) AS "incompleteWeekCount"
    FROM matching`
}

export async function fetchPayrollReportPage(agencyId: string, query: PayrollReportQuery): Promise<PayrollReportPage> {
  const range = { agencyId, dateFrom: query.dateFrom, dateTo: query.dateTo }
  const subject = query.subjectId ? query.subjectType==='client' ? sql`AND "clientId"=${query.subjectId}` : sql`AND "caregiverId"=${query.subjectId}` : sql``
  const groupId = query.view==='billing' ? sql`"clientId"` : sql`"caregiverId"`
  const groupName = query.view==='billing' ? sql`"clientName"` : sql`"caregiverName"`
  const grouped = query.view==='detail' ? sql`SELECT * FROM matching` : sql`SELECT ${groupId} AS id,${groupName} AS name,count(*)::integer AS "visitCount",${totalsFields} FROM matching GROUP BY ${groupId},${groupName}`
  const key = query.sort==='pay' ? sql`"payAmount"` : query.sort==='bill' ? sql`"billAmount"` : query.sort==='hours' ? sql`"actualHours"` : query.sort==='billable' ? sql`"billableHours"` : query.view==='detail' ? query.sort==='name' ? sql`lower("caregiverName")` : sql`"visitDate"` : sql`lower(name)`
  const direction = query.direction==='desc' ? sql`DESC` : sql`ASC`
  const [data] = await sql<PayrollReportPage[]>`${reportCtes(range)}, matching AS MATERIALIZED (
      SELECT * FROM detail WHERE strpos(lower(concat_ws(' ',"clientName","caregiverName","serviceTypeLabel", "employeeId")),lower(${query.search}))>0 ${subject}
    ), display_rows AS MATERIALIZED (${grouped}), totals AS (${reportTotals(range)}),
    paging AS (SELECT count(*)::integer AS total,least(${query.page}::integer,greatest(0,(count(*)::integer-1)/${PAYROLL_REPORT_PAGE_SIZE})) AS page FROM display_rows),
    selected AS (SELECT * FROM display_rows ORDER BY ${key} ${direction},id LIMIT ${PAYROLL_REPORT_PAGE_SIZE} OFFSET (SELECT page*${PAYROLL_REPORT_PAGE_SIZE} FROM paging))
    SELECT page,total AS "totalCount",(SELECT to_jsonb(totals) FROM totals) AS totals,
      (SELECT coalesce(jsonb_agg(to_jsonb(selected) ORDER BY ${key} ${direction},id),'[]'::jsonb) FROM selected) AS rows FROM paging`
  if (!data) throw new Error('Report unavailable')
  return data
}

/** Used only for an explicitly requested export, never for the initial screen. */
export async function fetchFinancialExportData(range: Range, includePayrollCorrections = false): Promise<{ rows: PayrollBillingDetailRow[]; totals: ReportTotals; voidedVisitIds: string[] }> {
  const contextVoids=includePayrollCorrections?sql`(SELECT coalesce(jsonb_agg(id::text),'[]'::jsonb) FROM (
      SELECT v.id FROM classified v WHERE v.report_state='voided' AND EXISTS (
        SELECT 1 FROM work_windows w WHERE w.caregiver_member_id=v.caregiver_member_id
          AND (v.starts AT TIME ZONE v.zone)::date<w.end_day AND (v.ends AT TIME ZONE v.zone)::date>=w.start_day
      ) AND (SELECT item.payload IS NOT NULL FROM public.financial_export_items item
        WHERE item.agency_id=v.agency_id AND item.kind='payroll' AND item.visit_id=v.id ORDER BY item.revision DESC LIMIT 1)
      LIMIT ${FINANCIAL_EXPORT_MAX_VISITS+1}) voided)` : sql`'[]'::jsonb`
  const [result] = await sql<{ rows: PayrollBillingDetailRow[]; totals: ReportTotals; voidedVisitIds: string[] }[]>`${reportCtes(range,includePayrollCorrections)}, matching AS (SELECT * FROM detail),
    totals AS (${reportTotals(range)}) SELECT to_jsonb(totals) AS totals,
    CASE WHEN "visitCount"<=${FINANCIAL_EXPORT_MAX_VISITS} THEN (SELECT coalesce(jsonb_agg(to_jsonb(detail) ORDER BY "visitDate",id),'[]'::jsonb) FROM detail) ELSE '[]'::jsonb END AS rows,
    ${contextVoids} AS "voidedVisitIds" FROM totals`
  if (!result) throw new Error('Report unavailable')
  return result
}
