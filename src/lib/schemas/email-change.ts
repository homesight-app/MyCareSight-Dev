import { z } from 'zod'
import { emailZodField } from '@/lib/validation'

export const emailChangeRequestSchema = z
  .object({
    userId: z.uuid(),
    email: z.string().trim().toLowerCase().max(254).pipe(emailZodField),
    currentPassword: z.string().min(1, 'Enter your current password.').max(256),
  })
  .strict()
export const emailChangeConfirmationSchema = z
  .object({
    token: z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid confirmation link.'),
  })
  .strict()
export type EmailChangeRequestInput = z.infer<typeof emailChangeRequestSchema>

export const managedUserProfileSchema = z
  .object({
    fullName: z.string().trim().min(2).max(200).optional(),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .pipe(emailZodField)
      .optional(),
    role: z
      .enum([
        'admin',
        'company_owner',
        'care_coordinator',
        'staff_member',
        'expert',
      ])
      .optional(),
    agencyId: z.uuid().nullable().optional(),
  })
  .strict()
export const managedUserEditorSchema = managedUserProfileSchema
  .omit({ email: true })
  .required()
