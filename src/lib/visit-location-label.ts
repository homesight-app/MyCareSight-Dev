import type { ScheduleRow } from '@/lib/supabase/query/schedules'

type AddressFields = {
  street_address?: string | null
  city?: string | null
  state?: string | null
  zip_code?: string | null
}

export function caregiverVisitLocation(
  visit: Pick<ScheduleRow, 'patient_address' | 'patient_address_id'>,
  legacyAddress: AddressFields | null | undefined
) {
  // An unreadable selected address must not direct the caregiver to a different address.
  const address = visit.patient_address ?? (visit.patient_address_id ? null : legacyAddress)
  const cityState = [address?.city?.trim(), address?.state?.trim()].filter(Boolean).join(', ')
  const locality = [cityState, address?.zip_code?.trim()].filter(Boolean).join(' ')
  return {
    locationShort: cityState || '-',
    locationLine: [address?.street_address?.trim(), locality].filter(Boolean).join(', ') || '-',
  }
}

export function visitLocationLabel(schedule: Pick<ScheduleRow, 'patient_address'>): string {
  const address = schedule.patient_address
  if (!address) return 'No visit location'
  if (address.city && address.state) return `${address.city}, ${address.state}`
  return address.label || address.street_address || 'Visit location'
}
