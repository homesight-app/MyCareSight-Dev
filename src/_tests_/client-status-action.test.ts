/** @jest-environment node */
import { changeClientStatusAction, cancelClientStatusScheduleAction } from '@/app/actions/client-status'
import { changeClientStatus } from '@/lib/repositories/client-status'
import { cancelClientStatusSchedule } from '@/lib/repositories/client-status-schedules'
import { revalidatePath } from 'next/cache'
jest.mock('@/lib/repositories/client-status',()=>({changeClientStatus:jest.fn()}))
jest.mock('@/lib/repositories/client-status-schedules',()=>({cancelClientStatusSchedule:jest.fn()}))
jest.mock('@/lib/repositories/agency-branches',()=>({BranchError:class BranchError extends Error {}}))
jest.mock('next/cache',()=>({revalidatePath:jest.fn(),revalidateTag:jest.fn()}))
const input={patientId:'97000000-0000-4000-8000-000000000003',expectedStatus:'active',status:'on_hold',reason:'Synthetic reason',endDate:'2026-11-20'}
beforeEach(()=>jest.resetAllMocks())
test('returns field errors without attempting a mutation',async()=>{
  expect(await changeClientStatusAction({...input,reason:' '})).toMatchObject({success:false,fieldErrors:{reason:expect.any(Array)}})
  expect(changeClientStatus).not.toHaveBeenCalled()
})
test('keeps committed save successful when cache invalidation fails',async()=>{
  jest.mocked(changeClientStatus).mockResolvedValue({status:'on_hold',changed:true,serviceEndDate:'2026-11-20'})
  jest.mocked(revalidatePath).mockImplementation(()=>{throw new Error('Synthetic cache failure')})
  expect(await changeClientStatusAction(input)).toEqual({success:true,status:'on_hold',changed:true,serviceEndDate:'2026-11-20'})
  expect(changeClientStatus).toHaveBeenCalledTimes(1)
})
test('suppresses raw provider failures and never retries a mutation',async()=>{
  jest.mocked(changeClientStatus).mockRejectedValue(new Error('Synthetic private provider details'))
  const result=await changeClientStatusAction(input)
  expect(result).toEqual({success:false,error:'Unable to change client status. Refresh before retrying.'})
  expect(changeClientStatus).toHaveBeenCalledTimes(1)
})

test('cancellation validates identifiers and suppresses raw failures without replay',async()=>{
  expect((await cancelClientStatusScheduleAction({patientId:input.patientId,scheduleId:'invalid'})).success).toBe(false)
  expect(cancelClientStatusSchedule).not.toHaveBeenCalled()
  jest.mocked(cancelClientStatusSchedule).mockRejectedValue(new Error('Synthetic private cancellation details'))
  expect(await cancelClientStatusScheduleAction({patientId:input.patientId,scheduleId:input.patientId}))
    .toEqual({success:false,error:'Unable to cancel scheduled status change. Refresh before retrying.'})
  expect(cancelClientStatusSchedule).toHaveBeenCalledTimes(1)
})

test('a committed cancellation succeeds even if invalidation is unavailable',async()=>{
  const result={status:'active' as const,serviceEndDate:null,changed:true,pendingChange:null}
  jest.mocked(cancelClientStatusSchedule).mockResolvedValue(result)
  jest.mocked(revalidatePath).mockImplementation(()=>{throw new Error('Synthetic cache failure')})
  expect(await cancelClientStatusScheduleAction({patientId:input.patientId,scheduleId:input.patientId})).toEqual({success:true,...result})
})
