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
  expect(await screen.findByRole('rowheader',{name:'Bathing'})).toBeInTheDocument()
  expect(screen.getByRole('rowheader',{name:'Laundry'})).toBeInTheDocument()
  expect(screen.getByText('1 upcoming visit has no assigned tasks.')).toBeInTheDocument()
  expect(previewRecurringCarePlanAction).toHaveBeenCalledTimes(2)
  rerender(<RecurringCarePlanPreview {...props} selectedTasks={['Laundry']} />)
  expect(screen.queryByRole('rowheader',{name:'Bathing'})).not.toBeInTheDocument()
  expect(screen.getByRole('rowheader',{name:'Laundry'})).toBeInTheDocument()
  expect(screen.getByText('2 upcoming visits have no assigned tasks.')).toBeInTheDocument()
  expect(previewRecurringCarePlanAction).toHaveBeenCalledTimes(2)
})

test('an over-limit full plan can still be previewed as a valid selected subset',async()=>{
  jest.mocked(previewRecurringCarePlanAction).mockClear()
  jest.mocked(previewRecurringCarePlanAction).mockResolvedValueOnce({data:[{date:'2026-12-28',codes:Array.from({length:101},(_,i)=>`any::Task ${i}`)}]})
  const props={patientId:'patient',contractId:'contract',addressId:'address',dates:['2026-12-28'],startTime:'08:00',endTime:'09:00',endOffset:0,names:new Map<string,string>()}
  const {rerender}=render(<RecurringCarePlanPreview {...props}/>)
  expect(await screen.findByRole('alert')).toHaveTextContent('100-task limit')
  rerender(<RecurringCarePlanPreview {...props} selectedTasks={['Task 1']}/>)
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByRole('rowheader',{name:'Task 1'})).toBeInTheDocument()
  expect(previewRecurringCarePlanAction).toHaveBeenCalledTimes(1)
})
