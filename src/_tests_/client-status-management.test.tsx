import { useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import ClientStatusManagement from '@/components/ClientStatusManagement'
import { changeClientStatusAction } from '@/app/actions/client-status'
import type { ClientStatus } from '@/lib/client-status'

jest.mock('@/app/actions/client-status', () => ({ changeClientStatusAction: jest.fn(), cancelClientStatusScheduleAction: jest.fn() }))
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))
function ProfileStatus({ initialStatus = 'active', hasPrimaryAddress }: { initialStatus?: ClientStatus; hasPrimaryAddress?: boolean }) {
  const [status, setStatus] = useState<ClientStatus>(initialStatus)
  const [end, setEnd] = useState<string | null>(null)
  return <><output aria-label="Current Service End Date">{end ?? 'Not set'}</output><ClientStatusManagement patientId="95000000-0000-4000-8000-000000000001" status={status} endDate={end} hasPrimaryAddress={hasPrimaryAddress}
    onSaved={(next, date) => { setStatus(next); setEnd(date === undefined ? end : date) }} /></>
}
beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(changeClientStatusAction).mockImplementation(async input => {
    const data = input as { status: ClientStatus; endDate?: string }
    return { success: true, status: data.status, changed: true, serviceEndDate: data.endDate ?? null }
  })
})
test('activation explains the missing primary address and prevents saving until resolved',()=>{
  render(<ProfileStatus initialStatus="in_progress" hasPrimaryAddress={false} />)
  fireEvent.change(screen.getByRole('combobox',{name:'Client Status'}),{target:{value:'active'}})
  expect(screen.getByRole('alert')).toHaveTextContent('primary address')
  expect(screen.getByRole('button',{name:'Save Status'})).toBeDisabled()
  expect(changeClientStatusAction).not.toHaveBeenCalled()
  fireEvent.change(screen.getByRole('combobox',{name:/^Status/}),{target:{value:'on_hold'}})
  expect(screen.getByRole('button',{name:'Save Status'})).toBeEnabled()
})
test('future dates apply the selected status immediately and have no scheduling or time-zone controls', async () => {
  render(<ProfileStatus />)
  const status = screen.getByRole('combobox', { name: 'Client Status' })
  fireEvent.change(status, { target: { value: 'on_hold' } })
  fireEvent.change(screen.getByLabelText(/^Service End Date/), { target: { value: '2999-01-01' } })
  expect(screen.getByText(/selected status applies immediately/)).toBeVisible()
  expect(screen.queryByLabelText('Effective Time Zone')).not.toBeInTheDocument()
  fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Synthetic service stop' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save Status' }))
  await waitFor(() => expect(status).toHaveValue('on_hold'))
  expect(screen.queryByText('Scheduled:')).not.toBeInTheDocument()
  expect(changeClientStatusAction).toHaveBeenCalledWith(expect.objectContaining({status:'on_hold',endDate:'2999-01-01'}))
  const data = jest.mocked(changeClientStatusAction).mock.calls[0][0] as Record<string,unknown>
  expect(data.requestId).toBeUndefined()
  expect(data.timeZone).toBeUndefined()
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
  expect(screen.getByLabelText('Current Service End Date')).toHaveTextContent('Not set')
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
