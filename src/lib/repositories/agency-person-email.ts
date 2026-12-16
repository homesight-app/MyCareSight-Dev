import 'server-only'
import sql from '@/db'

export const DUPLICATE_PERSON_EMAIL = 'A person with this email already exists in this agency. Edit the existing person instead.'

export function personEmailConflict(error: unknown): boolean {
  const value=error as {code?:string;message?:string;constraint_name?:string}
  return value?.message===DUPLICATE_PERSON_EMAIL || value?.message==='PERSON_EMAIL_ALREADY_EXISTS'
    || (value?.code==='23505' && ['agency_person_active_email_unique','agency_person_active_account_unique'].includes(value.constraint_name??''))
}

/** Caller must already hold verified agency authorization and an actor transaction. */
export async function assertPersonEmailAvailable(agencyId:string,email:string|null|undefined,exceptStaffId?:string|null,linkedUserId?:string|null) {
  const normalized=email?.trim().toLowerCase()
  if(!normalized) return
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${agencyId}::text||':person-email:'||${normalized},0))`
  const [duplicate]=await sql`SELECT 1 FROM public.agency_key_staff WHERE agency_id=${agencyId}::uuid AND status='active'
      AND lower(btrim(email))=${normalized} AND id IS DISTINCT FROM ${exceptStaffId??null}::uuid
    UNION ALL SELECT 1 FROM public.user_profiles WHERE agency_id=${agencyId}::uuid
      AND lower(btrim(email))=${normalized} AND id IS DISTINCT FROM ${linkedUserId??null}::uuid LIMIT 1`
  if(duplicate) throw new Error(DUPLICATE_PERSON_EMAIL)
}
