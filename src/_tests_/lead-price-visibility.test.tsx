import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { convertStoredPatientLeadToClientAction, archiveLead } from '@/app/actions/leads'
import type { ComponentProps } from 'react'
import LeadDetailContent from '@/components/LeadDetailContent'
import { AGENCY_LEAD_CONTEXT, ADMIN_LEAD_CONTEXT } from '@/lib/constants/lead-configs'

const router={push:jest.fn(),refresh:jest.fn()}
jest.mock('next/navigation',()=>({useRouter:()=>router,useSearchParams:()=>new URLSearchParams()}))
jest.mock('@/app/actions/leads',()=>({convertStoredPatientLeadToClientAction:jest.fn(),archiveLead:jest.fn()}))
// This is a client-component test; stage recovery belongs to the mocked server
// boundary rather than importing Next's cache/auth/database runtime into jsdom.
jest.mock('@/app/actions/agency-lead-stages',()=>({getAgencyLeadStagesAction:jest.fn()}))
jest.mock('@/components/AddLeadModal',()=>()=>null)
jest.mock('@/components/AddNewClientModal',()=>()=>null)
jest.mock('@/components/LeadSignedModal',()=>()=>null)
jest.mock('@/components/LeadCollectRetainerModal',()=>()=>null)
jest.mock('@/components/ConvertToAgencyPromptModal',()=>()=>null)
jest.mock('@/components/LeadDocumentsTab',()=>()=>null)

const lead: ComponentProps<typeof LeadDetailContent>['lead']={
  id:'99000000-0000-4000-8000-000000000001',agency_id:'99000000-0000-4000-8000-000000000002',
  lead_type:'patient',contact_first_name:'Synthetic',contact_last_name:'Lead',contact_email:null,contact_phone:null,
  company_name:null,service_type:'other',stage:'new',source:'Phone',price:30,retainer_amount:null,retainer_paid_date:null,
  installments:null,installment_amount:null,signed_date:null,notes:null,converted_agency_id:null,converted_client_id:null,
  converted_at:null,status:'active',created_at:'2026-01-01T00:00:00Z',contact_address1:null,contact_address2:null,
  contact_city:null,contact_state:null,contact_zip:null,converted_agency:null,lead_owner_id:null,proposal_sent_date:null,
  service_states:[],branch_id:'99000000-0000-4000-8000-000000000003',branch_name:'Main Branch',
}

test('a signed lead has one Edit, a clear next-step explanation, and one archive action that honors failures',async()=>{
  router.push.mockClear()
  jest.mocked(archiveLead).mockResolvedValueOnce({error:'Synthetic archival unavailable'}).mockResolvedValueOnce({error:null})
  render(<LeadDetailContent lead={{...lead,stage:'closed_signed'}} context={AGENCY_LEAD_CONTEXT} notes={[]} tasks={[]} documents={[]} currentUserId="synthetic-user" />)
  expect(screen.getAllByRole('button',{name:'Edit'})).toHaveLength(1)
  expect(screen.getByText(/Archiving preserves the Signed outcome/)).toBeVisible()
  expect(screen.getAllByRole('button',{name:'Archive Lead'})).toHaveLength(1)
  fireEvent.click(screen.getByRole('button',{name:'Archive Lead'}))
  await screen.findByRole('alert')
  expect(router.push).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'Archive Lead'}))
  await waitFor(()=>expect(router.push).toHaveBeenCalledWith('/pages/agency/leads'))
})

test.each([true,false])('agency lead details hide Price regardless of branch support=%s',branchesEnabled=>{
  render(<LeadDetailContent lead={lead} context={AGENCY_LEAD_CONTEXT} notes={[]} tasks={[]} documents={[]}
    currentUserId="synthetic-user" branchesEnabled={branchesEnabled} />)
  expect(screen.queryByText('Price')).not.toBeInTheDocument()
  expect(screen.queryByText('$30')).not.toBeInTheDocument()
})

test('platform lead details keep their existing Price/billing display',()=>{
  render(<LeadDetailContent lead={{...lead,lead_type:'agency'}} context={ADMIN_LEAD_CONTEXT} notes={[]} tasks={[]} documents={[]}
    currentUserId="synthetic-user" />)
  expect(screen.getByText('Price')).toBeVisible()
  expect(screen.getByText('$30')).toBeVisible()
})

test('conversion goes straight to the returned client profile without a client-entry dialog',async()=>{
  router.push.mockClear()
  jest.mocked(convertStoredPatientLeadToClientAction).mockResolvedValue({success:true,patient:{id:'new-client'}})
  render(<LeadDetailContent lead={lead} context={AGENCY_LEAD_CONTEXT} notes={[]} tasks={[]} documents={[]} currentUserId="synthetic-user" />)
  fireEvent.click(screen.getByRole('button',{name:'Convert to Client'}))
  await waitFor(()=>expect(router.push).toHaveBeenCalledWith('/pages/agency/clients/new-client'))
  expect(convertStoredPatientLeadToClientAction).toHaveBeenLastCalledWith({leadId:lead.id,confirmPossibleDuplicate:false})
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('a possible duplicate is an inline exception requiring an explicit override',async()=>{
  router.push.mockClear()
  jest.mocked(convertStoredPatientLeadToClientAction).mockResolvedValueOnce({success:false,requiresDuplicateConfirmation:true,error:'Synthetic duplicate warning'})
    .mockResolvedValueOnce({success:true,patient:{id:'confirmed-client'}})
  render(<LeadDetailContent lead={lead} context={AGENCY_LEAD_CONTEXT} notes={[]} tasks={[]} documents={[]} currentUserId="synthetic-user" />)
  fireEvent.click(screen.getByRole('button',{name:'Convert to Client'}))
  await screen.findByRole('alert')
  expect(router.push).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'Create separate client anyway'}))
  await waitFor(()=>expect(router.push).toHaveBeenCalledWith('/pages/agency/clients/confirmed-client'))
  expect(convertStoredPatientLeadToClientAction).toHaveBeenLastCalledWith({leadId:lead.id,confirmPossibleDuplicate:true})
})
