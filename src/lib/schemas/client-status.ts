import { z } from 'zod'
import { CLIENT_STATUSES, clientStatusNeedsReason } from '@/lib/client-status'

export const clientStatusChangeSchema = z.object({
  patientId: z.uuid(),
  expectedStatus: z.enum(CLIENT_STATUSES),
  status: z.enum(CLIENT_STATUSES),
  reason: z.string().trim().max(9000, 'Reason must be 9,000 characters or fewer').default(''),
}).strict().superRefine((data, ctx) => {
  if (data.status !== data.expectedStatus && clientStatusNeedsReason(data.status) && !data.reason) {
    ctx.addIssue({ code: 'custom', path: ['reason'], message: 'A reason is required for On Hold or Inactive.' })
  }
})
export type ClientStatusChangeInput = z.input<typeof clientStatusChangeSchema>
