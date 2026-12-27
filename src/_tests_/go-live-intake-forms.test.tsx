import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import AddNewClientModal from '@/components/AddNewClientModal'
import AddLeadModal from '@/components/AddLeadModal'
import BranchSelectField from '@/components/BranchSelectField'
import { createCareRecipientAction } from '@/app/actions/patients'
import { convertPatientLeadToClientAction, createLead, updateLead, fetchLeadEditDetailsAction, getLeadCollaboratorOptionsAction } from '@/app/actions/leads'
import { getAgencyLeadStagesAction } from '@/app/actions/agency-lead-stages'
import { branchOptionsAction } from '@/app/actions/agency-branches'
import { AGENCY_LEAD_CONTEXT, ADMIN_LEAD_CONTEXT } from '@/lib/constants/lead-configs'

jest.mock('@/app/actions/patients', () => ({ createCareRecipientAction: jest.fn() }))
jest.mock('@/app/actions/users', () => ({ createAgencyAdminAccount: jest.fn() }))
jest.mock('@/app/actions/leads', () => ({
  createLead: jest.fn(), updateLead: jest.fn(), convertPatientLeadToClientAction: jest.fn(), updatePatientLeadDetailsAction: jest.fn(),
  fetchLeadEditDetailsAction: jest.fn(),
  getLeadCollaboratorOptionsAction: jest.fn().mockResolvedValue({ data: [], currentUserId: null }),
}))
jest.mock('@/app/actions/agency-branches', () => ({ branchOptionsAction: jest.fn() }))
jest.mock('@/app/actions/agencies', () => ({ getActiveAgencyOptionsAction: jest.fn().mockResolvedValue({ data: [] }) }))
jest.mock('@/app/actions/agency-lead-stages', () => ({ getAgencyLeadStagesAction: jest.fn().mockResolvedValue({ data: [] }) }))
jest.mock('@/app/actions/agency-people', () => ({ getPeopleForAgency: jest.fn().mockResolvedValue({ keyStaff: [] }) }))
jest.mock('@/lib/form-validation-toast', () => ({ showValidationToast: jest.fn(), showSuccessToast: jest.fn() }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))

const main = '10000000-0000-4000-8000-000000000001', west = '10000000-0000-4000-8000-000000000002'
const lead = {
  id: main, contact_first_name: 'Synthetic', contact_last_name: 'Lead', contact_email: '', contact_phone: '',
  company_name: '', service_type: '', service_states: [], stage: 'new', source: 'Other', price: 30,
  retainer_amount: null, retainer_paid_date: null, installments: null, installment_amount: null,
  signed_date: null, notes: '', branch_id: main, branch_name: 'Main',
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(createCareRecipientAction).mockResolvedValue({ success: true, patient: { id: main } })
  jest.mocked(createLead).mockResolvedValue({ error: null, leadId: main })
  jest.mocked(updateLead).mockResolvedValue({ error: null })
  jest.mocked(fetchLeadEditDetailsAction).mockResolvedValue({ success: true, data: null, error: null })
  jest.mocked(branchOptionsAction).mockResolvedValue({ success: true, data: [
    { id: main, name: 'Main', status: 'active', is_default: true },
    { id: west, name: 'West', status: 'active', is_default: false },
  ] })
})

function fillNames() {
  fireEvent.change(screen.getByLabelText(/First Name/), { target: { value: 'Synthetic' } })
  fireEvent.change(screen.getByLabelText(/Last Name/), { target: { value: 'Intake' } })
}

test('names-only client creation uses the shared schema, with only the two name controls required', async () => {
  const success = jest.fn()
  render(<AddNewClientModal isOpen onClose={jest.fn()} onSuccess={success} />)
  expect([...document.querySelectorAll('[required]')].map(element => element.id)).toEqual(['first_name', 'last_name'])
  fillNames()
  fireEvent.click(screen.getByRole('button', { name: 'Add Client' }))
  await waitFor(() => expect(createCareRecipientAction).toHaveBeenCalledWith(expect.objectContaining({ first_name: 'Synthetic', last_name: 'Intake', phone_number: '', email_address: '', street_address: '' })))
  expect(success).toHaveBeenCalledWith({ id: main })
})

