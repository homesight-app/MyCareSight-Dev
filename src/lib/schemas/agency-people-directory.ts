import { z } from 'zod'

export const agencyPeopleDirectorySchema = z
  .object({
    page: z.number().int().min(0).max(1000000).default(0),
    search: z.string().max(200).default(''),
    status: z.enum(['active', 'inactive']).default('active'),
    role: z.string().max(80).default(''),
    credential: z
      .enum(['', '__none__', 'company_owner', 'care_coordinator'])
      .default(''),
    sortKey: z
      .enum(['name', 'role', 'phone', 'email', 'credential', 'status'])
      .default('name'),
    sortDir: z.enum(['asc', 'desc']).default('asc'),
  })
  .strict()
export type AgencyPeopleDirectoryInput = z.input<
  typeof agencyPeopleDirectorySchema
>
export interface AgencyPersonRow {
  rowKey: string
  keyStaffId: string | null
  userProfileId: string | null
  firstName: string
  lastName: string
  fullName: string
  phone: string | null
  email: string | null
  officerRole: string | null
  officerRoles: string[]
  ownershipPercentage: string | null
  credential: 'company_owner' | 'care_coordinator' | null
  adminRecordId: string | null
  coordinatorRecordId: string | null
  status: 'active' | 'inactive' | 'suspended'
}
