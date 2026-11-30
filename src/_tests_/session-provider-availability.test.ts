/** @jest-environment node */
// Actual @auth/core decoder/session handling; a minimal Next adapter reproduces
// its server null-session and middleware cookie-forwarding behavior without a server.
jest.mock('server-only',()=>({}),{virtual:true})
jest.mock('react',()=>({cache:(fn:unknown)=>fn}))
jest.mock('next/headers',()=>({headers:jest.fn(async()=>new Headers())}))
jest.mock('@/lib/email',()=>({}))
jest.mock('@/lib/repositories/auth-identity',()=>({readOpaqueSession:jest.fn(),readCurrentIdentity:jest.fn(),authenticateCredentials:jest.fn(),revokeOpaqueSession:jest.fn()}))
jest.mock('next-auth/providers/credentials',()=>({__esModule:true,default:(options:object)=>({id:'credentials',type:'credentials',...options})}))
jest.mock('next-auth',()=>({
  __esModule:true,CredentialsSignin:class extends Error {},
  default:jest.fn((config:any)=>{
    const core=async(request:Request)=>{
      // Preserve native ESM import: next/jest rewrites ordinary TS import() to require().
      const {Auth}=await Function('return import("@auth/core")')()
      return Auth(request,{...config,basePath:'/api/auth',secret:'synthetic-auth-core-test-only-secret',trustHost:true,logger:{error:()=>{}}})
    }
    const sessionRequest=(cookie='__Secure-authjs.session-token=synthetic-opaque-cookie')=>new Request('https://app.example.test/api/auth/session',{headers:{cookie}})
    return {
      handlers:{GET:core,POST:core},signIn:jest.fn(),signOut:jest.fn(),
      auth:(...args:unknown[])=>typeof args[0]==='function'
        ? async(request:Request)=>{const result=await core(sessionRequest(request.headers.get('cookie')??''));const response=new Response(null,{headers:result.headers});response.headers.set('x-middleware-next','1');return response}
        : core(sessionRequest()).then(response=>response.json()),
    }
  }),
}))

import { NextRequest } from 'next/server'
import { GET } from '@/app/api/auth/[...nextauth]/route'
import { middleware } from '@/middleware'
import { getSession } from '@/lib/auth'
import { readOpaqueSession, readCurrentIdentity } from '@/lib/repositories/auth-identity'
import { SessionVerificationUnavailableError } from '@/lib/auth/session-diagnostics'

const uid='96000000-0000-4000-8000-000000000001'
const request=()=>new NextRequest('https://app.example.test/api/auth/session',{headers:{cookie:'__Secure-authjs.session-token=synthetic-opaque-cookie'}})
let errors:jest.SpyInstance
beforeEach(()=>{
  jest.clearAllMocks()
  errors=jest.spyOn(console,'error').mockImplementation(()=>{})
  jest.mocked(readOpaqueSession).mockResolvedValue({userId:uid,email:'synthetic@example.test',role:'admin',agencyId:null,fullName:'Synthetic',sessionToken:'synthetic-opaque-cookie',expiresAt:new Date(Date.now()+600000)} as any)
  jest.mocked(readCurrentIdentity).mockResolvedValue({id:uid,email:'synthetic@example.test',role:'admin',agency_id:null,is_active:true,agencyRoles:[]} as any)
})
afterEach(()=>errors.mockRestore())

test('real provider decode outage becomes 503 with no cleared cookie or leaked private cause',async()=>{
  jest.mocked(readOpaqueSession).mockRejectedValue(Object.assign(new Error('synthetic-private-database-details'),{code:'ECONNRESET'}))
  const response=await GET(request())
  expect(response.status).toBe(503)
  expect(response.headers.has('set-cookie')).toBe(false)
  expect(response.headers.has('location')).toBe(false)
  expect(JSON.stringify(await response.json())).not.toContain('synthetic-private-database-details')
  expect(errors.mock.calls).toEqual([['[auth] Session datastore verification failed',{stage:'opaque-session',reason:'connection'}]])
})

test('real rejected-cookie handling remains unchanged for genuinely invalid sessions',async()=>{
  jest.mocked(readOpaqueSession).mockResolvedValue(null)
  const response=await GET(request())
  expect(response.status).toBe(200)
  expect(await response.json()).toBeNull()
  expect(response.headers.get('set-cookie')).toContain('Max-Age=0')
})

test('verified provider sessions retain their normal response',async()=>{
  const response=await GET(request())
  expect(response.status).toBe(200)
  expect((await response.json()).user.id).toBe(uid)
  expect(response.headers.get('set-cookie')).not.toContain('Max-Age=0')
})

test('middleware cannot forward a request or provider cookie cleanup after an outage',async()=>{
  jest.mocked(readOpaqueSession).mockRejectedValue(new Error('synthetic private failure'))
  const response=await middleware(request(),{} as any)
  expect(response!.status).toBe(503)
  expect(response!.headers.has('set-cookie')).toBe(false)
  expect(response!.headers.has('x-middleware-next')).toBe(false)
})

test('healthy middleware behavior is preserved',async()=>{
  const response=await middleware(request(),{} as any)
  expect(response!.headers.get('x-middleware-next')).toBe('1')
})

test('protected server reads throw unavailable rather than returning a false logged-out result',async()=>{
  jest.mocked(readOpaqueSession).mockRejectedValue(new Error('synthetic private failure'))
  await expect(getSession()).rejects.toBeInstanceOf(SessionVerificationUnavailableError)
  expect(readCurrentIdentity).not.toHaveBeenCalled()
})

test('server null remains reserved for rejected sessions; healthy reads still validate current identity',async()=>{
  jest.mocked(readOpaqueSession).mockResolvedValueOnce(null)
  expect(await getSession()).toBeNull()
  expect(readCurrentIdentity).not.toHaveBeenCalled()
  expect(await getSession()).toMatchObject({user:{id:uid},profile:{is_active:true}})
  expect(readCurrentIdentity).toHaveBeenCalledWith(uid)
})

test('current-profile outages also remain unavailable and never expose raw errors',async()=>{
  jest.mocked(readCurrentIdentity).mockRejectedValue(Object.assign(new Error('synthetic private profile details'),{code:'ETIMEDOUT'}))
  await expect(getSession()).rejects.toBeInstanceOf(SessionVerificationUnavailableError)
  expect(errors.mock.calls).toEqual([['[auth] Session datastore verification failed',{stage:'current-identity',reason:'connection'}]])
})
