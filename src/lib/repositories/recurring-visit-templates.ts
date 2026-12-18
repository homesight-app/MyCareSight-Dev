import 'server-only'

import sql from '@/db'

type Series = { id: string; agencyId: string; patientId: string }
type PlannedVisit = {
  start_time?: string | null
  end_time?: string | null
  caregiver_id?: string | null
  patient_address_id?: string | null
  notes?: string | null
  description?: string | null
  type?: string | null
  mileage_miles?: number | null
  adl_codes?: string[]
}

export async function writeRecurringVisitTemplate(
  series: Series, effectiveFrom: string, weekday: number, visit: PlannedVisit, endDayOffset: number, visitTimezone: string | null
) {
  if (!visit.start_time || !visit.end_time || !visit.patient_address_id || !visitTimezone) return
  const storageTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  await sql`INSERT INTO public.visit_series_refill_templates
    (agency_id,patient_id,series_id,effective_from,weekday,start_time,end_time,end_day_offset,storage_timezone,
     visit_timezone,patient_address_id,caregiver_member_id,description,notes,visit_type,mileage_miles,task_codes)
    VALUES (${series.agencyId}::uuid,${series.patientId}::uuid,${series.id}::uuid,${effectiveFrom}::date,${weekday},
      ${visit.start_time}::time,${visit.end_time}::time,${endDayOffset},${storageTimezone},${visitTimezone},
      ${visit.patient_address_id ?? null}::uuid,${visit.caregiver_id ?? null}::uuid,${visit.description ?? null},
      ${visit.notes ?? null},${visit.type ?? null},${visit.mileage_miles ?? null},${visit.adl_codes ?? []}::text[])
    ON CONFLICT(series_id,effective_from,weekday) DO UPDATE SET
      start_time=EXCLUDED.start_time,end_time=EXCLUDED.end_time,end_day_offset=EXCLUDED.end_day_offset,
      storage_timezone=EXCLUDED.storage_timezone,visit_timezone=EXCLUDED.visit_timezone,
      patient_address_id=EXCLUDED.patient_address_id,caregiver_member_id=EXCLUDED.caregiver_member_id,
      description=EXCLUDED.description,notes=EXCLUDED.notes,visit_type=EXCLUDED.visit_type,
      mileage_miles=EXCLUDED.mileage_miles,task_codes=EXCLUDED.task_codes`
}
