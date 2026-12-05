import { z } from 'zod'
export const adminAgencyDetailRequest = z
  .object({
    agencyId: z.uuid(),
    surface: z.enum([
      'licenses',
      'programs',
      'leads',
      'additional',
      'plan_access',
      'create-license',
      'license-detail',
      'lead-options',
      'lead-documents',
    ]),
    page: z.number().int().min(0).max(1000000).default(0),
    search: z.string().max(200).default(''),
    status: z.string().max(100).default('all'),
    category: z.string().max(200).default('all'),
    sortKey: z
      .enum([
        'name',
        'state',
        'number',
        'activated',
        'expires',
        'status',
        'progress',
        'items',
      ])
      .default('name'),
    sortDir: z.enum(['asc', 'desc']).default('asc'),
    licenseId: z.uuid().optional(),
  })
  .strict()
export type AdminAgencyDetailRequest = z.input<typeof adminAgencyDetailRequest>
