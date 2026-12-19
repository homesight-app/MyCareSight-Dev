import 'server-only'

import sql from '@/db'
import { z } from 'zod'
import type { FinancialReadActor } from '@/lib/repositories/visit-financial-reads'
import { resolveVisitTimezoneFromZip } from '@/lib/visit-location-timezone'
import { isCompletePatientAddress, type PatientAddressData } from '@/lib/schemas/patient-address'

export type TaskAssignmentMode = 'fixed' | 'care_plan' | 'selected_care_plan'
export type RecurringTaskPreview = { date: string; codes: string[] }
export type ManagedVisitSchedule = {
  id: string
  visit_date: string
  scheduled_start_time: string | null
  scheduled_end_time: string | null
  scheduled_end_date: string | null
  service_type: string | null
  care_plan_managed_tasks: boolean
}

const previewSchema = z.object({
  patientId: z.uuid(), contractId: z.uuid(), addressId: z.uuid(),
  dates: z.array(z.iso.date()).min(1).max(7),
  startTime: z.string().regex(/^\d{2}:\d{2}$/), endTime: z.string().regex(/^\d{2}:\d{2}$/),
  endOffset: z.number().int().min(0).max(7).optional(),
})

export async function previewRecurringCarePlan(actor: FinancialReadActor, input: unknown): Promise<{ data: RecurringTaskPreview[] } | { error: string }> {
  const parsed = previewSchema.safeParse(input)
  if (!parsed.success) return { error: 'Select a contract, address, visit times and recurrence first.' }
  const { patientId, contractId, addressId, dates, startTime, endTime, endOffset } = parsed.data
  try {
    const [scope] = await sql<(PatientAddressData & {service_type:string})[]>`
        SELECT address.label,address.street_address,address.city,address.state,address.zip_code,address.is_primary,contract.service_type FROM public.patients patient
        JOIN public.patient_addresses address ON address.patient_id=patient.id AND address.agency_id=patient.agency_id
        JOIN public.patient_service_contracts contract ON contract.patient_id=patient.id AND contract.agency_id=patient.agency_id
        WHERE patient.id=${patientId}::uuid AND patient.agency_id=${actor.agencyId}::uuid
          AND address.id=${addressId}::uuid AND contract.id=${contractId}::uuid AND contract.contract_type<>'weekly_hours'
    `
    if (!scope) return { error: 'Visit address or contract could not be found.' }
    if (!isCompletePatientAddress(scope)) return { error:'Select a complete visit location to preview tasks.' }
    const timezone = resolveVisitTimezoneFromZip(scope.zip_code)
    if (!timezone) return { error: 'Select a visit address with a supported time zone.' }
    const storageTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone
    const rows = await sql<RecurringTaskPreview[]>`
        SELECT day::text AS date,public.resolve_recurring_care_tasks(${actor.agencyId}::uuid,${patientId}::uuid,
          ${scope.service_type},day,${startTime}::time,${endTime}::time,
          greatest(${endOffset ?? 0},CASE WHEN ${endTime}::time<${startTime}::time THEN 1 ELSE 0 END),${storageTimezone},NULL) AS codes
        FROM unnest(${dates}::date[]) AS preview(day) ORDER BY day
    `
    await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
        VALUES(${actor.agencyId}::uuid,'patient_care_plan_tasks',${patientId}::uuid,'READ',${actor.id}::uuid,
          ${JSON.stringify({ operation: 'preview_recurring_care_plan_tasks', count: rows.length })}::jsonb)`
    // A selected subset can fit the per-visit limit even if the full plan exceeds it.
    return { data: rows }
  } catch {
    return { error: 'Unable to preview the care plan. Try again.' }
  }
}

/** All dates are distinct occurrences in one patient-locked recurring creation. */
export async function assignInitialRecurringCareTasks(input: {
  agencyId: string; patientId: string; serviceType: string; visitIds: string[];
  startTime: string; endTime: string; endOffset: number; selectedTasks?: string[];
}): Promise<Map<string, string[]>> {
  const storageTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const rows = await sql<{ id: string; codes: string[] }[]>`
    WITH resolved AS MATERIALIZED (
      SELECT visit.id,public.restrict_recurring_care_tasks(public.resolve_recurring_care_tasks(${input.agencyId}::uuid,${input.patientId}::uuid,
        ${input.serviceType},visit.series_occurrence_date,${input.startTime}::time,${input.endTime}::time,
        ${input.endOffset},${storageTimezone},visit.id),${input.selectedTasks ?? null}::text[]) AS codes
      FROM public.scheduled_visits visit WHERE visit.agency_id=${input.agencyId}::uuid
        AND visit.patient_id=${input.patientId}::uuid AND visit.id=ANY(${input.visitIds}::uuid[])
    ), inserted AS (
      INSERT INTO public.scheduled_visit_tasks(agency_id,scheduled_visit_id,legacy_task_code,sort_order)
      SELECT ${input.agencyId}::uuid,resolved.id,task.code,(task.ordinal-1)::integer
      FROM resolved CROSS JOIN LATERAL unnest(resolved.codes) WITH ORDINALITY task(code,ordinal)
      RETURNING id
    )
    SELECT id,codes FROM resolved
  `
  if (rows.length !== input.visitIds.length || rows.some(row => row.codes.length > 100)) {
    throw new Error('Unable to assign recurring care tasks within the supported checklist size.')
  }
  return new Map(rows.map(row => [row.id, row.codes]))
}

/** Explicitly refresh only unstarted visits without recorded task or time evidence.
 * Existing single-visit overrides remain excluded unless converting a fixed series.
 */
export async function refreshScheduledCarePlanTasks(input: {
  agencyId: string; patientId: string; visitIds: string[]; converting: boolean;
  startTime?: string | null; endTime?: string | null; endOffset?: number;
}): Promise<{ refreshed: number; skipped: number }> {
  if (!input.visitIds.length) return { refreshed: 0, skipped: 0 }
  const storageTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const rows = await sql<{ id: string; codes: string[]; previous: string[] }[]>`
    WITH eligible AS MATERIALIZED (
      SELECT visit.id,visit.agency_id,visit.patient_id,coalesce(visit.service_type,'non_skilled') AS service,
        visit.visit_date+visit.scheduled_start_time AS starts_at,
        local_times.starts::date AS care_day, series.selected_care_plan_tasks,
        coalesce(${input.startTime ?? null}::time,local_times.starts::time) AS start_time,
        coalesce(${input.endTime ?? null}::time,local_times.ends::time) AS end_time,
        coalesce(${input.endOffset ?? null}::integer,greatest(0,local_times.ends::date-local_times.starts::date)) AS end_offset
      FROM public.scheduled_visits visit
      LEFT JOIN public.visit_series series ON series.id=visit.visit_series_id AND series.agency_id=visit.agency_id AND series.patient_id=visit.patient_id
      CROSS JOIN LATERAL (SELECT
        ((visit.visit_date+visit.scheduled_start_time) AT TIME ZONE 'UTC' AT TIME ZONE ${storageTimezone}) AS starts,
        ((coalesce(visit.scheduled_end_date,visit.visit_date)+visit.scheduled_end_time)
          AT TIME ZONE 'UTC' AT TIME ZONE ${storageTimezone}) AS ends) local_times
      WHERE visit.agency_id=${input.agencyId}::uuid AND visit.patient_id=${input.patientId}::uuid
        AND visit.id=ANY(${input.visitIds}::uuid[]) AND visit.status IN ('scheduled','unassigned','on_hold')
        AND (${input.converting} OR visit.care_plan_managed_tasks)
        AND visit.scheduled_start_time IS NOT NULL AND visit.scheduled_end_time IS NOT NULL AND visit.visit_timezone IS NOT NULL
        AND ((visit.visit_date+visit.scheduled_start_time) AT TIME ZONE 'UTC')>now()
        AND NOT EXISTS (SELECT 1 FROM public.visit_time_entries entry WHERE entry.agency_id=visit.agency_id AND entry.scheduled_visit_id=visit.id)
        AND NOT EXISTS (SELECT 1 FROM public.scheduled_visit_tasks task
          WHERE task.agency_id=visit.agency_id AND task.scheduled_visit_id=visit.id
            AND (task.completed_at IS NOT NULL OR nullif(btrim(task.notes),'') IS NOT NULL OR task.task_id IS NOT NULL
              OR EXISTS (SELECT 1 FROM public.visit_task_documentation doc WHERE doc.scheduled_visit_task_id=task.id AND doc.agency_id=task.agency_id)))
    ), grouped AS (
      SELECT eligible.*,array_agg(id) OVER(PARTITION BY care_day) AS replaced_ids FROM eligible
    ), assigned AS (
      SELECT grouped.id,task.code,task.ordinal,
        row_number() OVER(PARTITION BY grouped.care_day,task.code ORDER BY grouped.starts_at,grouped.id) AS priority
      FROM grouped CROSS JOIN LATERAL unnest(public.restrict_recurring_care_tasks(public.resolve_recurring_care_tasks(grouped.agency_id,grouped.patient_id,
        grouped.service,grouped.care_day,grouped.start_time,grouped.end_time,grouped.end_offset,
        ${storageTimezone},grouped.id,grouped.replaced_ids),grouped.selected_care_plan_tasks)) WITH ORDINALITY task(code,ordinal)
    )
    SELECT eligible.id,
      ARRAY(SELECT assigned.code FROM assigned WHERE assigned.id=eligible.id AND assigned.priority=1 ORDER BY assigned.ordinal) AS codes,
      ARRAY(SELECT task.legacy_task_code FROM public.scheduled_visit_tasks task WHERE task.scheduled_visit_id=eligible.id
        AND task.agency_id=eligible.agency_id ORDER BY task.sort_order,task.id) AS previous
    FROM eligible ORDER BY eligible.starts_at,eligible.id
  `
  if (rows.some(row => row.codes.length > 100)) throw new Error('One or more care plan checklists exceed 100 tasks.')
  const changed = rows.filter(row => JSON.stringify(row.codes) !== JSON.stringify(row.previous))
  if (changed.length) {
    await sql`DELETE FROM public.scheduled_visit_tasks WHERE agency_id=${input.agencyId}::uuid
      AND scheduled_visit_id=ANY(${changed.map(row => row.id)}::uuid[])`
    const entries = changed.flatMap(row => row.codes.map((code, sort_order) => ({
      agency_id: input.agencyId, scheduled_visit_id: row.id, legacy_task_code: code, sort_order,
    })))
    if (entries.length) await sql`INSERT INTO public.scheduled_visit_tasks(agency_id,scheduled_visit_id,legacy_task_code,sort_order)
      SELECT entry.agency_id,entry.scheduled_visit_id,entry.legacy_task_code,entry.sort_order
      FROM jsonb_to_recordset(${JSON.stringify(entries)}::jsonb)
        AS entry(agency_id uuid,scheduled_visit_id uuid,legacy_task_code text,sort_order integer)`
  }
  if (rows.length && input.converting) await sql`UPDATE public.scheduled_visits SET care_plan_managed_tasks=true
    WHERE agency_id=${input.agencyId}::uuid AND id=ANY(${rows.map(row => row.id)}::uuid[])`
  return { refreshed: rows.length, skipped: input.visitIds.length - rows.length }
}

/** A deliberate date/time or service change also changes which care-plan tasks
 * are due. The original snapshot ensures unrelated detail edits do not refresh tasks.
 */
export async function refreshMovedManagedCarePlanTasks(input: {
  agencyId: string; patientId: string; previous: ManagedVisitSchedule[];
}): Promise<{ refreshed: number; skipped: number } | undefined> {
  const candidates = input.previous.filter(visit => visit.care_plan_managed_tasks)
  if (!candidates.length) return undefined
  const moved = await sql<{ id: string }[]>`
    SELECT visit.id FROM public.scheduled_visits visit
    JOIN jsonb_to_recordset(${JSON.stringify(candidates)}::jsonb) AS previous(
      id uuid,visit_date date,scheduled_start_time time,scheduled_end_time time,scheduled_end_date date,service_type text
    ) ON previous.id=visit.id
    JOIN public.visit_series series ON series.id=visit.visit_series_id AND series.agency_id=visit.agency_id
      AND series.patient_id=visit.patient_id
    WHERE visit.agency_id=${input.agencyId}::uuid AND visit.patient_id=${input.patientId}::uuid
      AND visit.care_plan_managed_tasks AND series.task_assignment_mode IN ('care_plan','selected_care_plan') AND series.status='active'
      AND (visit.visit_date,visit.scheduled_start_time,visit.scheduled_end_time,
        coalesce(visit.scheduled_end_date,visit.visit_date),coalesce(visit.service_type,'non_skilled'))
        IS DISTINCT FROM (previous.visit_date,previous.scheduled_start_time,previous.scheduled_end_time,
        coalesce(previous.scheduled_end_date,previous.visit_date),coalesce(previous.service_type,'non_skilled'))
  `
  if (!moved.length) return undefined
  return refreshScheduledCarePlanTasks({agencyId:input.agencyId,patientId:input.patientId,
    visitIds:moved.map(visit=>visit.id),converting:false})
}
