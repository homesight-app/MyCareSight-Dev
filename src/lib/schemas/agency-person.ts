import { z } from 'zod'
import { phoneZodField, optionalEmailZodField } from '@/lib/validation'
import { personnelDetailsSchema } from '@/lib/schemas/personnel-details'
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
