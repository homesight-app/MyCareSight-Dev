import { clientProfileAddress } from '@/lib/client-profile-address'

const legacy = { street_address: 'Legacy office', city: 'Synthetic City', state: 'CA', zip_code: '90000' }
const primary = { street_address: 'Synthetic home', city: 'Synthetic City', state: 'WA', zip_code: '98000', is_primary: true }

test('primary-address edits and primary changes update the header; rollback restores it', () => {
  const client = { ...legacy, primary_address: primary }
  expect(clientProfileAddress(client, [primary])).toBe('Synthetic home, Synthetic City, WA 98000')
  expect(clientProfileAddress(client, [{ ...primary, street_address: 'Updated home' }])).toBe('Updated home, Synthetic City, WA 98000')
  const secondary = { ...primary, street_address: 'Secondary home' }
  expect(clientProfileAddress(client, [{ ...primary, is_primary: false }, secondary])).toBe('Secondary home, Synthetic City, WA 98000')
  expect(clientProfileAddress(client, [primary])).toBe('Synthetic home, Synthetic City, WA 98000')
})

test('unopened address lists use the bounded header projection; old records retain flat fields', () => {
  expect(clientProfileAddress({ ...legacy, primary_address: primary }, [])).toBe('Synthetic home, Synthetic City, WA 98000')
  expect(clientProfileAddress(legacy, [])).toBe('Legacy office, Synthetic City, CA 90000')
  expect(clientProfileAddress({}, [])).toBe('No address on file')
  expect(clientProfileAddress({ city: 'Synthetic City' }, [])).toBe('Synthetic City')
})
