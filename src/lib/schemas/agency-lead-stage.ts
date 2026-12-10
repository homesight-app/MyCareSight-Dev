import { z } from 'zod'

export const agencyStageLabelSchema = z.string().trim().min(1, 'Label is required').max(120, 'Use 120 characters or fewer')
export const agencyStageRenameSchema = z.object({ label: agencyStageLabelSchema })
const color = z.enum([
  'bg-gray-100 text-gray-600', 'bg-blue-100 text-blue-700',
  'bg-indigo-100 text-indigo-700', 'bg-cyan-100 text-cyan-700',
  'bg-yellow-100 text-yellow-700', 'bg-orange-100 text-orange-700',
  'bg-purple-100 text-purple-700', 'bg-green-100 text-green-700',
])

export const createAgencyStageSchema = z.object({ label: agencyStageLabelSchema, color }).strict()
export const updateAgencyStageSchema = z.object({
  label: agencyStageLabelSchema.optional(), color: color.optional(),
  sort_order: z.number().int().nonnegative().max(2147483647).optional(),
}).strict().refine(value => Object.keys(value).length > 0, 'Choose a field to update')
export const agencyStageOrderSchema = z.array(z.uuid()).min(1)
  .refine(ids => new Set(ids).size === ids.length, 'Choose each stage once')
