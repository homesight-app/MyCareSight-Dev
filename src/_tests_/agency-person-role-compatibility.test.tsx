/** @jest-environment jsdom */
import {render,screen,cleanup,fireEvent,within,waitFor} from '@testing-library/react'
import {saveKeyStaffAdmin} from '@/app/actions/agency-onboarding'
import {toast} from 'sonner'
import {officerRoleRows} from '@/lib/constants/agency-people'
import AgencyKeyStaffSection from '@/components/AgencyKeyStaffSection'
import AgencyOnboardingForm from '@/components/AgencyOnboardingForm'
import type {AgencyKeyStaff} from '@/app/actions/query-bridge'
jest.mock('next/navigation',()=>({useRouter:()=>({refresh:jest.fn()})}))
jest.mock('@/app/actions/agency-onboarding',()=>({saveKeyStaffAdmin:jest.fn(),removeKeyStaff:jest.fn(),addMemberOwner:jest.fn(),updateMemberOwner:jest.fn(),submitOnboardingForm:jest.fn()}))
jest.mock('sonner',()=>({toast:{success:jest.fn()}}))
afterEach(cleanup)
const person={id:'65000000-0000-4000-8000-000000000010',agency_id:'65000000-0000-4000-8000-000000000001',
  officer_role:'president',officer_roles:['president','secretary','member_owner'],full_legal_name:'Synthetic Multi Officer',
  telephone:'2025550100',email:'officer@example.invalid',status:'active'} as AgencyKeyStaff
test('role projection retains legacy primary roles, unions array roles once and keeps the canonical record ID',()=>{
  expect(officerRoleRows([person]).map(row=>[row.id,row.officer_role])).toEqual([
    [person.id,'president'],[person.id,'secretary'],[person.id,'member_owner']])
  expect(officerRoleRows([{id:person.id,officer_role:'president'}])).toEqual([{id:person.id,officer_role:'president'}])
  expect(officerRoleRows([{officer_role:null,officer_roles:[]}])).toEqual([])
})
test('Organization shows a consolidated person in each officer and owner position',()=>{
  render(<AgencyKeyStaffSection agencyId={person.agency_id} keyStaff={[person]}/> )
  expect(screen.getAllByText(person.full_legal_name!)).toHaveLength(3)
  expect(screen.getByRole('button',{name:'President'})).toBeDefined()
  expect(screen.getByRole('button',{name:'Secretary'})).toBeDefined()
})
test('onboarding initializes each consolidated officer and owner field from the same record',()=>{
  render(<AgencyOnboardingForm tokenValue="synthetic-token" agency={null} keyStaff={[person]}/> )
  expect(screen.getAllByDisplayValue(person.full_legal_name!)).toHaveLength(3)
  expect(screen.getAllByDisplayValue(person.email!)).toHaveLength(3)
})

test('Organization distinguishes adding a role from editing the shared person and confirms preservation',async()=>{
  const notice='Role added to the existing person. Their personal and licensing details were retained.'
  jest.mocked(saveKeyStaffAdmin).mockResolvedValue({error:null,data:person,notice})
  render(<AgencyKeyStaffSection agencyId={person.agency_id} keyStaff={[person]}/> )
  const addSection=screen.getByRole('button',{name:'Vice President'}).parentElement!.parentElement!.parentElement!
  fireEvent.click(within(addSection).getByRole('button',{name:'Add'}))
  fireEvent.click(within(addSection).getByRole('button',{name:'Save'}))
  await waitFor(()=>expect(toast.success).toHaveBeenCalledWith(notice))
  expect(saveKeyStaffAdmin).toHaveBeenLastCalledWith(person.agency_id,'vice_president',expect.any(Object),undefined)
  const editSection=screen.getByRole('button',{name:'President'}).parentElement!.parentElement!.parentElement!
  fireEvent.click(within(editSection).getByRole('button',{name:'Edit'}))
  fireEvent.click(within(editSection).getByRole('button',{name:'Save'}))
  await waitFor(()=>expect(saveKeyStaffAdmin).toHaveBeenLastCalledWith(person.agency_id,'president',expect.any(Object),person.id))
})

test('an open Organization editor retains its original person target across a prop refresh',async()=>{
  jest.mocked(saveKeyStaffAdmin).mockClear()
  jest.mocked(saveKeyStaffAdmin).mockResolvedValue({error:'Person changed. Refresh before saving.',data:null})
  const {rerender}=render(<AgencyKeyStaffSection agencyId={person.agency_id} keyStaff={[person]}/> )
  const section=screen.getByRole('button',{name:'President'}).parentElement!.parentElement!.parentElement!
  fireEvent.click(within(section).getByRole('button',{name:'Edit'}))
  rerender(<AgencyKeyStaffSection agencyId={person.agency_id} keyStaff={[{...person,id:'65000000-0000-4000-8000-000000000099'}]}/> )
  fireEvent.click(within(section).getByRole('button',{name:'Save'}))
  await waitFor(()=>expect(saveKeyStaffAdmin).toHaveBeenLastCalledWith(person.agency_id,'president',expect.any(Object),person.id))
  expect(await screen.findByText('Person changed. Refresh before saving.')).toBeDefined()
})
