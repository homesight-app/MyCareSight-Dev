import { StrictMode, useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import ClientPersonalInfo from '@/components/ClientPersonalInfo'
import AddLeadModal from '@/components/AddLeadModal'
import LeadsContent from '@/components/LeadsContent'
import { branchOptionsAction } from '@/app/actions/agency-branches'
import { saveClientPersonalInfoAction } from '@/app/actions/client-personal-info'
import { updateLead } from '@/app/actions/leads'
import { AGENCY_LEAD_CONTEXT, ADMIN_LEAD_CONTEXT } from '@/lib/constants/lead-configs'
import { recordBranchLabel } from '@/lib/agency-branches'

jest.mock('@/app/actions/agency-branches', () => ({ branchOptionsAction: jest.fn() }))
jest.mock('@/app/actions/client-personal-info', () => ({ saveClientPersonalInfoAction: jest.fn() }))
jest.mock('@/app/actions/leads', () => ({ updateLead: jest.fn(), createLead: jest.fn(), fetchLeadEditDetailsAction: jest.fn().mockResolvedValue({ success: true, data: null, error: null }), updatePatientLeadDetailsAction: jest.fn(), getLeadCollaboratorOptionsAction: jest.fn().mockResolvedValue({ data: [], currentUserId: null }) }))
jest.mock('@/app/actions/agencies', () => ({ getActiveAgencyOptionsAction: jest.fn().mockResolvedValue({ data: [] }) }))
jest.mock('@/app/actions/agency-lead-stages', () => ({ getAgencyLeadStagesAction: jest.fn().mockResolvedValue({ data: [] }) }))
jest.mock('@/app/actions/agency-people', () => ({ getPeopleForAgency: jest.fn().mockResolvedValue({ keyStaff: [] }) }))
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))
jest.mock('@/lib/form-validation-toast', () => ({ showValidationToast: jest.fn(), showSuccessToast: jest.fn() }))
jest.mock('@/components/LeadsKanbanBoard', () => () => null)
jest.mock('@/components/LeadSignedModal', () => () => null)
jest.mock('@/components/LeadCollectRetainerModal', () => () => null)
jest.mock('@/components/ConvertToAgencyPromptModal', () => () => null)
const push = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: jest.fn() }) }))

const main = '10000000-0000-4000-8000-000000000001', west = '10000000-0000-4000-8000-000000000002'
const client = { id: '10000000-0000-4000-8000-000000000003', first_name: 'Synthetic', last_name: 'Client', gender: '', date_of_birth: '1980-01-02', branch_id: main, branch_name: 'Main', created_at: '2026-11-01T12:00:00Z', first_visit_date: '2026-11-21', service_start_date: null as string | null, initial_assessment_date: null as string | null }
const lead = { id: client.id, contact_first_name: 'Synthetic', contact_last_name: 'Lead', contact_email: '', contact_phone: '', company_name: '', service_type: 'other', service_states: [], stage: 'new', source: 'Other', price: null, retainer_amount: null, retainer_paid_date: null, installments: null, installment_amount: null, signed_date: null, notes: '', branch_id: main, branch_name: 'Main' }
function Profile({ canEditBranch = true, branchesEnabled = true }: { canEditBranch?: boolean; branchesEnabled?: boolean }) {
  const [value, setValue] = useState(client)
  return <ClientPersonalInfo client={value} branchesEnabled={branchesEnabled} canEditBranch={canEditBranch}
    dobFromAge={() => '1980-01-02'} formatDate={value => value} onSaved={data => setValue(previous => ({ ...previous, ...data }) as typeof client)} />
}
beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(branchOptionsAction).mockResolvedValue({ success: true, data: [{ id: main, name: 'Main', status: 'active', is_default: true }, { id: west, name: 'West', status: 'active', is_default: false }] })
  jest.mocked(saveClientPersonalInfoAction).mockResolvedValue({ success: true })
  jest.mocked(updateLead).mockResolvedValue({ error: null })
})

