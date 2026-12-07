import { z } from 'zod'

export const createPlaybookSchema = z.object({
  name: z.string().min(1, 'Name is required'),
  type: z.enum(['license_requirement', 'package', 'onboarding', 'compliance']),
  state: z.string().optional(),
  description: z.string().optional(),
  processingTime: z.string().optional(),
  costDisplay: z.string().optional(),
  serviceFeeDisplay: z.string().optional(),
  renewalPeriodDisplay: z.string().optional(),
  iconType: z.string().optional(),
  categoryId: z.string().optional(),
  subcategoryId: z.string().optional(),
})

export type CreatePlaybookFormData = z.infer<typeof createPlaybookSchema>

// Shared by the item editor and its server-side update boundary.
export const playbookItemSchema = z.object({
  item_type: z.enum(['step', 'document']),
  name: z.string().trim().min(1, 'Name is required'),
  description: z.string().nullable().optional(),
  instructions: z.string().nullable().optional(),
  estimated_days: z.number().int().nonnegative().nullable().optional(),
  document_type: z.string().nullable().optional(),
  phase: z.string().nullable().optional(),
  assignment: z.enum(['client', 'expert', 'both']),
  requirement_type: z.enum(['required', 'optional']),
})

export const playbookItemFormSchema = playbookItemSchema.extend({
  description: z.string(),
  instructions: z.string(),
  document_type: z.string(),
  phase: z.string(),
  estimated_days: z.string().refine(value => value === '' || /^\d+$/.test(value), 'Enter a whole number of days'),
})

export type PlaybookItemFormData = z.infer<typeof playbookItemFormSchema>
