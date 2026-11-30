/** @jest-environment node */
import { markSessionVerificationUnavailable, withSessionVerificationAvailability, sessionUnavailableResponse } from '@/lib/auth/session-availability'
import { SessionVerificationUnavailableError } from '@/lib/auth/session-diagnostics'
import { withSessionConnectionRetry } from '@/lib/auth/session-connection'
jest.mock('server-only',()=>({}),{virtual:true})

test('provider null-session fallback is surfaced as unavailable instead of being accepted as logged out',async()=>{
  await expect(withSessionVerificationAvailability(async()=>{markSessionVerificationUnavailable();return null})).rejects.toBeInstanceOf(SessionVerificationUnavailableError)
  expect(await withSessionVerificationAvailability(async()=>null)).toBeNull()
})

test('concurrent invocations cannot share outage state or retain it for later requests',async()=>{
  let finish!:()=>void
  const blocked=new Promise<void>(resolve=>{finish=resolve})
  const first=withSessionVerificationAvailability(async()=>{markSessionVerificationUnavailable();await blocked;return null})
  expect(await withSessionVerificationAvailability(async()=>({verified:true}))).toEqual({verified:true})
  finish()
  await expect(first).rejects.toBeInstanceOf(SessionVerificationUnavailableError)
  markSessionVerificationUnavailable() // Outside a request must not affect later work.
  expect(await withSessionVerificationAvailability(async()=>null)).toBeNull()
})

test('unavailable response contains no provider cookie cleanup, redirect, identity or private error',async()=>{
  const result=sessionUnavailableResponse()
  expect(result.status).toBe(503)
  expect(result.headers.has('set-cookie')).toBe(false)
  expect(result.headers.has('location')).toBe(false)
  expect(result.headers.get('cache-control')).toBe('no-store, private')
  expect(await result.json()).toEqual({status:'unavailable',message:'Session verification is temporarily unavailable. Please retry.'})
})

test.each(['28P01','42501','SELF_SIGNED_CERT_IN_CHAIN','23514',undefined])('does not retry non-transport session read failure %s',async code=>{
  const error=Object.assign(new Error('synthetic private message'),{code}),read=jest.fn().mockRejectedValue(error)
  await expect(withSessionConnectionRetry(read)).rejects.toBe(error)
  expect(read).toHaveBeenCalledTimes(1)
})

test('a rejected-session result is never retried',async()=>{
  const read=jest.fn(async()=>null)
  expect(await withSessionConnectionRetry(read)).toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
})