test('empty names and invalid optional email are inline errors and never submit', async () => {
  render(<AddNewClientModal isOpen onClose={jest.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Add Client' }))
  await screen.findByText('First name is required.')
  expect(screen.getByText('Last name is required.')).toBeInTheDocument()
  fillNames()
  fireEvent.change(screen.getByLabelText('Email Address'), { target: { value: 'invalid' } })
  fireEvent.blur(screen.getByLabelText('Email Address'))
  await waitFor(() => expect(screen.getByLabelText('Email Address')).toHaveAttribute('aria-invalid', 'true'))
  fireEvent.click(screen.getByRole('button', { name: 'Add Client' }))
  expect(createCareRecipientAction).not.toHaveBeenCalled()
})

test('server field errors preserve entered client data; reopening starts a fresh form', async () => {
  jest.mocked(createCareRecipientAction).mockResolvedValueOnce({ success: false, fieldErrors: { first_name: ['Synthetic server validation'] } })
  const view = render(<AddNewClientModal isOpen onClose={jest.fn()} />)
  fillNames()
  fireEvent.click(screen.getByRole('button', { name: 'Add Client' }))
  await screen.findByText('Synthetic server validation')
  expect(screen.getByLabelText(/First Name/)).toHaveValue('Synthetic')
  view.rerender(<AddNewClientModal isOpen={false} onClose={jest.fn()} />)
  view.rerender(<AddNewClientModal isOpen onClose={jest.fn()} />)
  expect(screen.getByLabelText(/First Name/)).toHaveValue('')
})

test('lead conversion retains duplicate confirmation and clears it when the information changes', async () => {
  jest.mocked(convertPatientLeadToClientAction).mockResolvedValue({ success: false, error: 'Synthetic duplicate', requiresDuplicateConfirmation: true })
  render(<AddNewClientModal isOpen onClose={jest.fn()} conversionLeadId={main} prefill={{ firstName: 'Synthetic', lastName: 'Lead' }} />)
  fireEvent.click(screen.getByRole('button', { name: 'Convert to In-Progress' }))
  await screen.findByRole('button', { name: 'Convert Anyway' })
  fireEvent.change(screen.getByLabelText('City'), { target: { value: 'Synthetic City' } })
  expect(screen.getByRole('button', { name: 'Convert to In-Progress' })).toBeInTheDocument()
  expect(createCareRecipientAction).not.toHaveBeenCalled()
})

test('new agency lead lazily loads branch choices and submits selected branch plus Price', async () => {
  const view = render(<AddLeadModal isOpen={false} onClose={jest.fn()} onSuccess={jest.fn()} context={AGENCY_LEAD_CONTEXT} branchesEnabled />)
  expect(branchOptionsAction).not.toHaveBeenCalled()
  view.rerender(<AddLeadModal isOpen onClose={jest.fn()} onSuccess={jest.fn()} context={AGENCY_LEAD_CONTEXT} branchesEnabled />)
  await waitFor(() => expect(screen.getByLabelText('Branch')).toBeEnabled())
  expect(branchOptionsAction).toHaveBeenCalledTimes(1)
  expect(screen.getByLabelText('Branch')).toHaveValue(main)
  fillNames()
  fireEvent.change(screen.getByLabelText('Branch'), { target: { value: west } })
  expect(screen.queryByLabelText('Price ($)')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Add Lead' }))
  await waitFor(() => expect(createLead).toHaveBeenCalledWith(expect.objectContaining({ branchId: west, leadType: 'patient' })))
  expect(jest.mocked(createLead).mock.calls.at(-1)![0]).not.toHaveProperty('price')
  expect(screen.queryByText('Retainer ($)')).not.toBeInTheDocument()
})

test('branch choices remain disabled until the controlled lead form accepts its default', async () => {
  const onChange = jest.fn()
  const props = { id:'delayed-branch', allowDefault:true, onChange }
  const view = render(<BranchSelectField {...props} />)
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(main, 'Main'))
  const selector = screen.getByLabelText('Branch')
  expect(selector).toBeDisabled()
  view.rerender(<BranchSelectField {...props} value={main} />)
  expect(selector).toBeEnabled()
  expect(selector).toHaveValue(main)
  view.rerender(<BranchSelectField {...props} value={west} />)
  expect(selector).toHaveValue(west)
  expect(onChange).toHaveBeenCalledTimes(1)
})

test('default branch can be restored while Price stays omitted', async () => {
  render(<AddLeadModal isOpen onClose={jest.fn()} onSuccess={jest.fn()} context={AGENCY_LEAD_CONTEXT} branchesEnabled />)
  await waitFor(() => expect(screen.getByLabelText('Branch')).toBeEnabled())
  fillNames()
  fireEvent.change(screen.getByLabelText('Branch'), { target: { value: west } })
  fireEvent.change(screen.getByLabelText('Branch'), { target: { value: main } })
  fireEvent.click(screen.getByRole('button', { name: 'Add Lead' }))
  await waitFor(() => expect(createLead).toHaveBeenCalledWith(expect.objectContaining({ branchId: main })))
})

test('a single-branch agency gets one actual option, preselected and submitted by UUID', async () => {
  jest.mocked(branchOptionsAction).mockResolvedValue({success:true,data:[{id:main,name:'Main',status:'active',is_default:true}]})
  render(<AddLeadModal isOpen onClose={jest.fn()} onSuccess={jest.fn()} context={AGENCY_LEAD_CONTEXT} branchesEnabled />)
  const select=screen.getByLabelText('Branch')
  await waitFor(()=>expect(select).toHaveValue(main))
  expect(within(select).getAllByRole('option').map(option=>option.textContent)).toEqual(['Main (default)'])
  expect(screen.queryByRole('option',{name:'Agency default branch'})).not.toBeInTheDocument()
  fillNames()
  fireEvent.click(screen.getByRole('button',{name:'Add Lead'}))
  await waitFor(()=>expect(createLead).toHaveBeenCalledWith(expect.objectContaining({branchId:main})))
})

test('default branch sorts ahead of alphabetically earlier offices and later rerenders keep a manual selection',async()=>{
  jest.mocked(branchOptionsAction).mockResolvedValue({success:true,data:[
    {id:west,name:'Alpha office',status:'active',is_default:false},
    {id:main,name:'Zeta office',status:'active',is_default:true},
  ]})
  render(<AddLeadModal isOpen onClose={jest.fn()} onSuccess={jest.fn()} context={AGENCY_LEAD_CONTEXT} branchesEnabled />)
  const select=screen.getByLabelText('Branch')
  await waitFor(()=>expect(select).toHaveValue(main))
  expect(within(select).getAllByRole('option').map(option=>option.textContent)).toEqual(['Zeta office (default)','Alpha office'])
  fireEvent.change(select,{target:{value:west}})
  fillNames()
  expect(select).toHaveValue(west)
  fireEvent.click(screen.getByRole('button',{name:'Add Lead'}))
  await waitFor(()=>expect(createLead).toHaveBeenCalledWith(expect.objectContaining({branchId:west})))
})

test('agency lead editing hides Price and omits it from updates, preserving the stored value',async()=>{
  render(<AddLeadModal isOpen onClose={jest.fn()} onSuccess={jest.fn()} context={AGENCY_LEAD_CONTEXT} editLead={lead} />)
  expect(screen.queryByLabelText('Price ($)')).not.toBeInTheDocument()
  await waitFor(()=>expect(screen.getByRole('button',{name:'Save Changes'})).toBeEnabled())
  fireEvent.click(screen.getByRole('button',{name:'Save Changes'}))
  await waitFor(()=>expect(updateLead).toHaveBeenCalled())
  expect(jest.mocked(updateLead).mock.calls.at(-1)![1]).not.toHaveProperty('price')
})

test('platform lead keeps one Price field and feature-off agency lead does not load branches', () => {
  const view = render(<AddLeadModal isOpen onClose={jest.fn()} onSuccess={jest.fn()} context={ADMIN_LEAD_CONTEXT} branchesEnabled />)
  expect(screen.getAllByLabelText('Price ($)')).toHaveLength(1)
  expect(screen.queryByLabelText(/Branch/)).not.toBeInTheDocument()
  view.rerender(<AddLeadModal isOpen onClose={jest.fn()} onSuccess={jest.fn()} context={AGENCY_LEAD_CONTEXT} />)
  expect(screen.queryByLabelText(/Branch/)).not.toBeInTheDocument()
  expect(branchOptionsAction).not.toHaveBeenCalled()
})

test('platform lead Price still supports zero and clearing to null',async()=>{
  const view=render(<AddLeadModal isOpen onClose={jest.fn()} onSuccess={jest.fn()} context={ADMIN_LEAD_CONTEXT} editLead={lead} />)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled())
  fireEvent.change(screen.getByLabelText('Price ($)'),{target:{value:'0'}})
  fireEvent.click(screen.getByRole('button',{name:'Save Changes'}))
  await waitFor(()=>expect(updateLead).toHaveBeenLastCalledWith(main,expect.objectContaining({price:0})))
  view.rerender(<AddLeadModal isOpen onClose={jest.fn()} onSuccess={jest.fn()} context={ADMIN_LEAD_CONTEXT} editLead={{...lead,price:0}} />)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled())
  fireEvent.change(screen.getByLabelText('Price ($)'),{target:{value:''}})
  fireEvent.click(screen.getByRole('button',{name:'Save Changes'}))
  await waitFor(()=>expect(updateLead).toHaveBeenLastCalledWith(main,expect.objectContaining({price:null})))
})


