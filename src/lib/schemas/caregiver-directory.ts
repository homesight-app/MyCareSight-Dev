import { z } from 'zod'
export const caregiverDirectorySchema = z
  .object({
    status: z.enum(['active', 'inactive']).default('active'),
    page: z.number().int().min(0).max(1000000).default(0),
    search: z.string().max(200).default(''),
    sortKey: z.enum(['name', 'role']).default('name'),
    sortDir: z.enum(['asc', 'desc']).default('asc'),
  })
  .strict()
export type CaregiverDirectoryInput = z.input<typeof caregiverDirectorySchema>
export type CaregiverDirectoryRow = {
  id: string
  user_id: string | null
  first_name: string
  last_name: string
  email: string
  phone: string | null
  role: string
  job_title: string | null
  status: string
}
