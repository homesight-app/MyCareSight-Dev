import { z } from 'zod'
import { phoneZodField, optionalEmailZodField } from '@/lib/validation'

export const clientPersonalInfoSchema = z.object({
  first_name: z.string().trim().min(1, 'First name is required.'),
  last_name: z.string().trim(),
  gender: z.string(),
  date_of_birth: z.union([z.iso.date('Enter a valid date.'), z.literal('')]),
  phone_number: phoneZodField,
  email_address: optionalEmailZodField,
  initial_assessment_date: z.union([z.iso.date('Enter a valid date.'), z.literal('')]).optional(),
  service_start_date: z.union([z.iso.date('Enter a valid date.'), z.literal('')]).optional(),
  branchId: z.uuid('Choose a valid branch.').optional(),
})
export type ClientPersonalInfoData = z.infer<typeof clientPersonalInfoSchema>
