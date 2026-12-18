import { fireEvent, render, screen } from '@testing-library/react'
import RecurringCarePlanPreview from '@/components/RecurringCarePlanPreview'
import { previewRecurringCarePlanAction } from '@/app/actions/recurring-care-plan'

jest.mock('@/app/actions/recurring-care-plan', () => ({ previewRecurringCarePlanAction: jest.fn() }))

test('previews day-specific tasks and retries a failed preview locally', async () => {
  jest.mocked(previewRecurringCarePlanAction).mockResolvedValueOnce({ error: 'Unable to preview' })
    .mockResolvedValueOnce({ data: [
      { date:'2026-12-28',codes:['morning::Bathing','any::Meal'] },
      { date:'2026-12-29',codes:['any::Laundry'] },
      { date:'2026-12-30',codes:[] },
    ] })
  const props = { patientId:'patient',contractId:'contract',addressId:'address',
    dates:['2026-12-28','2026-12-29','2026-12-30'],startTime:'08:00',endTime:'09:00',endOffset:0,names:new Map<string,string>() }
  const { rerender } = render(<RecurringCarePlanPreview {...props} contractId="" />)
  expect(previewRecurringCarePlanAction).not.toHaveBeenCalled()
  rerender(<RecurringCarePlanPreview {...props} />)
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to preview')
  fireEvent.click(screen.getByRole('button',{name:'Retry'}))
  expect(await screen.findByText('Bathing (Morning), Meal · Anytime 1×')).toBeInTheDocument()
  expect(screen.getByText('Laundry · Anytime 1×')).toBeInTheDocument()
  expect(screen.getByText('No automatic tasks due or remaining.')).toBeInTheDocument()
  expect(previewRecurringCarePlanAction).toHaveBeenCalledTimes(2)
})