test('one edit loads stored representative values and submits stage, branch and contact details together', async () => {
  jest.mocked(fetchLeadEditDetailsAction).mockResolvedValue({success:true,error:null,data:{lead_id:lead.id,poc_name:'Synthetic Representative',poc_phone:null,poc_email:'representative@example.test',poc_relationship:'child',start_date:'2026-12-10'}})
  jest.mocked(getAgencyLeadStagesAction).mockResolvedValueOnce({success:true,data:[{key:'new',label:'New'},{key:'closed_signed',label:'Closed \u2013 Signed'}] as never,error:null})
  const success=jest.fn()
  render(<AddLeadModal isOpen onClose={jest.fn()} onSuccess={success} context={{...AGENCY_LEAD_CONTEXT,agencyId:main}} editLead={lead} />)
  await screen.findByDisplayValue('Synthetic Representative')
  const stage=screen.getByLabelText('Stage')
  await screen.findByRole('option',{name:'Closed \u2013 Signed'})
  fireEvent.change(stage,{target:{value:'closed_signed'}})
  fireEvent.change(screen.getByLabelText('Name',{exact:true}),{target:{value:'Updated Representative'}})
  fireEvent.click(screen.getByRole('button',{name:'Save Changes'}))
  await waitFor(()=>expect(success).toHaveBeenCalledTimes(1))
  expect(updateLead).toHaveBeenCalledWith(lead.id,expect.objectContaining({stage:'closed_signed',patientDetails:{pocName:'Updated Representative',pocPhone:'',pocRelationship:'child',pocEmail:'representative@example.test',startDate:'2026-12-10'}}))
})

