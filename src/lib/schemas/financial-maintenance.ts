import { z } from 'zod'

const twoDecimalNonnegative = (label: string, maximum: number) => z.number({ error: `${label} must be a number` }).finite()
  .min(0, `${label} cannot be negative`)
  .max(maximum, `${label} is too large`)
  .refine(value => Math.abs(value * 100 - Math.round(value * 100)) < 0.000001,
    `${label} must use at most two decimal places`)

export const billRateChangeSchema = z.object({
  contractId: z.uuid(),
  billRate: twoDecimalNonnegative('Bill rate', 1_000_000),
}).strict()

export const billRateBatchSchema = z.object({
  rates: z.array(billRateChangeSchema).min(1, 'Select at least one changed rate').max(100),
}).strict().superRefine((value, context) => {
  const seen = new Set<string>()
  value.rates.forEach((rate, index) => {
    if (seen.has(rate.contractId)) context.addIssue({
      code: 'custom', path: ['rates', index, 'contractId'], message: 'Duplicate contract',
    })
    seen.add(rate.contractId)
  })
})

export const visitMileageSchema = z.object({
  scheduledVisitId: z.uuid(),
  mileageMiles: twoDecimalNonnegative('Mileage', 100_000).nullable(),
}).strict()

const dateOnly = z.iso.date()
export const financialReportRangeSchema = z.object({
  dateFrom: dateOnly,
  dateTo: dateOnly,
}).strict().refine(value => value.dateFrom <= value.dateTo, {
  path: ['dateTo'], message: 'End date must be on or after start date',
}).refine(value => {
  const start = Date.parse(`${value.dateFrom}T00:00:00Z`)
  const end = Date.parse(`${value.dateTo}T00:00:00Z`)
  return Number.isFinite(start) && Number.isFinite(end) && end - start <= 366 * 86_400_000
}, {
  path: ['dateTo'], message: 'Reports are limited to 366 days',
})

export type BillRateBatchInput = z.input<typeof billRateBatchSchema>
export type VisitMileageInput = z.input<typeof visitMileageSchema>

export const payrollReportQuerySchema = financialReportRangeSchema.safeExtend({
  view: z.enum(['detail', 'payroll', 'billing']).default('detail'),
  search: z.string().trim().max(200).default(''),
  page: z.number().int().min(0).max(100000).default(0),
  sort: z.enum(['date', 'name', 'hours', 'billable', 'pay', 'bill']).default('date'),
  direction: z.enum(['asc', 'desc']).default('asc'),
  subjectId: z.uuid().optional(),
  subjectType: z.enum(['client','caregiver']).optional(),
})

export const financialExportSchema = financialReportRangeSchema.safeExtend({
  kind: z.enum(['payroll', 'billing']),
  acknowledgeLegacy: z.boolean().default(false),
  acknowledgeAdjustments: z.boolean().default(false),
  acknowledgePending: z.boolean().default(false),
  requestId: z.uuid(),
  previewToken: z.string().regex(/^[0-9a-f]{64}$/).optional(),
})

export type PayrollReportQuery = z.output<typeof payrollReportQuerySchema>
