import { z } from 'zod'

export const weeklyScheduleOverrideSchema = z.object({
  reviewKey: z.string().regex(/^[a-f0-9]{64}$/),
  reason: z.string().trim().min(1, 'Enter an override reason.').max(500),
}).strict()

export type WeeklyScheduleOverride = z.input<typeof weeklyScheduleOverrideSchema>
export type WeeklyScheduleOverage = {
  weekStart: string
  contractId: string | null
  label: string
  limit: number
  scheduled: number
}
export type WeeklyScheduleLimitReview = { reviewKey: string; overages: WeeklyScheduleOverage[] }
