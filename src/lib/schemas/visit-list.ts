import { z } from 'zod'
import { VISIT_STATUS_VALUES } from '@/lib/visit-status'

export const VISIT_LIST_PAGE_SIZE = 50
export const VISIT_CALENDAR_PAGE_SIZE = 20

export const CAREGIVER_REQUEST_PAGE_SIZE = 25
export const caregiverRequestKindSchema = z.enum(['assignment', 'unassignment'])
export type CaregiverRequestKind = z.infer<typeof caregiverRequestKindSchema>
export const caregiverRequestPageParam = z.string().regex(/^\d{1,7}$/).transform(Number)

export const visitListQuerySchema = z.object({
  week: z.iso.date(),
  page: z.number().int().min(0).max(1_000_000).default(0),
  search: z.string().trim().max(200).default(''),
  dates: z.enum(['week', 'all', 'today', 'past', 'upcoming', 'next7']).default('week'),
  status: z.enum(['all', ...VISIT_STATUS_VALUES]).default('all'),
  client: z.union([z.literal('all'), z.uuid()]).default('all'),
  caregiver: z.union([z.enum(['all', 'none']), z.uuid()]).default('all'),
  sort: z.enum(['oldest', 'newest']).default('oldest'),
}).strict()

export type VisitListQuery = z.output<typeof visitListQuerySchema>
