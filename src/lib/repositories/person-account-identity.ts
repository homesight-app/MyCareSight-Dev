import 'server-only'
import sql from '@/db'

export type AccountContactField = 'full_name' | 'phone' | 'email'

/** Call inside the authorized account mutation transaction. UUID links only. */
export async function synchronizeAccountContacts(
  userId: string,
  fields: readonly AccountContactField[],
  requiredRole?: string,
  agencyId?: string
) {
  if (!fields.length) return
  const name = fields.includes('full_name'),
    phone = fields.includes('phone'),
    email = fields.includes('email')
  const expected = await Promise.all([
    sql<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM public.agency_admins WHERE user_id=${userId}::uuid AND (${agencyId ?? null}::uuid IS NULL OR agency_id=${agencyId ?? null}::uuid)`,
    sql<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM public.care_coordinators WHERE user_id=${userId}::uuid AND (${agencyId ?? null}::uuid IS NULL OR agency_id=${agencyId ?? null}::uuid)`,
    sql<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM public.caregiver_members WHERE user_id=${userId}::uuid AND (${agencyId ?? null}::uuid IS NULL OR agency_id=${agencyId ?? null}::uuid)`,
    sql<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM public.licensing_experts WHERE user_id=${userId}::uuid AND (${agencyId ?? null}::uuid IS NULL OR agency_id=${agencyId ?? null}::uuid)`,
    sql<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM public.agency_key_staff WHERE user_profile_id=${userId}::uuid AND (${agencyId ?? null}::uuid IS NULL OR agency_id=${agencyId ?? null}::uuid)`,
  ])
  const rows = await Promise.all([
    sql<{ id: string }[]>`UPDATE public.agency_admins r SET
      contact_name=CASE WHEN ${name} THEN p.full_name ELSE r.contact_name END,
      contact_phone=CASE WHEN ${phone} THEN p.phone ELSE r.contact_phone END,
      contact_email=CASE WHEN ${email} THEN p.email ELSE r.contact_email END,updated_at=now()
      FROM public.user_profiles p WHERE p.id=${userId}::uuid AND r.user_id=p.id AND (${agencyId ?? null}::uuid IS NULL OR r.agency_id=${agencyId ?? null}::uuid) RETURNING r.id`,
    sql<{ id: string }[]>`UPDATE public.care_coordinators r SET
      first_name=CASE WHEN ${name} THEN split_part(p.full_name,' ',1) ELSE r.first_name END,
      last_name=CASE WHEN ${name} THEN CASE WHEN strpos(p.full_name,' ')>0 THEN btrim(substr(p.full_name,strpos(p.full_name,' ')+1)) ELSE 'Unknown' END ELSE r.last_name END,
      email=CASE WHEN ${email} THEN p.email ELSE r.email END,updated_at=now()
      FROM public.user_profiles p WHERE p.id=${userId}::uuid AND r.user_id=p.id AND (${agencyId ?? null}::uuid IS NULL OR r.agency_id=${agencyId ?? null}::uuid) RETURNING r.id`,
    sql<{ id: string }[]>`UPDATE public.caregiver_members r SET
      first_name=CASE WHEN ${name} THEN split_part(p.full_name,' ',1) ELSE r.first_name END,
      last_name=CASE WHEN ${name} THEN CASE WHEN strpos(p.full_name,' ')>0 THEN btrim(substr(p.full_name,strpos(p.full_name,' ')+1)) ELSE 'Unknown' END ELSE r.last_name END,
      phone=CASE WHEN ${phone} THEN p.phone ELSE r.phone END,
      email=CASE WHEN ${email} THEN p.email ELSE r.email END,updated_at=now()
      FROM public.user_profiles p WHERE p.id=${userId}::uuid AND r.user_id=p.id AND (${agencyId ?? null}::uuid IS NULL OR r.agency_id=${agencyId ?? null}::uuid) RETURNING r.id`,
    sql<{ id: string }[]>`UPDATE public.licensing_experts r SET
      first_name=CASE WHEN ${name} THEN split_part(p.full_name,' ',1) ELSE r.first_name END,
      last_name=CASE WHEN ${name} THEN CASE WHEN strpos(p.full_name,' ')>0 THEN btrim(substr(p.full_name,strpos(p.full_name,' ')+1)) ELSE 'Unknown' END ELSE r.last_name END,
      phone=CASE WHEN ${phone} THEN p.phone ELSE r.phone END,
      email=CASE WHEN ${email} THEN p.email ELSE r.email END,updated_at=now()
      FROM public.user_profiles p WHERE p.id=${userId}::uuid AND r.user_id=p.id AND (${agencyId ?? null}::uuid IS NULL OR r.agency_id=${agencyId ?? null}::uuid) RETURNING r.id`,
    sql<{ id: string }[]>`UPDATE public.agency_key_staff r SET
      full_legal_name=CASE WHEN ${name} THEN p.full_name ELSE r.full_legal_name END,
      telephone=CASE WHEN ${phone} THEN p.phone ELSE r.telephone END,
      email=CASE WHEN ${email} THEN p.email ELSE r.email END,updated_at=now()
      FROM public.user_profiles p WHERE p.id=${userId}::uuid AND r.user_profile_id=p.id AND (${agencyId ?? null}::uuid IS NULL OR r.agency_id=${agencyId ?? null}::uuid) RETURNING r.id`,
  ])
  const required = [
    'company_owner',
    'care_coordinator',
    'staff_member',
    'expert',
  ].indexOf(requiredRole ?? '')
  if (
    rows.some((records, index) => records.length !== expected[index][0]?.count)
  )
    throw new Error('Linked contact synchronization was not complete')
  if (required >= 0 && !rows[required].length)
    throw new Error('Current account contact mapping requires review')
  const tables = [
    'agency_admins',
    'care_coordinators',
    'caregiver_members',
    'licensing_experts',
    'agency_key_staff',
  ]
  const records = rows.flatMap((records, i) =>
    records.map((row) => ({ table_name: tables[i], record_id: row.id }))
  )
  if (records.length)
    await sql`INSERT INTO public.audit_log(table_name,record_id,action,performed_by_user_id,details)
    SELECT record.table_name,record.record_id,'UPDATE',nullif(current_setting('app.current_user_id',true),'')::uuid,
      ${sql.json({ operation: 'account_contact_sync', changed_fields: fields })}::jsonb
    FROM jsonb_to_recordset(${sql.json(records)}::jsonb) AS record(table_name text,record_id uuid)`
}
