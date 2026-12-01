import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import ClientRecordNavigation from '@/components/ClientRecordNavigation'
import { readClientNavigationAction } from '@/app/actions/client-navigation'
const push=jest.fn()
jest.mock('next/navigation',()=>({useRouter:()=>({push})}))
jest.mock('@/app/actions/client-navigation',()=>({readClientNavigationAction:jest.fn()}))
jest.mock('@/components/Modal',()=>({__esModule:true,default:({onClose,children}:{onClose:()=>void;children:React.ReactNode})=><div><button onClick={onClose}>Close picker</button>{children}</div>}))
const client={id:'97000000-0000-4000-8000-000000000001',first_name:'Synthetic',last_name:'Client',previous_client_id:null,next_client_id:'97000000-0000-4000-8000-000000000002'}
beforeEach(()=>jest.clearAllMocks())
test('unopened navigation needs no action and Next preserves the selected tab',()=>{
  render(<ClientRecordNavigation client={client} tab="contracts"/>)
  expect(readClientNavigationAction).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'Next client'}))
  expect(push).toHaveBeenCalledWith('/pages/agency/clients/97000000-0000-4000-8000-000000000002?tab=contracts')
})
test('closing an in-flight picker restores navigation and ignores its late result',async()=>{
  let finish!:(value:Awaited<ReturnType<typeof readClientNavigationAction>>)=>void
  jest.mocked(readClientNavigationAction).mockReturnValue(new Promise(resolve=>{finish=resolve}))
  render(<ClientRecordNavigation client={client} tab="overview"/>)
  fireEvent.click(screen.getByRole('button',{name:/Choose client:/}))
  await waitFor(()=>expect(readClientNavigationAction).toHaveBeenCalledTimes(1))
  expect(screen.getByRole('button',{name:'Next client'})).toBeDisabled()
  fireEvent.click(screen.getByRole('button',{name:'Close picker'}))
  expect(screen.getByRole('button',{name:'Next client'})).toBeEnabled()
  await act(async()=>{finish({success:true,data:{rows:[],totalCount:0,previousId:null,nextId:null}})})
  expect(screen.getByRole('button',{name:'Next client'})).toBeEnabled()
})
