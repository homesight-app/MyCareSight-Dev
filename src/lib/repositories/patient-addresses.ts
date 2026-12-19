import 'server-only'
import sql, { withUserContext } from '@/db'
import { getSession } from '@/lib/auth'
import { z } from 'zod'
import { BranchError, withBranchActor } from './agency-branches'
import { assertAgencyCapability } from '@/lib/feature-access'
import { PLATFORM_OR_AGENCY_MANAGER_ROLES } from '@/lib/role-capabilities'
import { normalizeDatabaseRow } from '@/lib/database-date-contract'
import { getPatientAddresses, type PatientAddress } from '@/lib/supabase/query/patient-addresses'
import { isCompletePatientAddress, type PatientAddressData } from '@/lib/schemas/patient-address'
import type { UserRole } from '@/types/auth'

type Actor = { id: string; agencyId: string; patientId: string }

/** Lock the authorized parent before touching children, consistently for all writes. */
async function withAddressManager<T>(patientId: string, run: (actor: Actor) => Promise<T>) {
  const session = await getSession()
  if (!session || !z.uuid().safeParse(session.user.id).success) throw new BranchError('Not authenticated')
  return withUserContext(session.user.id, session.profile?.role ?? '', session.profile?.agency_id ?? null, async () => {
    const [profile] = await sql<{ id: string; role: UserRole; agency_id: string | null }[]>`
      SELECT id, role, agency_id FROM public.user_profiles WHERE id = ${session.user.id}::uuid AND is_active = true LIMIT 1`
    if (!profile || !PLATFORM_OR_AGENCY_MANAGER_ROLES.has(profile.role)) throw new BranchError('Forbidden')
    const platform = profile.role === 'admin' || profile.role === 'expert'
    if (!platform) {
      const [membership] = await sql`SELECT 1 FROM public.user_agency_roles WHERE user_id = ${profile.id}::uuid
        AND agency_id = ${profile.agency_id}::uuid AND role = ${profile.role} AND status = 'active' LIMIT 1`
      if (!profile.agency_id || !membership) throw new BranchError('Forbidden')
    }
    await sql`SELECT set_config('app.current_user_role', ${profile.role}, true),
      set_config('app.current_agency_id', ${profile.agency_id ?? ''}, true)`
    const [patient] = await sql<{ agency_id: string }[]>`SELECT agency_id FROM public.patients
      WHERE id = ${patientId}::uuid AND (${platform} OR agency_id = ${profile.agency_id}::uuid) FOR UPDATE`
    if (!patient) throw new BranchError('Client not found or not authorized.')
    if (!platform) await assertAgencyCapability(patient.agency_id, 'client_management')
    return run({ id: profile.id, agencyId: patient.agency_id, patientId })
  })
}

async function audit(actor: Actor, addressId: string, action: 'INSERT' | 'UPDATE' | 'DELETE', operation: string) {
  await sql`INSERT INTO public.audit_log(agency_id, patient_id, table_name, record_id, action, performed_by_user_id, details)
    VALUES (${actor.agencyId}::uuid, ${actor.patientId}::uuid, 'patient_addresses', ${addressId}::uuid,
      ${action}, ${actor.id}::uuid, ${JSON.stringify({ operation })}::jsonb)`
}

async function demoteOthers(actor: Actor, except: string | null) {
  // Audit every changed address without loading its contents or a child collection.
  await sql`WITH demoted AS (
    UPDATE public.patient_addresses SET is_primary = false, updated_at = now()
    WHERE patient_id = ${actor.patientId}::uuid AND agency_id = ${actor.agencyId}::uuid AND is_primary
      AND (${except}::uuid IS NULL OR id <> ${except}::uuid) RETURNING id
  ) INSERT INTO public.audit_log(agency_id, patient_id, table_name, record_id, action, performed_by_user_id, details)
    SELECT ${actor.agencyId}::uuid, ${actor.patientId}::uuid, 'patient_addresses', id, 'UPDATE', ${actor.id}::uuid,
      '{"operation":"demote_primary_address"}'::jsonb FROM demoted`
}

async function target(actor: Actor, addressId: string) {
  const [address] = await sql<PatientAddress[]>`SELECT id, patient_id, agency_id, label, street_address, city, state, zip_code,
    is_primary, created_at, updated_at FROM public.patient_addresses
    WHERE id = ${addressId}::uuid AND patient_id = ${actor.patientId}::uuid AND agency_id = ${actor.agencyId}::uuid FOR UPDATE`
  if (!address) throw new BranchError('Address not found or not authorized.')
  return address
}

