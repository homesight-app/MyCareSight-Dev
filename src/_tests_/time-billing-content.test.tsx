import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import TimeBillingContent from '@/components/TimeBillingContent'
import type { TimeBillingPageData, TimeBillingRow } from '@/lib/time-billing-dashboard'
import {
  approveTimeBillingRowAction, readTimeBillingApprovalDetailsAction, readTimeBillingFilterOptionsAction, readTimeBillingPageAction, voidTimeBillingRowAction,
} from '@/app/actions/time-billing'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }) }))
jest.mock('@/app/actions/time-billing', () => ({
  approveTimeBillingRowAction: jest.fn(),
  readTimeBillingApprovalDetailsAction: jest.fn(),
  readTimeBillingFilterOptionsAction: jest.fn(),
  readTimeBillingPageAction: jest.fn(),
  voidTimeBillingRowAction: jest.fn(),
}))

const row: TimeBillingRow = {
  id: 'synthetic-visit-1', scheduledVisitId: 'synthetic-visit-1', date: '2026-10-20',
  clientId: 'synthetic-client-1', clientName: 'First Client', caregiverId: 'synthetic-caregiver-1',
  caregiverName: 'Synthetic Caregiver', actualHours: 1, billableHours: 1, serviceType: 'non_skilled',
  timeLabel: '09:00 - 10:00', mileageMiles: 3, note: null, status: 'pending',
  clockInLocationException: 'timed_out', clockOutLocationException: null,
}
const initialPage: TimeBillingPageData = {
  rows: [row], page: 0, counts: { pending: 51, approved: 4, voided: 2 }, approvedHours: 26, totalMileage: 100,
}

beforeEach(() => jest.resetAllMocks())

test('pages server results, keeps filtered totals, and retains a draft across pages', async () => {
  const nextRow = { ...row, id: 'synthetic-visit-2', clientName: 'Second Client', clockInLocationException: null }
  jest.mocked(readTimeBillingPageAction)
    .mockResolvedValueOnce({ data: { ...initialPage, rows: [nextRow], page: 1 }, error: null })
    .mockResolvedValueOnce({ data: { ...initialPage, page: 0, counts: { pending: 1, approved: 0, voided: 0 },
      approvedHours: 0, totalMileage: 0 }, error: null })

  render(<TimeBillingContent initialPage={initialPage} selectedMonth={10} selectedYear={2026} />)
  expect(readTimeBillingPageAction).not.toHaveBeenCalled()
  expect(readTimeBillingFilterOptionsAction).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Edit actual hours' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Actual hours' }), { target: { value: '1.5' } })
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(await screen.findByText('Second Client')).toBeInTheDocument()
  expect(readTimeBillingPageAction).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, status: 'pending' }))
  expect(screen.getByText('26.0 hrs')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Prev' }))
  expect(screen.getByText('First Client')).toBeInTheDocument()
  expect(screen.getByText('1.50')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()
  fireEvent.change(screen.getByPlaceholderText(/Search by client or caregiver/), { target: { value: 'First Client' } })
  await waitFor(() => expect(screen.getByText('0.0 hrs')).toBeInTheDocument())
  expect(readTimeBillingPageAction).toHaveBeenLastCalledWith(expect.objectContaining({ page: 0, search: 'First Client' }))
})

test('fetches filter choices on demand and retries a failed tab read in place', async () => {
  jest.mocked(readTimeBillingFilterOptionsAction).mockResolvedValue({
    data: { clients: [{ id: row.clientId, name: row.clientName }], caregivers: [] }, error: null,
  })
  jest.mocked(readTimeBillingPageAction)
    .mockResolvedValueOnce({ data: null, error: 'Unable to load time and billing.' })
    .mockResolvedValueOnce({ data: { ...initialPage, rows: [{ ...row, status: 'approved' }] }, error: null })
  render(<TimeBillingContent initialPage={initialPage} selectedMonth={10} selectedYear={2026} />)
  fireEvent.click(screen.getByRole('button', { name: 'Filters' }))
  expect(await screen.findByRole('option', { name: 'First Client' })).toBeInTheDocument()
  expect(readTimeBillingFilterOptionsAction).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('tab', { name: /Approved/ }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load time and billing.')
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('First Client')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
  expect(readTimeBillingPageAction).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'approved', page: 0 }))
})

test('sends the existing review actions only for the selected row', async () => {
  jest.mocked(approveTimeBillingRowAction).mockResolvedValue({ error: 'Synthetic approval error' })
  jest.mocked(voidTimeBillingRowAction).mockResolvedValue({ ok: true })
  render(<TimeBillingContent initialPage={initialPage} selectedMonth={10} selectedYear={2026} />)
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Synthetic approval error')
  const payload = { scheduledVisitId: row.id, actualHours: 1, billableHours: 1, note: '', serviceType: 'non_skilled' }
  expect(approveTimeBillingRowAction).toHaveBeenCalledWith(payload)
  fireEvent.click(screen.getByRole('button', { name: 'Void' }))
  await waitFor(() => expect(voidTimeBillingRowAction).toHaveBeenCalledWith(payload))
})

test('opens visit-specific pay and billing details on demand, retries locally and preserves draft hours', async () => {
  const details = { kind:'caregiver' as const, subjectId:row.caregiverId, visitDate:row.date, effectiveOn:row.date,
    serviceType:'non_skilled', status:'pending' as const, rate:20, unit:'hour', amount:null, effectiveStart:'2026-01-01',
    effectiveEnd:null, rateServiceType:null, contractId:null, contractName:null, issue:null }
  jest.mocked(readTimeBillingApprovalDetailsAction)
    .mockResolvedValueOnce({data:null,error:'Unable to load approval details.'})
    .mockResolvedValueOnce({data:details,error:null})
    .mockResolvedValueOnce({data:{...details,kind:'client',subjectId:row.clientId,rate:null,unit:null,effectiveStart:null,
      issue:'No valid client billing contract matches the visit date.'},error:null})
  render(<TimeBillingContent initialPage={initialPage} selectedMonth={10} selectedYear={2026} />)
  expect(readTimeBillingApprovalDetailsAction).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', {name:'Edit actual hours'}))
  fireEvent.change(screen.getByRole('textbox', {name:'Actual hours'}), {target:{value:'1.5'}})
  const trigger=screen.getByRole('button', {name:'View pay details for Synthetic Caregiver'})
  fireEvent.click(trigger)
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load approval details.')
  expect(readTimeBillingApprovalDetailsAction).toHaveBeenCalledWith({scheduledVisitId:row.id,kind:'caregiver'})
  fireEvent.click(screen.getByRole('button', {name:'Retry'}))
  expect(await screen.findByText('$30.00')).toBeInTheDocument()
  expect(screen.getByText('All services')).toBeInTheDocument()
  expect(screen.getByRole('link',{name:/Open caregiver management/})).toHaveAttribute('href','/pages/agency/user-management?tab=caregivers')
  fireEvent.click(screen.getByRole('button',{name:/^Close$/}))
  expect(trigger).toHaveFocus()
  expect(screen.getByText('1.50')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button',{name:'View billing details for First Client'}))
  expect(await screen.findByRole('alert')).toHaveTextContent('No valid client billing contract')
  expect(readTimeBillingApprovalDetailsAction).toHaveBeenLastCalledWith({scheduledVisitId:row.id,kind:'client'})
  expect(screen.getByRole('link',{name:/Open service contracts/})).toHaveAttribute('href',`/pages/agency/clients/${row.clientId}?tab=contracts`)
  expect(approveTimeBillingRowAction).not.toHaveBeenCalled()
})
