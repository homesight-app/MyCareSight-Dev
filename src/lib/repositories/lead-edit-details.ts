import 'server-only'
import sql from '@/db'
import { LEAD_STAGES } from '@/lib/constants/lead-configs'
import type { PatientLeadDetailsFormData } from '@/lib/schemas/patient-lead'
import { normalizeDatabaseRow } from '@/lib/database-date-contract'

// These helpers run inside the caller's authorized transaction.
export async function validateLeadStage(leadType: 'agency' | 'patient', agencyId: string | null, stage: string) {
  const valid = leadType === 'patient'
    ? (await sql`SELECT key FROM public.agency_lead_stages
        WHERE agency_id = ${agencyId}::uuid AND key = ${stage} LIMIT 1 FOR KEY SHARE`).length === 1
    : LEAD_STAGES.some(option => option.key === stage)
  if (!valid) throw new Error('INVALID_STAGE')
}

export async function saveLeadContactDetails(leadId: string, agencyId: string | null, actorId: string, details: PatientLeadDetailsFormData) {
  const [saved] = await sql<{ id: string }[]>`
    INSERT INTO public.patient_lead_details
      (lead_id, poc_name, poc_phone, poc_relationship, poc_email, start_date, updated_at)
    VALUES (${leadId}::uuid, ${details.pocName || null}, ${details.pocPhone || null},
      ${details.pocRelationship || null}, ${details.pocEmail || null}, ${details.startDate || null}::date, clock_timestamp())
    ON CONFLICT (lead_id) DO UPDATE SET
      poc_name = EXCLUDED.poc_name, poc_phone = EXCLUDED.poc_phone,
      poc_relationship = EXCLUDED.poc_relationship, poc_email = EXCLUDED.poc_email,
      start_date = EXCLUDED.start_date, updated_at = clock_timestamp()
    RETURNING id
  `
  if (!saved) throw new Error('DETAILS_NOT_SAVED')
  await sql`INSERT INTO public.audit_log(agency_id, table_name, record_id, action, performed_by_user_id, details)
    VALUES (${agencyId}::uuid, 'patient_lead_details', ${saved.id}::uuid, 'UPSERT',
      ${actorId}::uuid, '{"operation":"update_lead_contact_details"}'::jsonb)`
}

export async function readLeadEditDetails(leadId: string, agencyId: string | null, actorId: string) {
  const [details] = await sql<{
    poc_name: string | null; poc_phone: string | null; poc_relationship: string | null;
    poc_email: string | null; start_date: string | null;
  }[]>`SELECT poc_name, poc_phone, poc_relationship, poc_email, start_date
    FROM public.patient_lead_details WHERE lead_id = ${leadId}::uuid LIMIT 1`
  await sql`INSERT INTO public.audit_log(agency_id, table_name, record_id, action, performed_by_user_id, details)
    VALUES (${agencyId}::uuid, 'leads', ${leadId}::uuid, 'READ', ${actorId}::uuid,
      '{"operation":"read_lead_edit_details"}'::jsonb)`
  return details ? { ...normalizeDatabaseRow(details, { dates: ['start_date'] }), lead_id: leadId } : null
}
