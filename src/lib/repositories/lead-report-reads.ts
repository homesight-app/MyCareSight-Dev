import 'server-only'
import { z } from 'zod'
import sql from '@/db'
import { withPlatformActor } from './platform-application-dashboard'
import { AGENCY_SERVICE_TYPES, LEAD_STAGES } from '@/lib/constants/lead-configs'
import {
  leadSummaryRequestSchema,
  type LeadSummaryData,
} from '@/lib/schemas/lead-report'
import type { PipelineReportData } from '@/components/AdminPipelineReport'
import type { RevenueReportData } from '@/components/AdminRevenueReport'
import { reportDatabaseDiagnostic } from '@/lib/observability/database-diagnostics'

export const REPORT_PAGE_SIZE = 50
async function report<T>(
  operation:
    | 'lead_pipeline_report'
    | 'lead_revenue_report'
    | 'lead_summary_report',
  read: () => Promise<T>,
) {
  return withPlatformActor(['admin'], async (actor) => {
    const result = await read()
    await sql`INSERT INTO public.audit_log(table_name,record_id,action,performed_by_user_id,details)
      VALUES ('leads',NULL,'READ',${actor.id}::uuid,${sql.json({ operation })}::jsonb)`
    return result
  }).catch(error=>{
    reportDatabaseDiagnostic('lead-report-read','failed',error)
    // Server-rendered pages must never pass a driver exception into framework logging.
    throw new Error('Unable to load lead report. Please try again.')
  })
}

/** Small, fixed stage groups include every agency lead, including archived/unknown stages. */
export async function readPipelineReport(): Promise<PipelineReportData> {
  return report('lead_pipeline_report', async () => {
    const keys = LEAD_STAGES.map((stage) => stage.key)
    const rows = await sql<
      { key: string | null; count: number; value: number }[]
    >`
      SELECT CASE WHEN stage = ANY(${keys}::text[]) THEN stage ELSE NULL END AS key,
        count(*)::integer AS count,coalesce(sum(price),0)::float8 AS value
      FROM public.leads WHERE lead_type='agency' GROUP BY 1`
    const totalLeads = rows.reduce((sum, row) => sum + Number(row.count), 0)
    const count = (key: string) =>
      Number(rows.find((row) => row.key === key)?.count ?? 0)
    const signed = count('signed'),
      lost = count('lost')
    return {
      totalLeads,
      totalPipelineValue: rows.reduce((sum, row) => sum + Number(row.value), 0),
      totalSignedValue: Number(
        rows.find((row) => row.key === 'signed')?.value ?? 0,
      ),
      winRate: signed + lost ? Math.round((signed / (signed + lost)) * 100) : 0,
      stages: LEAD_STAGES.map((stage) => {
        const n = count(stage.key),
          value = Number(rows.find((row) => row.key === stage.key)?.value ?? 0)
        return {
          key: stage.key,
          label: stage.label,
          count: n,
          value,
          avgDealSize: n ? Math.round(value / n) : 0,
          pct: totalLeads ? Math.round((n / totalLeads) * 100) : 0,
        }
      }),
    }
  })
}

