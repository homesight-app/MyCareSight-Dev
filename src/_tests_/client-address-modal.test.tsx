import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import ClientAddressModal from '@/components/ClientAddressModal'
import { addPatientAddressAction, updatePatientAddressAction } from '@/app/actions/patient-addresses'
import { toast } from 'sonner'

jest.mock('@/app/actions/patient-addresses', () => ({ addPatientAddressAction: jest.fn(), updatePatientAddressAction: jest.fn() }))
jest.mock('sonner', () => ({ toast: { error: jest.fn() } }))
const id = '83000000-0000-4000-8000-000000000001'
const data = { label: 'Home', street_address: '123 Synthetic Street', city: 'Synthetic City', state: 'California', zip_code: '90000', is_primary: true }
const saved = { ...data, id: '83000000-0000-4000-8000-000000000002', patient_id: id, agency_id: '83000000-0000-4000-8000-000000000003', created_at: '2026-12-09T12:00:00Z', updated_at: '2026-12-09T12:00:00Z' }
const fill = () => {
  fireEvent.change(screen.getByLabelText(/Street Address/), { target: { value: data.street_address } })
  fireEvent.change(screen.getByLabelText(/^City/), { target: { value: data.city } })
  fireEvent.change(screen.getByLabelText(/ZIP Code/), { target: { value: data.zip_code } })
  fireEvent.change(screen.getByLabelText(/^State/), { target: { value: data.state } })
}
beforeEach(() => { jest.clearAllMocks() })

test('create sends only editable fields and applies the confirmed server address once', async () => {
  jest.mocked(addPatientAddressAction).mockResolvedValue({ success: true, error: null, address: saved })
  const onSaved = jest.fn()
  render(<ClientAddressModal patientId={id} address={null} firstAddress onClose={jest.fn()} onSaved={onSaved} />)
  fill(); fireEvent.submit(screen.getByRole('form', { name: 'Client address' }))
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved))
  expect(onSaved).toHaveBeenCalledTimes(1)
  expect(addPatientAddressAction).toHaveBeenCalledWith(id, data)
})

test('responses from an editor unmounted by client navigation cannot update the next record', async () => {
  let resolve!: (value: Awaited<ReturnType<typeof addPatientAddressAction>>) => void
  jest.mocked(addPatientAddressAction).mockReturnValue(new Promise(done => { resolve = done }))
  const onSaved = jest.fn(), onClose = jest.fn()
  const view = render(<ClientAddressModal patientId={id} address={null} firstAddress onClose={onClose} onSaved={onSaved} />)
  fill(); fireEvent.submit(screen.getByRole('form', { name: 'Client address' }))
  await waitFor(() => expect(addPatientAddressAction).toHaveBeenCalledTimes(1))
  expect(screen.getByRole('button', { name: 'Add Address' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Close modal' }))
  expect(onClose).not.toHaveBeenCalled()
  view.unmount()
  await act(async () => { resolve({ success: true, error: null, address: saved }) })
  expect(onSaved).not.toHaveBeenCalled()
})

test('transport failures retain the draft and show only a fixed safe error', async () => {
  jest.mocked(updatePatientAddressAction).mockRejectedValue(new Error('synthetic private SQL error'))
  const onSaved = jest.fn()
  render(<ClientAddressModal patientId={id} address={saved} firstAddress={false} onClose={jest.fn()} onSaved={onSaved} />)
  fireEvent.change(screen.getByLabelText(/Street Address/), { target: { value: '456 Synthetic Updated' } })
  fireEvent.submit(screen.getByRole('form', { name: 'Client address' }))
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Unable to confirm the save. Refresh before retrying.'))
  expect(screen.getByLabelText(/Street Address/)).toHaveValue('456 Synthetic Updated')
  expect(onSaved).not.toHaveBeenCalled()
})