test('profile displays Branch with attributes, lazily loads only on Edit, and saves it with the profile', async () => {
  render(<StrictMode><Profile /></StrictMode>)
  expect(screen.getByText('Branch:')).toBeInTheDocument()
  expect(branchOptionsAction).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Edit personal information' }))
  const selector = await screen.findByLabelText(/Branch/)
  await waitFor(() => expect(selector).toBeEnabled())
  expect(branchOptionsAction).toHaveBeenCalledTimes(1)
  fireEvent.change(selector, { target: { value: west } })
  fireEvent.change(screen.getByLabelText(/First Name/), { target: { value: 'Synthetic revised' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(saveClientPersonalInfoAction).toHaveBeenCalledWith(client.id, expect.objectContaining({ branchId: west, first_name: 'Synthetic revised' })))
  await screen.findByRole('button', { name: 'Edit personal information' })
  expect(screen.getByText('West')).toBeInTheDocument()
})

test('Cancel discards branch changes; server field errors preserve the form and map inline', async () => {
  render(<Profile />)
  fireEvent.click(screen.getByRole('button', { name: 'Edit personal information' }))
  await waitFor(() => expect(screen.getByLabelText(/Branch/)).toBeEnabled())
  fireEvent.change(screen.getByLabelText(/Branch/), { target: { value: west } })
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(saveClientPersonalInfoAction).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Edit personal information' }))
  await waitFor(() => expect(screen.getByLabelText(/Branch/)).toBeEnabled())
  expect(screen.getByLabelText(/Branch/)).toHaveValue(main)
  jest.mocked(saveClientPersonalInfoAction).mockResolvedValue({ success: false, error: 'Check fields', fieldErrors: { branchId: ['Choose an active branch.'] } })
  fireEvent.change(screen.getByLabelText(/Branch/), { target: { value: west } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await screen.findByText('Choose an active branch.')
  expect(screen.getByLabelText(/Branch/)).toHaveValue(west)
})

test('contact fields use the existing profile editor and update its displayed values after save', async () => {
  render(<Profile branchesEnabled={false} />)
  fireEvent.click(screen.getByRole('button', { name: 'Edit personal information' }))
  fireEvent.change(screen.getByLabelText('Phone Number'), { target: { value: '2025550100' } })
  fireEvent.change(screen.getByLabelText('Email Address'), { target: { value: 'synthetic@example.test' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(saveClientPersonalInfoAction).toHaveBeenCalledWith(client.id, expect.objectContaining({ phone_number: '(202) 555-0100', email_address: 'synthetic@example.test' })))
  expect(await screen.findByText('synthetic@example.test')).toBeVisible()
  expect(screen.getByText('(202) 555-0100')).toBeVisible()
})

test('optional assessment/start dates share the editor, while an untouched visit-derived start is not frozen as a manual date', async () => {
  render(<Profile branchesEnabled={false} />)
  expect(screen.getByText('2026-11-21')).toBeVisible()
  expect(screen.queryByLabelText('Created Date')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Edit personal information' }))
  expect(screen.getByLabelText('Service Start Date')).toHaveValue('2026-11-21')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(saveClientPersonalInfoAction).toHaveBeenLastCalledWith(client.id, expect.objectContaining({ service_start_date: undefined })))
  await screen.findByRole('button', { name: 'Edit personal information' })
  fireEvent.click(screen.getByRole('button', { name: 'Edit personal information' }))
  fireEvent.change(screen.getByLabelText('Initial Assessment Date'), { target: { value: '2026-09-28' } })
  fireEvent.change(screen.getByLabelText('Service Start Date'), { target: { value: '2026-10-01' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('2026-10-01')).toBeVisible()
  expect(screen.getByText('2026-09-28')).toBeVisible()
  expect(saveClientPersonalInfoAction).toHaveBeenLastCalledWith(client.id, expect.objectContaining({ service_start_date: '2026-10-01', initial_assessment_date: '2026-09-28' }))
})

test('invalid contacts block save and server field errors retain edits with accessible messages', async () => {
  render(<Profile branchesEnabled={false} />)
  fireEvent.click(screen.getByRole('button', { name: 'Edit personal information' }))
  fireEvent.change(screen.getByLabelText('Phone Number'), { target: { value: '202' } })
  fireEvent.change(screen.getByLabelText('Email Address'), { target: { value: 'invalid-email' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(screen.getByLabelText('Phone Number')).toHaveAttribute('aria-invalid', 'true'))
  expect(screen.getByLabelText('Email Address')).toHaveAttribute('aria-invalid', 'true')
  expect(saveClientPersonalInfoAction).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Phone Number'), { target: { value: '' } })
  fireEvent.change(screen.getByLabelText('Email Address'), { target: { value: 'synthetic@example.test' } })
  jest.mocked(saveClientPersonalInfoAction).mockResolvedValue({ success: false, error: 'Check fields', fieldErrors: { email_address: ['Synthetic server validation.'] } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Synthetic server validation.')).toHaveAttribute('role', 'alert')
  expect(screen.getByLabelText('Email Address')).toHaveValue('synthetic@example.test')
})

test('coordinators retain profile editing without submitting a branch mutation', async () => {
  render(<Profile canEditBranch={false} />)
  fireEvent.click(screen.getByRole('button', { name: 'Edit personal information' }))
  await waitFor(() => expect(branchOptionsAction).toHaveBeenCalled())
  expect(screen.getByLabelText(/Branch/)).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(saveClientPersonalInfoAction).toHaveBeenCalledWith(client.id, expect.objectContaining({ branchId: undefined })))
})

test('feature-off profile has no Branch field and makes no options read', async () => {
  render(<Profile branchesEnabled={false} />)
  fireEvent.click(screen.getByRole('button', { name: 'Edit personal information' }))
  expect(screen.queryByLabelText(/Branch/)).not.toBeInTheDocument()
  expect(branchOptionsAction).not.toHaveBeenCalled()
})

test('the existing lead Edit form submits branch and attributes in a single action', async () => {
  const success = jest.fn()
  const view = render(<AddLeadModal isOpen={false} onClose={jest.fn()} onSuccess={success} context={AGENCY_LEAD_CONTEXT} editLead={lead} branchesEnabled canEditBranch />)
  expect(branchOptionsAction).not.toHaveBeenCalled()
  view.rerender(<AddLeadModal isOpen onClose={jest.fn()} onSuccess={success} context={AGENCY_LEAD_CONTEXT} editLead={lead} branchesEnabled canEditBranch />)
  await waitFor(() => expect(screen.getByLabelText(/Branch/)).toBeEnabled())
  fireEvent.change(screen.getByLabelText(/Branch/), { target: { value: west } })
  fireEvent.submit(document.querySelector('form')!)
  await waitFor(() => expect(updateLead).toHaveBeenCalledWith(client.id, expect.objectContaining({ branchId: west, contactFirstName: lead.contact_first_name })))
  expect(success).toHaveBeenCalledWith(client.id)
})

test('platform sales lead edit does not load or show agency branch choices', async () => {
  render(<AddLeadModal isOpen onClose={jest.fn()} onSuccess={jest.fn()} context={ADMIN_LEAD_CONTEXT} editLead={lead} branchesEnabled canEditBranch />)
  await act(async () => {})
  expect(screen.queryByLabelText(/Branch/)).not.toBeInTheDocument()
  expect(branchOptionsAction).not.toHaveBeenCalled()
})

test('the agency list Add Lead entry point passes branch availability to its existing modal', async () => {
  render(<LeadsContent leads={[]} context={AGENCY_LEAD_CONTEXT} branchesEnabled />)
  await waitFor(() => expect(branchOptionsAction).toHaveBeenCalledTimes(1))
  fireEvent.click(screen.getByRole('button', { name: 'Add Lead' }))
  await waitFor(() => expect(screen.getByLabelText('Branch')).toBeEnabled())
  expect(branchOptionsAction).toHaveBeenCalledTimes(1)
  expect(screen.queryByLabelText('Price ($)')).not.toBeInTheDocument()
})

test('server-seeded lead choices are immediately usable and shared with Add Lead without another action', async () => {
  const seed = { success: true as const, data: [{ id: main, name: 'Main', status: 'active' as const, is_default: true }] }
  render(<StrictMode><LeadsContent leads={[]} context={AGENCY_LEAD_CONTEXT} branchesEnabled initialBranchOptions={seed} /></StrictMode>)
  expect(screen.getByRole('option', { name: 'Main (default)' })).toBeInTheDocument()
  expect(screen.queryByText('Loading branch choices…')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Add Lead' }))
  await waitFor(() => expect(screen.getByLabelText('Branch')).toHaveValue(main))
  expect(branchOptionsAction).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getByRole('button', { name: 'Add Lead' }))
  await waitFor(() => expect(screen.getByLabelText('Branch')).toHaveValue(main))
  expect(branchOptionsAction).not.toHaveBeenCalled()
})

test('agency list fallback counts retain Signed as actionable while excluding Not Signed', () => {
  const fixture = { ...lead, lead_type: 'patient', status: 'active', created_at: '2026-01-01T00:00:00Z', lead_owner_id: null, proposal_sent_date: null }
  const common = { color: 'bg-gray-100 text-gray-600', is_entry: false, is_won: false, is_lost: false }
  render(<LeadsContent leads={[fixture, { ...fixture, id: main, stage: 'closed_signed' }, { ...fixture, id: west, stage: 'closed_not_signed' }]}
    context={AGENCY_LEAD_CONTEXT} stages={[
      { ...common, id: 'new', key: 'new', label: 'New', sort_order: 0, is_entry: true },
      { ...common, id: 'signed', key: 'closed_signed', label: 'Closed – Signed', sort_order: 90, is_won: true },
      { ...common, id: 'not-signed', key: 'closed_not_signed', label: 'Closed – Not Signed', sort_order: 91, is_lost: true },
    ]} />)
  expect(screen.getByRole('button', { name: /^Active\s*2$/ })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /^Closed – Signed\s*1$/ })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /^Closed – Not Signed\s*1$/ })).toBeInTheDocument()
})

test('the lead table shares one branch-options request between sorting and the inline filter', async () => {
  const row = { ...lead, lead_type: 'patient', status: 'active', created_at: '2026-01-01T00:00:00Z', lead_owner_id: null, proposal_sent_date: null }
  render(<LeadsContent leads={[row]} context={AGENCY_LEAD_CONTEXT} branchesEnabled />)
  expect(screen.getByRole('button', { name: 'Sort by Branch' }).closest('th')).toHaveAttribute('aria-sort', 'none')
  expect(screen.getByText('Main')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Sort by Branch' }))
  expect(push.mock.calls[0][0]).toContain('sortKey=branch_name')
  await waitFor(() => expect(branchOptionsAction).toHaveBeenCalledTimes(1))
  expect(screen.getByRole('combobox', { name: 'Filter leads by branch' })).toBeVisible()
  expect(screen.queryByText('Price')).not.toBeInTheDocument()
})

test('inline lead branch filter resets paging and preserves the other toolbar filters',async()=>{
  window.history.replaceState({},'', '?page=3')
  const row={...lead,lead_type:'patient',status:'active',created_at:'2026-01-01T00:00:00Z',lead_owner_id:null,proposal_sent_date:null}
  render(<StrictMode><LeadsContent leads={[row]} context={AGENCY_LEAD_CONTEXT} branchesEnabled
    initialSearch="Synthetic" initialServiceType="other" initialSource="Phone" initialSortKey="name" initialSortDir="asc" /></StrictMode>)
  const filter=screen.getByRole('combobox',{name:'Filter leads by branch'})
  await waitFor(()=>expect(filter.querySelectorAll('option')).toHaveLength(3))
  expect(branchOptionsAction).toHaveBeenCalledTimes(1)
  fireEvent.change(filter,{target:{value:west}})
  const params=new URLSearchParams(push.mock.calls.at(-1)![0])
  expect(params.get('branch')).toBe(west)
  expect(params.has('page')).toBe(false)
  expect(params.get('q')).toBe('Synthetic')
  expect(params.get('serviceType')).toBe('other')
  expect(params.get('source')).toBe('Phone')
  expect(params.get('sortKey')).toBe('name')
  fireEvent.click(screen.getByRole('button',{name:'Clear filters'}))
  expect(new URLSearchParams(push.mock.calls.at(-1)![0]).has('branch')).toBe(false)
  window.history.replaceState({},'', '/')
})

test('branch option failures are local, keep an applied branch visible, and offer retry',async()=>{
  jest.mocked(branchOptionsAction).mockResolvedValueOnce({success:false,error:'Synthetic branch load failure'})
  render(<LeadsContent leads={[]} context={AGENCY_LEAD_CONTEXT} branchesEnabled initialBranchFilter={west} />)
  await screen.findByText('Synthetic branch load failure')
  expect(screen.getByRole('combobox',{name:'Filter leads by branch'})).toHaveValue(west)
  fireEvent.click(screen.getByRole('button',{name:'Retry branch choices'}))
  await screen.findByRole('option',{name:'West'})
  expect(branchOptionsAction).toHaveBeenCalledTimes(2)
})

test('platform lead table retains Price and has no agency branch-filter request',()=>{
  render(<LeadsContent leads={[]} context={ADMIN_LEAD_CONTEXT} branchesEnabled />)
  expect(screen.getByText('Price')).toBeVisible()
  expect(screen.queryByRole('combobox',{name:'Filter leads by branch'})).not.toBeInTheDocument()
  expect(branchOptionsAction).not.toHaveBeenCalled()
})

test.each([
  [{ branch_id: main, branch_name: null }, 'Branch unavailable'],
  [{ branch_id: null, branch_name: null }, 'Not assigned'],
  [{ branch_id: main, branch_name: 'Main Branch' }, 'Main Branch'],
  [{}, 'Branch unavailable'],
])('list and detail use the same branch label semantics for %j', (record, expected) => {
  expect(recordBranchLabel(record)).toBe(expected)
})

test('the table does not misreport an assigned lead when its branch name is missing', () => {
  const row = { ...lead, branch_name: null, lead_type: 'patient', status: 'active', created_at: '2026-01-01T00:00:00Z', lead_owner_id: null, proposal_sent_date: null }
  render(<LeadsContent leads={[row]} context={AGENCY_LEAD_CONTEXT} branchesEnabled />)
  expect(screen.getByText('Branch unavailable')).toBeInTheDocument()
  expect(screen.queryByText('Not assigned')).not.toBeInTheDocument()
})
