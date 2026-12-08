import { z } from 'zod'
import { commitPatientDocumentSchema } from './patient-documents'
export const clientDocumentListSchema = z
  .object({
    patientId: z.uuid(),
    contractId: z.uuid().optional(),
    page: z.number().int().min(0).max(100000).default(0),
    search: z.string().trim().max(200).default(''),
    source: z.enum(['all', 'client', 'lead', 'incident', 'contract']).default('all'),
    type: z.string().max(100).default('all'),
    sort: z.enum(['name', 'source', 'type', 'uploaded']).default('uploaded'),
    dir: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict()
export type ClientDocumentListInput = z.infer<typeof clientDocumentListSchema>
export const commitClientDocumentSchema = commitPatientDocumentSchema
  .extend({ contractId: z.uuid().optional(), incidentId: z.uuid().optional() })
  .refine((p) => !(p.contractId && p.incidentId), 'Choose one document source')
