import { z } from 'zod'

const instant = z.iso.datetime({ offset: true })
export const leadSummaryRequestSchema = z
  .object({
    start: instant,
    end: instant,
    buckets: z
      .array(
        z
          .object({ start: instant, end: instant, label: z.string().max(40) })
          .strict()
          .refine(
            (value) => Date.parse(value.start) <= Date.parse(value.end),
            'Invalid chart range.',
          ),
      )
      .max(7),
  })
  .strict()
  .refine(
    (value) => Date.parse(value.start) <= Date.parse(value.end),
    'Invalid report range.',
  )
export type LeadSummaryRequest = z.infer<typeof leadSummaryRequestSchema>
export type LeadSummaryData = {
  total: number
  won: number
  lost: number
  activeLeads: number
  archivedLeads: number
  winRate: number
  serviceTypeBreakdown: {
    key: string
    label: string
    count: number
    value: number
    pct: number
  }[]
  bars: { label: string; count: number }[]
}