export async function readRevenueReport(
  pageInput: unknown = 0,
): Promise<RevenueReportData & { totalDeals: number; page: number }> {
  const requestedPage = z.coerce
    .number()
    .int()
    .min(0)
    .max(1000000)
    .catch(0)
    .parse(pageInput)
  return report('lead_revenue_report', async () => {
    // Totals use the complete scope; only named deal rows are paginated.
    const [total] = await sql<
      {
        count: number
        value: number
        retainers: number
        installments: number
      }[]
    >`
      SELECT count(*)::integer AS count,coalesce(sum(price),0)::float8 AS value,
        coalesce(sum(CASE WHEN retainer_paid_date IS NOT NULL THEN retainer_amount ELSE 0 END),0)::float8 AS retainers,
        coalesce(sum(CASE WHEN installments>0 AND installment_amount IS NOT NULL THEN installments*installment_amount ELSE 0 END),0)::float8 AS installments
      FROM public.leads WHERE lead_type='agency' AND stage='signed'`
    const totalDeals = Number(total.count),
      page = Math.min(
        requestedPage,
        Math.max(0, Math.ceil(totalDeals / REPORT_PAGE_SIZE) - 1),
      )
    const rows = await sql<
      {
        id: string
        name: string
        company: string | null
        service_type: string | null
        price: number | null
        retainer_amount: number | null
        signed_date: string | null
      }[]
    >`
      SELECT id,coalesce(nullif(trim(concat(contact_first_name,' ',contact_last_name)),''),'(No name)') AS name,
        company_name AS company,service_type,price::float8,retainer_amount::float8,signed_date
      FROM public.leads WHERE lead_type='agency' AND stage='signed'
      ORDER BY signed_date DESC NULLS LAST,id DESC LIMIT ${REPORT_PAGE_SIZE} OFFSET ${page * REPORT_PAGE_SIZE}`
    const now = new Date(),
      months = Array.from({ length: 12 }, (_, index) => {
        const date = new Date(now.getFullYear(), now.getMonth() - 11 + index, 1)
        return {
          month: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`,
          label: date.toLocaleDateString('en-US', {
            month: 'short',
            year: 'numeric',
          }),
        }
      })
    const monthly = await sql<
      { month: string; count: number; value: number }[]
    >`
      SELECT to_char(signed_date::date,'YYYY-MM') AS month,count(*)::integer AS count,coalesce(sum(price),0)::float8 AS value
      FROM public.leads WHERE lead_type='agency' AND stage='signed'
        AND signed_date >= ${months[0].month + '-01'}::date
        AND signed_date < (${months[11].month + '-01'}::date + interval '1 month') GROUP BY 1`
    return {
      totalContractValue: Number(total.value),
      retainerCollected: Number(total.retainers),
      installmentRevenue: Number(total.installments),
      projectedRemaining: Math.max(
        Number(total.value) -
          Number(total.retainers) -
          Number(total.installments),
        0,
      ),
      totalDeals,
      page,
      signedDeals: rows.map((row) => ({
        id: row.id,
        name: row.name,
        company: row.company,
        serviceType:
          AGENCY_SERVICE_TYPES.find(
            (service) => service.key === row.service_type,
          )?.label ??
          row.service_type ??
          '—',
        price: row.price,
        retainerAmount: row.retainer_amount,
        signedDate: row.signed_date,
      })),
      monthlyData: months.map((month) => ({
        ...month,
        count: Number(
          monthly.find((row) => row.month === month.month)?.count ?? 0,
        ),
        value: Number(
          monthly.find((row) => row.month === month.month)?.value ?? 0,
        ),
      })),
    }
  })
}

export async function readLeadSummary(
  input: unknown,
): Promise<LeadSummaryData> {
  const range = leadSummaryRequestSchema.parse(input)
  return report('lead_summary_report', async () => {
    const predicate = sql`lead_type='agency' AND created_at>=${range.start}::timestamptz AND created_at<=${range.end}::timestamptz`
    const [totals] = await sql<
      {
        total: number
        won: number
        lost: number
        active: number
        archived: number
      }[]
    >`
      SELECT count(*)::integer AS total,count(*) FILTER(WHERE stage='signed')::integer AS won,
        count(*) FILTER(WHERE stage='lost')::integer AS lost,count(*) FILTER(WHERE status='active')::integer AS active,
        count(*) FILTER(WHERE status='archived')::integer AS archived FROM public.leads WHERE ${predicate}`
    const services = await sql<{ key: string; count: number; value: number }[]>`
      SELECT service_type AS key,count(*)::integer AS count,coalesce(sum(price),0)::float8 AS value
      FROM public.leads WHERE ${predicate} AND service_type=ANY(${AGENCY_SERVICE_TYPES.map((service) => service.key)}::text[])
      GROUP BY service_type`
    // At most seven ranges. One aggregate SQL request instead of one request per chart bucket.
    // Bind native JSON once: Postgres.js would encode a pre-stringified value again.
    const bars = await sql<{ ordinal: number; count: number }[]>`
      SELECT bucket.ordinal,count(lead.id)::integer AS count
      FROM jsonb_to_recordset(${sql.json(range.buckets.map((bucket, ordinal) => ({ ...bucket, ordinal })))}::jsonb)
        AS bucket(start timestamptz,"end" timestamptz,ordinal integer)
      LEFT JOIN public.leads lead ON lead.lead_type='agency' AND lead.created_at>=bucket.start AND lead.created_at<=bucket."end"
        AND lead.created_at>=${range.start}::timestamptz AND lead.created_at<=${range.end}::timestamptz
      GROUP BY bucket.ordinal ORDER BY bucket.ordinal`
    const total = Number(totals.total),
      won = Number(totals.won),
      lost = Number(totals.lost)
    return {
      total,
      won,
      lost,
      activeLeads: Number(totals.active),
      archivedLeads: Number(totals.archived),
      winRate: won + lost ? Math.round((won / (won + lost)) * 100) : 0,
      serviceTypeBreakdown: AGENCY_SERVICE_TYPES.map((service) => {
        const row = services.find((row) => row.key === service.key),
          count = Number(row?.count ?? 0)
        return {
          key: service.key,
          label: service.label,
          count,
          value: Number(row?.value ?? 0),
          pct: total ? Math.round((count / total) * 100) : 0,
        }
      })
        .filter((row) => row.count > 0)
        .sort((a, b) => b.count - a.count),
      bars: range.buckets.map((bucket, index) => ({
        label: bucket.label,
        count: Number(bars.find((row) => row.ordinal === index)?.count ?? 0),
      })),
    }
  })
}
