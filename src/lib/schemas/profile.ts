import { z } from 'zod'
import { normalizeUSState, US_STATES } from '@/lib/constants'
import { usStateField } from '@/lib/schemas/us-state'
import { emailZodField, phoneZodField } from '@/lib/validation'

export const profileSchema = z.object({
  fullName: z.string().min(2, 'Full name must be at least 2 characters'),
  email: emailZodField,
  role: z.enum([
    'company_owner',
    'staff_member',
    'care_coordinator',
    'admin',
    'expert',
  ]),
})

export type ProfileFormData = z.infer<typeof profileSchema>

export const personalInfoSchema = z.object({
  firstName: z.string().min(1, 'First name is required'),
  lastName: z.string().min(1, 'Last name is required'),
  phone: phoneZodField,
})

export type PersonalInfoFormData = z.infer<typeof personalInfoSchema>

export const personalProfileUpdateSchema = z
  .object({
    fullName: z.string().trim().min(2).max(200),
    phone: phoneZodField.nullable(),
  })
  .strict()

export const companyDetailsSchema = z
  .object({
    companyName: z.string().trim().min(1, 'Company name is required'),
    businessType: z.string().trim().min(1, 'Business type is required'),
    taxId: z.string().trim().min(1, 'Tax ID / EIN is required'),
    primaryLicenseNumber: z
      .string()
      .trim()
      .min(1, 'Primary license number is required'),
    website: z
      .string()
      .url('Please enter a valid URL')
      .optional()
      .or(z.literal('')),
    physicalStreetAddress: z
      .string()
      .trim()
      .min(1, 'Street address is required'),
    physicalCity: z.string().trim().min(1, 'City is required'),
    physicalState: usStateField.refine(
      (value) => value !== '',
      'State is required'
    ),
    physicalZipCode: z.string().trim().min(1, 'ZIP code is required'),
    sameAsPhysical: z.boolean().default(true),
    mailingStreetAddress: z.string().optional(),
    mailingCity: z.string().optional(),
    mailingState: z.string().trim().transform(normalizeUSState).optional(),
    mailingZipCode: z.string().optional(),
  })
  .refine(
    (data) => {
      if (!data.sameAsPhysical) {
        return (
          data.mailingStreetAddress &&
          data.mailingCity &&
          data.mailingState &&
          data.mailingZipCode
        )
      }
      return true
    },
    {
      message:
        'Mailing address fields are required when not same as physical address',
      path: ['mailingStreetAddress'],
    }
  )
  .superRefine((data, ctx) => {
    if (
      !data.sameAsPhysical &&
      data.mailingState &&
      !US_STATES.includes(data.mailingState)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['mailingState'],
        message: 'Select a valid state',
      })
    }
  })

export type CompanyDetailsFormInput = z.input<typeof companyDetailsSchema>
export type CompanyDetailsFormOutput = z.output<typeof companyDetailsSchema>
