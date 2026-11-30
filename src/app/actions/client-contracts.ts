'use server'

import { revalidatePath, revalidateTag } from 'next/cache'
import { z } from 'zod'
import { zodErrorToFieldErrors } from '@/lib/validation'
import { CACHE_TAG_AGENCY_CLIENT_DETAIL } from '@/lib/cache-tags'
import { serviceContractEditorFormSchema } from '@/lib/schemas/patient-service-contracts'
import { readClientContractPage, readClientContractForEdit } from '@/lib/repositories/client-contract-list'
import { createServiceContract, updateContractDetails, deleteContract, setContractStatus } from '@/lib/repositories/patient-service-contracts'
import { withCareOperationsManager } from '@/lib/repositories/visit-financial-reads'
import sql from '@/db'

function invalidate() {
  revalidatePath('/pages/agency/clients/[id]', 'page')
  revalidatePath('/pages/agency/care-visits')
  revalidatePath('/pages/agency/time-billing')
  revalidatePath('/pages/agency/reports/payroll-billing')
  revalidateTag(CACHE_TAG_AGENCY_CLIENT_DETAIL)
}
export async function listClientContractsAction(input: unknown) {
  try { return { success: true as const, data: await readClientContractPage(input) } }
  catch { return { success: false as const, error: 'Unable to load contracts. Check your access and try again.' } }
}
export async function readContractEditorAction(patientId: string, contractId: string) {
  if (!z.uuid().safeParse(patientId).success || !z.uuid().safeParse(contractId).success) return { success: false as const, error: 'Invalid contract.' }
  try { return { success: true as const, data: await readClientContractForEdit(patientId, contractId) } }
  catch { return { success: false as const, error: 'Unable to open this contract.' } }
}
export async function contractBillingOptionsAction() {
  try {
    const data = await withCareOperationsManager(() => sql<{id:string;code:string;name:string;unit_type:string}[]>`
      SELECT id,code,name,unit_type FROM public.billing_codes WHERE is_active=true ORDER BY code,id LIMIT 250`)
    return { success: true as const, data }
  } catch { return { success: false as const, error: 'Unable to load billing codes. Try again.' } }
}
export async function saveClientContractAction(input: unknown) {
  const parsed = serviceContractEditorFormSchema.safeParse(input)
  if (!parsed.success) return { success: false as const, fieldErrors: zodErrorToFieldErrors(parsed.error), error: 'Check the highlighted fields.' }
  const { id, ...data } = parsed.data
  // Effective date, unit, service type and weekly hours remain immutable on existing contracts.
  const result = id ? await updateContractDetails(id, {
    contract_name: data.contract_name, bill_rate: data.bill_rate, end_date: data.end_date,
    note: data.note, bill_mileage: data.bill_mileage, mileage_bill_rate_per_mile: data.mileage_bill_rate_per_mile,
  }) : await createServiceContract(data)
  if (result.error || !result.data) return { success: false as const, error: result.error?.message ?? 'Unable to save contract.' }
  invalidate()
  return { success: true as const, data: result.data }
}
export async function changeClientContractAction(id: string, operation: 'active' | 'inactive' | 'delete') {
  if (!['active','inactive','delete'].includes(operation)) return { success: false as const, error: 'Invalid action.' }
  const result = operation === 'delete' ? await deleteContract(id) : await setContractStatus(id, operation)
  if (result.error) return { success: false as const, error: result.error.message }
  invalidate()
  return { success: true as const }
}