const normalize = (address: PatientAddress) => normalizeDatabaseRow(address, { timestamps: ['created_at', 'updated_at'] })

/** Retry the address section without reloading the rest of the client detail. */
export function readPatientAddressesForAgency(patientId: string) {
  return withBranchActor(false,async actor=>{
    await assertAgencyCapability(actor.agencyId,'client_management')
    const [patient]=await sql`SELECT id FROM public.patients WHERE id=${patientId}::uuid AND agency_id=${actor.agencyId}::uuid`
    if (!patient) throw new BranchError('Client not found or not authorized.')
    const result=await getPatientAddresses(patientId)
    if (result.error || !result.data) throw new Error('Unable to load addresses')
    await sql`INSERT INTO public.audit_log(agency_id,patient_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES(${actor.agencyId}::uuid,${patientId}::uuid,'patient_addresses',${patientId}::uuid,'READ',${actor.id}::uuid,
        ${JSON.stringify({operation:'read_patient_addresses',count:result.data.length})}::jsonb)`
    return result.data.map(normalize)
  },false)
}

export function createPatientAddress(patientId: string, data: PatientAddressData, expectedAgencyId?: string) {
  return withAddressManager(patientId, async actor => {
    if (expectedAgencyId !== undefined && expectedAgencyId !== actor.agencyId) throw new BranchError('Client not found or not authorized.')
    const [existing] = await sql<{ any: boolean }[]>`SELECT EXISTS (
      SELECT 1 FROM public.patient_addresses WHERE patient_id = ${patientId}::uuid AND agency_id = ${actor.agencyId}::uuid AND is_primary
    ) AS any`
    const primary = data.is_primary || !existing.any
    if (primary) await demoteOthers(actor, null)
    const [saved] = await sql<PatientAddress[]>`INSERT INTO public.patient_addresses
      (patient_id, agency_id, label, street_address, city, state, zip_code, is_primary)
      VALUES (${patientId}::uuid, ${actor.agencyId}::uuid, ${data.label}, ${data.street_address}, ${data.city},
        ${data.state}, ${data.zip_code}, ${primary}) RETURNING *`
    if (!saved) throw new Error('Address not saved')
    await audit(actor, saved.id, 'INSERT', 'create_patient_address')
    return normalize(saved)
  })
}

export function updatePatientAddress(patientId: string, addressId: string, data: Partial<PatientAddressData>) {
  return withAddressManager(patientId, async actor => {
    const current = await target(actor, addressId)
    if (current.is_primary && data.is_primary === false) throw new BranchError('Choose another primary address first.')
    if (data.is_primary && !isCompletePatientAddress({...current,...data})) {
      throw new BranchError('Complete the address before setting it as primary.')
    }
    if (data.is_primary) await demoteOthers(actor, addressId)
    const [saved] = await sql<PatientAddress[]>`UPDATE public.patient_addresses
      SET label = ${data.label ?? current.label}, street_address = ${data.street_address ?? current.street_address},
        city = ${data.city ?? current.city}, state = ${data.state ?? current.state}, zip_code = ${data.zip_code ?? current.zip_code},
        is_primary = ${data.is_primary ?? current.is_primary}, updated_at = now()
      WHERE id = ${addressId}::uuid AND patient_id = ${patientId}::uuid AND agency_id = ${actor.agencyId}::uuid RETURNING *`
    if (!saved) throw new Error('Address not saved')
    await audit(actor, saved.id, 'UPDATE', 'update_patient_address')
    return normalize(saved)
  })
}

export function deletePatientAddress(patientId: string, addressId: string) {
  return withAddressManager(patientId, async actor => {
    const address = await target(actor, addressId)
    const [others] = await sql<{ any: boolean }[]>`SELECT EXISTS (SELECT 1 FROM public.patient_addresses
      WHERE patient_id = ${patientId}::uuid AND agency_id = ${actor.agencyId}::uuid AND id <> ${addressId}::uuid) AS any`
    if (!others.any) throw new BranchError('Cannot delete the only address. Add another address first.')
    if (address.is_primary) throw new BranchError('Cannot delete the primary address. Set another address as primary first.')
    const removed = await sql`DELETE FROM public.patient_addresses
      WHERE id = ${addressId}::uuid AND patient_id = ${patientId}::uuid AND agency_id = ${actor.agencyId}::uuid RETURNING id`
    if (removed.length !== 1) throw new Error('Address not deleted')
    await audit(actor, addressId, 'DELETE', 'delete_patient_address')
  })
}

export function promotePatientAddress(patientId: string, addressId: string) {
  return updatePatientAddress(patientId, addressId, { is_primary: true })
}
