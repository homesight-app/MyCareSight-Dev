import { z } from 'zod'
import { usStateField } from './us-state'

export const patientAddressSchema = z.object({
  label: z.string().trim().min(1, 'Label is required.').max(80),
  street_address: z.string().trim().min(1, 'Street address is required.').max(500),
  city: z.string().trim().min(1, 'City is required.').max(120),
  state: usStateField.refine(value => !!value, 'State is required.'),
  zip_code: z.string().trim().min(1, 'ZIP code is required.').max(20),
  is_primary: z.boolean(),
}).strict()

// Previous application clients send a duplicate parent ID on create. Accept it
// only when it matches the independently authorized parent; never persist it.
export const patientAddressCreateSchema = patientAddressSchema.extend({
  patient_id: z.uuid().optional(), agency_id: z.uuid().optional(),
}).strict()
export const patientAddressUpdateSchema = patientAddressSchema.partial().strict()
  .refine(value => Object.values(value).some(item => item !== undefined), 'Choose a field to update.')
export type PatientAddressData = z.infer<typeof patientAddressSchema>

/** Saved addresses may predate the required address fields. */
export function isCompletePatientAddress(address: unknown): boolean {
  return patientAddressSchema.strip().safeParse(address).success
}
