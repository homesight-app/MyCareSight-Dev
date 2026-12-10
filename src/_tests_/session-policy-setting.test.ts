/** @jest-environment node */
import { configuredSessionIdleSeconds } from '@/lib/auth/session-policy.server'
jest.mock('server-only',()=>({}),{virtual:true})
const prior=process.env.SESSION_IDLE_TIMEOUT_MINUTES
afterAll(()=>{if(prior===undefined)delete process.env.SESSION_IDLE_TIMEOUT_MINUTES;else process.env.SESSION_IDLE_TIMEOUT_MINUTES=prior})
test('defaults to two hours and accepts a bounded runtime minutes setting',()=>{
  delete process.env.SESSION_IDLE_TIMEOUT_MINUTES
  expect(configuredSessionIdleSeconds()).toBe(7200)
  for(const minutes of ['10','120','480']){process.env.SESSION_IDLE_TIMEOUT_MINUTES=minutes;expect(configuredSessionIdleSeconds()).toBe(Number(minutes)*60)}
})
test.each(['','0','5','9','481','9999','120.5','2h',' 120','-1'])('rejects invalid policy %p without echoing its value',value=>{
  process.env.SESSION_IDLE_TIMEOUT_MINUTES=value
  expect(configuredSessionIdleSeconds).toThrow('Invalid session idle timeout configuration.')
})
