import { z } from 'zod'
import { US_STATES } from '@/lib/constants'
import { optionalEmailZodField, phoneZodField } from '@/lib/validation'

const optionalText = z.string().trim().optional()

/** Minimal client intake; unknown values stay blank instead of inventing patient information. */
export const careRecipientCreateSchema = z.object({
  first_name: z.string().trim().min(1, 'First name is required.').max(100),
  last_name: z.string().trim().min(1, 'Last name is required.').max(100),
  date_of_birth: z.union([z.iso.date('Enter a valid date.'), z.literal('')]).optional(),
  street_address: optionalText,
  city: optionalText,
  state: optionalText.refine(value => !value || US_STATES.includes(value), 'Select a valid state.'),
  zip_code: optionalText,
  phone_number: phoneZodField,
  email_address: optionalEmailZodField,
  emergency_contact_name: optionalText,
  emergency_phone: phoneZodField,
  primary_diagnosis: optionalText,
  current_medications: optionalText,
  allergies: optionalText,
  gender: z.enum(['', 'Male', 'Female', 'Other', 'Prefer not to say']).optional(),
  class: z.enum(['', 'Private Pay', 'Medicare', 'Medicaid', 'Other']).optional(),
})

export type CareRecipientCreateData = z.infer<typeof careRecipientCreateSchema>

export const careRecipientDefaults: CareRecipientCreateData = {
  first_name: '', last_name: '', date_of_birth: '', street_address: '', city: '', state: '',
  zip_code: '', phone_number: '', email_address: '', emergency_contact_name: '', emergency_phone: '',
  primary_diagnosis: '', current_medications: '', allergies: '', gender: '', class: '',
}
