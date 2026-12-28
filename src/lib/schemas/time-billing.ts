import { z } from 'zod'

const hours = z.number().finite().min(0, 'Hours cannot be negative').max(744, 'Hours are too large')
  .refine(value => Math.abs(value * 100 - Math.round(value * 100)) < 0.000001, 'Use at most two decimal places')

export const timeBillingDecisionSchema = z.object({
  scheduledVisitId: z.uuid(),
  actualHours: hours,
  billableHours: hours,
  mileageMiles: z.number().finite().min(0).max(100000).refine(value => Math.abs(value * 100 - Math.round(value * 100)) < 0.000001, 'Use at most two decimal places').nullable().optional(),
  note: z.string().trim().max(9000, 'Note is too long'),
  serviceType: z.enum(['non_skilled','skilled']),
  decision: z.enum(['approved','voided']),
}).strict()

export type TimeBillingDecisionInput = z.input<typeof timeBillingDecisionSchema>

export const timeBillingApprovalDetailsSchema = z.object({
  scheduledVisitId: z.uuid(),
  kind: z.enum(['caregiver','client']),
}).strict()

export const TIME_BILLING_PAGE_SIZE = 50
export const timeBillingStatusSchema = z.enum(['pending', 'approved', 'voided'])
export type TimeBillingStatus = z.infer<typeof timeBillingStatusSchema>
export const timeBillingMonthSchema = z.object({
  month: z.number().int().min(1).max(12),
  year: z.number().int().min(1900).max(9999),
})
export const timeBillingQuerySchema = timeBillingMonthSchema.extend({
  status: timeBillingStatusSchema.default('pending'),
  page: z.number().int().min(0).max(1_000_000).default(0),
  search: z.string().trim().max(200).default(''),
  caregiver: z.union([z.enum(['all', '']), z.uuid()]).default('all'),
  client: z.union([z.literal('all'), z.uuid()]).default('all'),
  dateFrom: z.union([z.literal(''), z.iso.date()]).default(''),
  dateTo: z.union([z.literal(''), z.iso.date()]).default(''),
}).strict()

export function timeBillingMonthBounds({ month, year }: z.infer<typeof timeBillingMonthSchema>) {
  const prefix = `${year}-${String(month).padStart(2, '0')}-`
  return { start: `${prefix}01`, end: `${prefix}${new Date(Date.UTC(year, month, 0)).getUTCDate()}` }
}

