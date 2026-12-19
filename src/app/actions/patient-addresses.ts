'use server'

import { revalidatePath, revalidateTag } from 'next/cache'
import { z } from 'zod'
import { BranchError } from '@/lib/repositories/agency-branches'
import * as addresses from '@/lib/repositories/patient-addresses'
import { patientAddressCreateSchema, patientAddressUpdateSchema } from '@/lib/schemas/patient-address'
import { zodErrorToFieldErrors } from '@/lib/validation'
import { CACHE_TAG_AGENCY_CLIENT_DETAIL } from '@/lib/cache-tags'
import type { PatientAddress } from '@/lib/supabase/query/patient-addresses'

type Result = { success: boolean; error: string | null; id?: string; address?: PatientAddress; fieldErrors?: Record<string, string[]> }
const invalid = (): Result => ({ success: false, error: 'Invalid address request.' })
function failed(error: unknown): Result {
  return { success: false, error: error instanceof BranchError ? error.message : 'Unable to save address. Refresh before retrying.' }
}
function revalidateClientPaths(patientId: string) {
  try {
    revalidateTag(CACHE_TAG_AGENCY_CLIENT_DETAIL)
    revalidatePath('/pages/agency/clients')
    revalidatePath(`/pages/agency/clients/${patientId}`)
    revalidatePath(`/pages/admin/clients/${patientId}`)
  } catch { /* A cache failure does not undo a committed save. */ }
}

export async function retryPatientAddressesAction(patientId:string):Promise<{success:boolean;addresses?:PatientAddress[];error?:string}> {
  if (!z.uuid().safeParse(patientId).success) return {success:false,error:'Invalid client.'}
  try {return {success:true,addresses:await addresses.readPatientAddressesForAgency(patientId)}}
  catch {return {success:false,error:'Unable to load addresses. Try again.'}}
}

export async function addPatientAddressAction(patientId: string, input: unknown): Promise<Result> {
  if (!z.uuid().safeParse(patientId).success) return invalid()
  const parsed = patientAddressCreateSchema.safeParse(input)
  if (!parsed.success) return { success: false, error: 'Check the highlighted fields.', fieldErrors: zodErrorToFieldErrors(parsed.error) }
  const { patient_id: legacyPatientId, agency_id: legacyAgencyId, ...editable } = parsed.data
  if (legacyPatientId !== undefined && legacyPatientId !== patientId) return invalid()
  try {
    const address = await addresses.createPatientAddress(patientId, editable, legacyAgencyId)
    revalidateClientPaths(patientId)
    return { success: true, error: null, id: address.id, address }
  } catch (error) { return failed(error) }
}

export async function updatePatientAddressAction(id: string, patientId: string, input: unknown): Promise<Result> {
  if (!z.uuid().safeParse(patientId).success || !z.uuid().safeParse(id).success) return invalid()
  const parsed = patientAddressUpdateSchema.safeParse(input)
  if (!parsed.success) return { success: false, error: 'Check the highlighted fields.', fieldErrors: zodErrorToFieldErrors(parsed.error) }
  try {
    const address = await addresses.updatePatientAddress(patientId, id, parsed.data)
    revalidateClientPaths(patientId)
    return { success: true, error: null, id: address.id, address }
  } catch (error) { return failed(error) }
}

export async function deletePatientAddressAction(id: string, patientId: string): Promise<Result> {
  if (!z.uuid().safeParse(patientId).success || !z.uuid().safeParse(id).success) return invalid()
  try {
    await addresses.deletePatientAddress(patientId, id)
    revalidateClientPaths(patientId)
    return { success: true, error: null }
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === '23503') {
      return { success: false, error: 'This address is used by scheduled visits. Update the address instead of deleting it.' }
    }
    return failed(error)
  }
}

export async function setPrimaryPatientAddressAction(patientId: string, addressId: string): Promise<Result> {
  if (!z.uuid().safeParse(patientId).success || !z.uuid().safeParse(addressId).success) return invalid()
  try {
    const address = await addresses.promotePatientAddress(patientId, addressId)
    revalidateClientPaths(patientId)
    return { success: true, error: null, id: address.id, address }
  } catch (error) { return failed(error) }
}
