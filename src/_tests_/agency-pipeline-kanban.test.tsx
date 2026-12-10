import { fireEvent, render, screen } from '@testing-library/react'
import LeadsKanbanBoard from '@/components/LeadsKanbanBoard'
import { AGENCY_LEAD_CONTEXT, ADMIN_LEAD_CONTEXT } from '@/lib/constants/lead-configs'

const mockRefresh=jest.fn()
jest.mock('next/navigation',()=>({useRouter:()=>({refresh:mockRefresh,push:jest.fn()})}))
jest.mock('@/app/actions/leads',()=>({updateLeadStage:jest.fn()}))
beforeEach(()=>jest.clearAllMocks())

test('missing agency choices show retry instead of platform sales columns',()=>{
  render(<LeadsKanbanBoard leads={[]} context={AGENCY_LEAD_CONTEXT} search="" stages={[]} />)
  expect(screen.getByRole('alert')).toHaveTextContent('Agency stages are unavailable.')
  expect(screen.queryByText('Pricing Sent')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button',{name:'Retry stages'}))
  expect(mockRefresh).toHaveBeenCalledTimes(1)
})

test('agency custom choices remain the source of Kanban columns',()=>{
  render(<LeadsKanbanBoard leads={[]} context={AGENCY_LEAD_CONTEXT} search="" stages={[
    {id:'synthetic-stage',key:'custom',label:'Synthetic agency choice',sort_order:1,color:'bg-blue-100 text-blue-700',is_entry:false,is_won:false,is_lost:false},
  ]} />)
  expect(screen.getByText('Synthetic agency choice')).toBeInTheDocument()
  expect(screen.queryByText('Pricing Sent')).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('platform Admin retains its sales pipeline',()=>{
  render(<LeadsKanbanBoard leads={[]} context={ADMIN_LEAD_CONTEXT} search="" />)
  expect(screen.getByText('Pricing Sent')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})
