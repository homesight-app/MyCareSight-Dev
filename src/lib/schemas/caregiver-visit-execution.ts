import { z } from 'zod'
import { visitLocationExceptionReasons } from '@/lib/visit-location-exceptions'

export const caregiverClockSchema = z.object({
  visitId: z.uuid(),
  latitude: z.number().finite().min(-90).max(90).nullable(),
  longitude: z.number().finite().min(-180).max(180).nullable(),
  locationException: z.enum(visitLocationExceptionReasons).nullish(),
}).strict().refine(value => (value.latitude === null) === (value.longitude === null), {
  message: 'Latitude and longitude must be provided together.',
}).refine(value => (value.latitude === null) === Boolean(value.locationException), {
  message: 'Provide your location or confirm a reason for recording time without it.',
})

export const caregiverTaskCompletionSchema = z.object({
  visitId: z.uuid(),
  scheduledVisitTaskId: z.uuid(),
  completed: z.boolean(),
}).strict()

export const caregiverVisitNotesSchema = z.object({
  visitId: z.uuid(),
  notes: z.string().trim().max(9000, 'Visit notes are too long'),
}).strict()