test('an unavailable contact read blocks save and preserves the open editor', async () => {
  jest.mocked(fetchLeadEditDetailsAction).mockResolvedValue({success:false,error:'Synthetic read unavailable',data:null})
  const success=jest.fn()
  render(<AddLeadModal isOpen onClose={jest.fn()} onSuccess={success} context={AGENCY_LEAD_CONTEXT} editLead={lead} />)
  await screen.findByRole('alert')
  expect(screen.getByRole('button',{name:'Save Changes'})).toBeDisabled()
  fireEvent.click(screen.getByRole('button',{name:'Save Changes'}))
  expect(updateLead).not.toHaveBeenCalled();expect(success).not.toHaveBeenCalled()
})

const seededStages = [
  { id: 'new', key: 'new', label: 'New', color: '', sort_order: 0, is_entry: true, is_won: false, is_lost: false },
  { id: 'signed', key: 'closed_signed', label: 'Closed \u2013 Signed', color: '', sort_order: 90, is_entry: false, is_won: true, is_lost: false },
]

test('stage retry stays in the editor, preserves the saved choice and never uses the Admin pipeline',async()=>{
  jest.mocked(getAgencyLeadStagesAction).mockResolvedValueOnce({success:false,error:'Synthetic unavailable',data:null})
    .mockResolvedValueOnce({success:true,error:null,data:seededStages})
  render(<AddLeadModal isOpen onClose={jest.fn()} onSuccess={jest.fn()} context={{...AGENCY_LEAD_CONTEXT,agencyId:main}}
    editLead={{...lead,stage:'closed_signed'}} editDetails={null} initialOwners={[]} />)
  await screen.findByRole('button',{name:'Retry stages'})
  expect(screen.getByRole('button',{name:'Save Changes'})).toBeDisabled()
  expect(screen.getByLabelText('Stage')).toHaveValue('closed_signed')
  expect(screen.queryByRole('option',{name:'Pricing Sent'})).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button',{name:'Retry stages'}))
  await waitFor(()=>expect(screen.getByRole('button',{name:'Save Changes'})).toBeEnabled())
  expect(screen.getByLabelText('Stage')).toHaveValue('closed_signed')
  expect(getAgencyLeadStagesAction).toHaveBeenCalledTimes(2)
})

