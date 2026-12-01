/** @jest-environment node */
import { changeClientStatusAction } from '@/app/actions/client-status'
import { changeClientStatus } from '@/lib/repositories/client-status'
import { revalidatePath } from 'next/cache'
jest.mock('@/lib/repositories/client-status',()=>({changeClientStatus:jest.fn()}))
jest.mock('@/lib/repositories/agency-branches',()=>({BranchError:class BranchError extends Error {}}))
jest.mock('next/cache',()=>({revalidatePath:jest.fn(),revalidateTag:jest.fn()}))
const input={patientId:'97000000-0000-4000-8000-000000000003',expectedStatus:'active',status:'on_hold',reason:'Synthetic reason'}
beforeEach(()=>jest.resetAllMocks())
test('returns field errors without attempting a mutation',async()=>{
  expect(await changeClientStatusAction({...input,reason:' '})).toMatchObject({success:false,fieldErrors:{reason:expect.any(Array)}})
  expect(changeClientStatus).not.toHaveBeenCalled()
})
test('keeps committed save successful when cache invalidation fails',async()=>{
  jest.mocked(changeClientStatus).mockResolvedValue({status:'on_hold',changed:true})
  jest.mocked(revalidatePath).mockImplementation(()=>{throw new Error('Synthetic cache failure')})
  expect(await changeClientStatusAction(input)).toEqual({success:true,status:'on_hold',changed:true})
  expect(changeClientStatus).toHaveBeenCalledTimes(1)
})
test('suppresses raw provider failures and never retries a mutation',async()=>{
  jest.mocked(changeClientStatus).mockRejectedValue(new Error('Synthetic private provider details'))
  const result=await changeClientStatusAction(input)
  expect(result).toEqual({success:false,error:'Unable to change client status. Refresh before retrying.'})
  expect(changeClientStatus).toHaveBeenCalledTimes(1)
})
