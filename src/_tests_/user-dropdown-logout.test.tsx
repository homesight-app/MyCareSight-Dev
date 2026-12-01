import { fireEvent, render, screen } from '@testing-library/react'
import UserDropdown from '@/components/UserDropdown'
jest.mock('next/navigation',()=>({usePathname:()=>'/pages/agency/leads'}))
jest.mock('@/app/actions/auth',()=>({signOut:'/synthetic-logout'}))
jest.mock('@/components/ChangePasswordModal',()=>()=>null)
test('the shared header puts the existing sign-out action immediately below Change Password',()=>{
  render(<UserDropdown user={{email:'synthetic@example.test'}} profile={{full_name:'Synthetic Admin',role:'company_owner'}} profileUrl="/pages/agency/profile" changePasswordUrl="/pages/auth/change-password"/>)
  fireEvent.click(screen.getByRole('button',{name:/Synthetic Admin/}))
  const buttons=screen.getAllByRole('button')
  expect(buttons.map(b=>b.textContent)).toEqual(expect.arrayContaining(['Change Password','Logout']))
  const change=screen.getByRole('button',{name:'Change Password'}),logout=screen.getByRole('button',{name:'Logout'})
  expect(change.nextElementSibling).toBe(logout.closest('form'))
  expect(logout).toHaveAttribute('type','submit')
  expect(logout.closest('form')).toHaveAttribute('action','/synthetic-logout')
})
