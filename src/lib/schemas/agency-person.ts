import { z } from 'zod'
import { phoneZodField, optionalEmailZodField } from '@/lib/validation'
import { personnelDetailsSchema } from '@/lib/schemas/personnel-details'
import {OFFICER_ROLES} from '@/lib/constants/agency-people'
export const agencyPersonContactCreateSchema=z.object({
  officer_roles:z.array(z.string().refine(role=>OFFICER_ROLES.some(item=>item.key===role),'Choose an existing officer role.')).min(1).max(32),
  full_legal_name:z.string().trim().max(200).optional(),
  telephone:phoneZodField,
  email:optionalEmailZodField.transform(value=>value?.trim().toLowerCase()),
  ownership_percentage:z.string().trim().max(40).optional(),
  user_profile_id:z.uuid().optional(),
}).strict()
export const agencyPersonValuesSchema = z
  .object({
    firstName: z.string().trim().min(1, 'First name is required').max(100),
    lastName: z.string().trim().min(1, 'Last name is required').max(100),
    phone: phoneZodField,
    contactEmail: optionalEmailZodField,
    officerRoles: z
      .array(z.string().trim().min(1).max(80))
      .max(32)
      .refine(
        (roles) => new Set(roles).size === roles.length,
        'Choose each role once'
      ),
    credential: z.enum(['', 'company_owner', 'care_coordinator']),
  })
  .strict()
export const agencyPersonSaveSchema = z
  .object({
    agencyId: z.uuid(),
    userProfileId: z.uuid().nullable(),
    keyStaffId: z.uuid().nullable(),
    values: agencyPersonValuesSchema,
    personnel: personnelDetailsSchema.optional(),
  })
  .strict()
  .refine(
    (input) => input.userProfileId || input.keyStaffId,
    'Select an existing person'
  )
export type AgencyPersonValues = z.infer<typeof agencyPersonValuesSchema>
export type AgencyPersonSaveInput = z.input<typeof agencyPersonSaveSchema>