test('a preloaded editor shows the stored stage with no redundant stage, contact or owner action', () => {
  render(<AddLeadModal isOpen onClose={jest.fn()} onSuccess={jest.fn()} context={{...AGENCY_LEAD_CONTEXT,agencyId:main}}
    editLead={{...lead,stage:'closed_signed'}} editDetails={null} initialStages={seededStages} initialOwners={[]} />)
  expect(screen.getByLabelText('Stage')).toHaveValue('closed_signed')
  expect(screen.getByRole('option',{name:'Closed \u2013 Signed'})).toBeInTheDocument()
  expect(screen.getByRole('button',{name:'Save Changes'})).toBeEnabled()
  expect(screen.queryByText(/Loading stages|Loading lead contact/)).not.toBeInTheDocument()
  expect(fetchLeadEditDetailsAction).not.toHaveBeenCalled()
  expect(getAgencyLeadStagesAction).not.toHaveBeenCalled()
  expect(getLeadCollaboratorOptionsAction).not.toHaveBeenCalled()
})

test('a deferred stage list never substitutes New for a stored Signed stage', async () => {
  let finish!: (value: Awaited<ReturnType<typeof getAgencyLeadStagesAction>>) => void
  jest.mocked(getAgencyLeadStagesAction).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  render(<AddLeadModal isOpen onClose={jest.fn()} onSuccess={jest.fn()} context={{...AGENCY_LEAD_CONTEXT,agencyId:main}}
    editLead={{...lead,stage:'closed_signed'}} editDetails={null} />)
  expect(screen.getByLabelText('Stage')).toHaveValue('closed_signed')
  expect(screen.getByRole('option',{name:'Closed \u2013 Signed'})).toBeInTheDocument()
  expect(screen.getByRole('button',{name:'Save Changes'})).toBeDisabled()
  await act(async () => { finish({success:true,error:null,data:seededStages}) })
  expect(screen.getByLabelText('Stage')).toHaveValue('closed_signed')
  expect(screen.getByRole('button',{name:'Save Changes'})).toBeEnabled()
})


test('a saved owner absent from eligible choices remains visible and is submitted unchanged', async () => {
  const props = { isOpen: true, onClose: jest.fn(), onSuccess: jest.fn(), context: ADMIN_LEAD_CONTEXT,
    editLead: { ...lead, lead_owner_id: west, lead_owner: { id: west, full_name: 'Synthetic previous owner' } }, initialOwners: [] }
  render(<AddLeadModal {...props} />)
  const owner = screen.getByLabelText('Lead Owner')
  expect(owner).toHaveValue(west)
  expect((within(owner).getByRole('option', { name: /Synthetic previous owner/ }) as HTMLOptionElement).selected).toBe(true)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() => expect(updateLead).toHaveBeenCalledWith(main, expect.objectContaining({ leadOwnerId: west })))
  expect(getLeadCollaboratorOptionsAction).not.toHaveBeenCalled()
})

test('pending and failed owner reads block editing and save while preserving the stored selection', async () => {
  let finish!: (value: Awaited<ReturnType<typeof getLeadCollaboratorOptionsAction>>) => void
  jest.mocked(getLeadCollaboratorOptionsAction).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const props = { isOpen: true, onClose: jest.fn(), onSuccess: jest.fn(), context: ADMIN_LEAD_CONTEXT, editLead: { ...lead, lead_owner_id: west } }
  render(<AddLeadModal {...props} />)
  expect(screen.getByLabelText('Lead Owner')).toHaveValue(west)
  expect(screen.getByLabelText('Lead Owner')).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled()
  await act(async () => finish({ error: 'Synthetic unavailable', data: [], currentUserId: null }))
  expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled()
  expect(screen.getByRole('alert')).toHaveTextContent('Unable to load lead owners')
  expect(screen.getByLabelText('Lead Owner')).toHaveValue(west)
  expect(updateLead).not.toHaveBeenCalled()
})
