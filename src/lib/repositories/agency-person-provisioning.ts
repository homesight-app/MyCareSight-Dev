import 'server-only'
import {randomUUID} from 'node:crypto'
import {z} from 'zod'
import sql from '@/db'
import {withAgencyStaffAccess} from './agency-staff-access'
import {agencyLoginProvisioningSchema} from '@/lib/schemas/agency-login'
import {assertPersonEmailAvailable} from './agency-person-email'
import {decryptSSN,encryptSSNWithMetadata} from '@/lib/ssn-crypto'

/** The account, role, contact link, private copy and audit commit together. */
export async function provisionAgencyPersonLogin(agencyId:string,staffId:string,role:unknown,input:unknown) {
  const values=agencyLoginProvisioningSchema.parse(input)
  const credential=z.enum(['company_owner','care_coordinator']).parse(role)
  z.uuid().parse(staffId)
  return withAgencyStaffAccess(agencyId,async actor=>{
    if(!['admin','expert','company_owner'].includes(actor.role)) throw new Error('Forbidden')
    await assertPersonEmailAvailable(agencyId,values.email,staffId)
    const sensitive=actor.role==='admin'||actor.role==='company_owner'
    const [staff]=await sql<{id:string;user_profile_id:string|null;telephone:string|null;date_of_birth:string|null;date_of_hire:string|null;
      ssn_encrypted:string|null;ssn_last4:string|null;home_address_street:string|null;home_address_city:string|null;
      home_address_state:string|null;home_address_zip:string|null}[]>`
      SELECT id,user_profile_id,telephone,CASE WHEN ${sensitive} THEN date_of_birth ELSE NULL END AS date_of_birth,date_of_hire,
        CASE WHEN ${sensitive} THEN ssn_encrypted ELSE NULL END AS ssn_encrypted,
        CASE WHEN ${sensitive} THEN ssn_last4 ELSE NULL END AS ssn_last4,
        home_address_street,home_address_city,home_address_state,home_address_zip
      FROM public.agency_key_staff WHERE id=${staffId}::uuid AND agency_id=${agencyId}::uuid AND status='active' FOR UPDATE`
    if(!staff||staff.user_profile_id) throw new Error('Agency contact is unavailable or already has system access.')
    const userId=randomUUID(),fullName=values.firstName+' '+values.lastName
    const encrypted=staff.ssn_encrypted?await encryptSSNWithMetadata(await decryptSSN(staff.ssn_encrypted,
      {agencyId,recordId:staffId,field:'key_staff_ssn'}),{agencyId,recordId:userId,field:'personnel_ssn'}):null
    // Establish the explicit UUID link before account INSERT. The DB email guard
    // permits this same person, while rejecting a second unlinked identity.
    const linked=await sql`UPDATE public.agency_key_staff SET user_profile_id=${userId}::uuid,email=${values.email},updated_at=now()
      WHERE id=${staffId}::uuid AND agency_id=${agencyId}::uuid AND user_profile_id IS NULL RETURNING id`
    if(linked.length!==1) throw new Error('Contact link was not recorded')
    await sql`INSERT INTO public.user_profiles(id,email,role,full_name,phone,password_hash,is_active,agency_id)
      VALUES(${userId}::uuid,${values.email},${credential},${fullName},${staff.telephone},NULL,true,${agencyId}::uuid)`
    if(credential==='company_owner') {
      await sql`INSERT INTO public.agency_admins(user_id,company_owner_id,agency_id,contact_name,contact_email,contact_phone,status)
        VALUES(${userId}::uuid,${userId}::uuid,${agencyId}::uuid,${fullName},${values.email},${staff.telephone},'active')`
      await sql`UPDATE public.agencies SET agency_admin_ids=ARRAY(SELECT DISTINCT u FROM
        unnest(coalesce(agency_admin_ids,'{}'::uuid[])||ARRAY[${userId}::uuid]) u),updated_at=now() WHERE id=${agencyId}::uuid`
    } else {
      await sql`INSERT INTO public.care_coordinators(user_id,agency_id,first_name,last_name,email,status)
        VALUES(${userId}::uuid,${agencyId}::uuid,${values.firstName},${values.lastName},${values.email},'active')`
    }
    if(actor.role!=='expert') await sql`INSERT INTO public.agency_personnel_private(
      agency_id,user_id,birth_date,hire_date,ssn_encrypted,ssn_last4,ssn_key_id,
      home_address_street,home_address_city,home_address_state,home_address_zip,created_by_user_id)
      VALUES(${agencyId}::uuid,${userId}::uuid,${staff.date_of_birth}::date,${staff.date_of_hire}::date,
        ${encrypted?.ciphertext??null},${staff.ssn_last4},${encrypted?.keyId??null},${staff.home_address_street},
        ${staff.home_address_city},${staff.home_address_state},${staff.home_address_zip},${actor.id}::uuid)`
    await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES(${agencyId}::uuid,'user_profiles',${userId}::uuid,'GRANT_SYSTEM_ACCESS',${actor.id}::uuid,
        ${sql.json({credential,key_staff_id:staffId})}::jsonb)`
    return {email:values.email,fullName}
  })
}
