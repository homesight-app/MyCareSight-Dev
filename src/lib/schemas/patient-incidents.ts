import { z } from 'zod'
export const incidentReportDetailsSchema = z.object({
  incident_date: z.iso.date('Incident date is required.'),
  reporting_date: z.iso.date('Reporting date is required.'),
  primary_contact_person: z.string().trim().min(1, 'Primary contact person is required.'),
  description: z.string().trim().min(1, 'Description of incident is required.'),
})
export const incidentReportFormSchema = incidentReportDetailsSchema.extend({
  fileSelected: z.boolean().refine(Boolean, 'Please attach the incident report file.'),
})
export type IncidentReportFormValues = z.infer<typeof incidentReportFormSchema>
export const createPatientIncidentSchema = incidentReportDetailsSchema
  .extend({ patient_id: z.uuid() })
  .strict()
