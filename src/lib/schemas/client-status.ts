import { z } from 'zod'
import { CLIENT_STATUSES, clientStatusNeedsReason } from '@/lib/client-status'
import { calendarDateInTimeZone } from '@/lib/format-date'

export const clientStatusChangeSchema = z.object({
  patientId: z.uuid(),
  expectedStatus: z.enum(CLIENT_STATUSES),
  status: z.enum(CLIENT_STATUSES),
  reason: z.string().trim().max(9000, 'Reason must be 9,000 characters or fewer').default(''),
  endDate: z.iso.date('Choose a valid service end date.').optional(),
  expectedEndDate: z.iso.date().nullable().optional(),
  // Accepted for older clients; the new manual editor sends none of these.
  timeZone: z.string().min(1).max(100).optional(),
  requestId: z.uuid().optional(),
  expectedScheduleId: z.uuid().nullable().optional(),
}).strict().superRefine((data, ctx) => {
  const closing = clientStatusNeedsReason(data.status)
  const correctingEnd = closing && data.endDate !== undefined && data.endDate !== data.expectedEndDate
  if (closing && (data.status !== data.expectedStatus || correctingEnd) && !data.reason) {
    ctx.addIssue({ code: 'custom', path: ['reason'], message: 'A reason is required for On Hold or Inactive.' })
  }
  if (closing && !data.endDate) ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'Choose a service end date.' })
  if (!closing && data.endDate !== undefined) ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'Service end dates are recorded with On Hold or Inactive.' })
  if (closing && data.endDate && data.timeZone !== undefined) {
    try {
      calendarDateInTimeZone(data.timeZone ?? 'UTC')
    } catch {
      ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'Unable to validate your calendar time zone. Reload before retrying.' })
    }
  }
})
export type ClientStatusChangeInput = z.input<typeof clientStatusChangeSchema>
