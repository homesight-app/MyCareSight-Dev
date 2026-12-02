type AddressFields = {
  street_address?: string | null
  city?: string | null
  state?: string | null
  zip_code?: string | null
}

/** The current primary address wins; flat fields support records predating the address list. */
export function clientProfileAddress(
  client: AddressFields & { primary_address?: AddressFields | null },
  addresses: (AddressFields & { is_primary: boolean })[],
): string {
  const address = addresses.find(row => row.is_primary) ?? client.primary_address ?? client
  const stateAndZip = [address.state, address.zip_code].filter(value => value?.trim()).join(' ')
  return [address.street_address, address.city, stateAndZip]
    .map(value => value?.trim()).filter(Boolean).join(', ') || 'No address on file'
}
