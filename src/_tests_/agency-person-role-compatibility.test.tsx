/** @jest-environment jsdom */
import {render,screen,cleanup} from '@testing-library/react'
import {officerRoleRows} from '@/lib/constants/agency-people'
import AgencyKeyStaffSection from '@/components/AgencyKeyStaffSection'
import AgencyOnboardingForm from '@/components/AgencyOnboardingForm'
import type {AgencyKeyStaff} from '@/app/actions/query-bridge'
jest.mock('next/navigation',()=>({useRouter:()=>({refresh:jest.fn()})}))
jest.mock('@/app/actions/agency-onboarding',()=>({saveKeyStaffAdmin:jest.fn(),removeKeyStaff:jest.fn(),addMemberOwner:jest.fn(),updateMemberOwner:jest.fn(),submitOnboardingForm:jest.fn()}))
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
