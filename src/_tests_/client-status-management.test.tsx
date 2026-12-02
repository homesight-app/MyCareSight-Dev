import { useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import ClientStatusManagement from '@/components/ClientStatusManagement'
import { changeClientStatusAction, cancelClientStatusScheduleAction } from '@/app/actions/client-status'
import type { ClientStatus, ScheduledClientStatus } from '@/lib/client-status'

jest.mock('@/app/actions/client-status', () => ({ changeClientStatusAction: jest.fn(), cancelClientStatusScheduleAction: jest.fn() }))
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))
function ProfileStatus() {
  const [status, setStatus] = useState<ClientStatus>('active')
  const [end, setEnd] = useState<string | null>(null)
  const [pending, setPending] = useState<ScheduledClientStatus | null>(null)
  return <ClientStatusManagement patientId="95000000-0000-4000-8000-000000000001" status={status} endDate={end} pendingChange={pending}
    onSaved={(next, date, plan) => { setStatus(next); setEnd(date ?? end); setPending(plan ?? null) }} />
}
beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(changeClientStatusAction).mockImplementation(async input => {
    const data = input as { status: ClientStatus; endDate?: string }
    return { success: true, status: data.status, changed: true, serviceEndDate: data.endDate ?? null }
  })
})
test('future scheduling shows a notice without changing Active; cancellation removes only the plan', async () => {
  const plan: ScheduledClientStatus = { id: '95000000-0000-4000-8000-000000000002', targetStatus: 'on_hold', endDate: '2999-01-01', timeZone: 'UTC', effectiveAt: '2999-01-01T00:00:00Z', state: 'pending', resultCode: null }
  jest.mocked(changeClientStatusAction).mockResolvedValueOnce({ success: true, status: 'active', changed: true, serviceEndDate: null, scheduled: true, pendingChange: plan })
  jest.mocked(cancelClientStatusScheduleAction).mockResolvedValue({ success: true, status: 'active', serviceEndDate: null, changed: true, pendingChange: null })
  render(<ProfileStatus />)
  const status = screen.getByRole('combobox', { name: 'Client Status' })
  fireEvent.change(status, { target: { value: 'on_hold' } })
  fireEvent.change(screen.getByLabelText(/^Service End Date/), { target: { value: plan.endDate } })
  fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Synthetic planned closure' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save Status' }))
  await screen.findByText('Scheduled:')
  expect(status).toHaveValue('active')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel scheduled change' }))
  await waitFor(() => expect(screen.queryByText('Scheduled:')).not.toBeInTheDocument())
  expect(status).toHaveValue('active')
  expect(cancelClientStatusScheduleAction).toHaveBeenCalledWith({ patientId: '95000000-0000-4000-8000-000000000001', scheduleId: plan.id })
})
test('an active client has an editable four-status dropdown; selection is confirmed through the existing dialog', async () => {
  render(<ProfileStatus />)
  const status = screen.getByRole('combobox', { name: 'Client Status' })
  expect(status).toHaveValue('active')
  expect(screen.getAllByRole('option')).toHaveLength(4)
  fireEvent.change(status, { target: { value: 'inactive' } })
  expect(screen.getByRole('dialog', { name: 'Change Client Status' })).toBeVisible()
  expect(screen.getByRole('combobox', { name: /^Status/ })).toHaveValue('inactive')
  expect(status).toHaveValue('active')
  fireEvent.change(screen.getByLabelText(/^Service End Date/), { target: { value: '2026-11-25' } })
  fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Synthetic service stop' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save Status' }))
  await waitFor(() => expect(status).toHaveValue('inactive'))
  expect(screen.getByRole('button', { name: 'Edit Service End Date' })).toBeVisible()
  fireEvent.change(status, { target: { value: 'active' } })
  expect(screen.queryByLabelText(/^Service End Date/)).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Save Status' }))
  await waitFor(() => expect(status).toHaveValue('active'))
})
test('future end dates remain selected when switching closure statuses; Cancel does not mutate the active client', async () => {
  render(<ProfileStatus />)
  const status = screen.getByRole('combobox', { name: 'Client Status' })
  fireEvent.change(status, { target: { value: 'on_hold' } })
  fireEvent.change(screen.getByLabelText(/^Service End Date/), { target: { value: '2999-01-01' } })
  fireEvent.change(screen.getByRole('combobox', { name: /^Status/ }), { target: { value: 'inactive' } })
  expect(screen.getByLabelText(/^Service End Date/)).toHaveValue('2999-01-01')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(status).toHaveValue('active')
  expect(changeClientStatusAction).not.toHaveBeenCalled()
})
