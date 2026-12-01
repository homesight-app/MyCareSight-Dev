import AgencyHome from '@/app/pages/agency/page'
import * as q from '@/lib/supabase/query'
jest.mock('server-only',()=>({}),{virtual:true})
jest.mock('@/lib/auth',()=>({getSession:async()=>({user:{id:'synthetic-user'},profile:{role:'company_owner',agency_id:'synthetic-agency'}})}))
jest.mock('@/lib/repositories/notification-lifecycle',()=>({readRecentOwnNotifications:jest.fn()}))
jest.mock('@/lib/supabase/query',()=>({getStaffMembersByAgencyId:jest.fn()}))
jest.mock('next/navigation',()=>({redirect:(path:string)=>{throw Error('REDIRECT:'+path)}}))
test('agency root redirects administrators to Leads before querying the retired Home dashboard',async()=>{
  await expect(AgencyHome()).rejects.toThrow('REDIRECT:/pages/agency/leads')
  expect(q.getStaffMembersByAgencyId).not.toHaveBeenCalled()
})
