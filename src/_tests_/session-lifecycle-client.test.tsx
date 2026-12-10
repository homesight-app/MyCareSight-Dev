import { act, fireEvent, render, screen } from '@testing-library/react'
import { SessionLifecycle } from '@/components/SessionLifecycle'

jest.mock('next/navigation', () => ({ usePathname: () => '/pages/agency/clients' }))
const deadline = () => ({ serverNow: Date.now(), expiresAt: Date.now() + 45 * 60_000, absoluteExpiresAt: Date.now() + 8 * 60 * 60_000 })
const ok = () => ({ ok: true, status: 200, json: async () => deadline() })
const originalFetch = global.fetch
let warning: jest.SpyInstance
let fetchMock: jest.Mock
beforeEach(() => {
  jest.useFakeTimers()
  warning = jest.spyOn(console, 'warn').mockImplementation(() => {})
  fetchMock = jest.fn().mockResolvedValue(ok())
  global.fetch = fetchMock
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
})
afterEach(() => { jest.useRealTimers(); warning.mockRestore(); global.fetch = originalFetch })
async function mount() {
  const result = render(<SessionLifecycle><input aria-label="Synthetic draft" /></SessionLifecycle>)
  await act(async () => {})
  return result
}
const stalled = (_url: unknown, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
  init.signal?.addEventListener('abort', () => reject(new DOMException('synthetic private failure', 'AbortError')), { once: true })
})

test('a two-hour server deadline warns after 115 idle minutes without healthy polling',async()=>{
  const start=Date.now(), value={serverNow:start,expiresAt:start+120*60_000,absoluteExpiresAt:start+8*60*60_000}
  fetchMock.mockResolvedValue({ok:true,status:200,json:async()=>({...value,serverNow:Date.now()})})
  await mount()
  await act(async()=>{jest.advanceTimersByTime(115*60_000-1000)})
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(fetchMock).toHaveBeenCalledTimes(1)
  await act(async()=>{jest.advanceTimersByTime(1000)})
  expect(screen.getByRole('heading',{name:'Your session is about to end'})).toBeVisible()
  expect(screen.getByRole('status')).toHaveTextContent('5 minutes')
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

test('a ten-second timeout emits only a safe classification and recovers with one automatic GET', async () => {
  fetchMock.mockImplementationOnce(stalled)
  await mount()
  await act(async () => { jest.advanceTimersByTime(9999) })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  await act(async () => { jest.advanceTimersByTime(1) })
  expect(screen.getByRole('dialog')).toBeVisible()
  expect(warning.mock.calls).toEqual([['[auth] Session lifecycle check unavailable', { stage: 'timeout', method: 'GET' }]])
  await act(async () => { jest.advanceTimersByTime(5000) })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(fetchMock).toHaveBeenCalledTimes(2)
  expect(fetchMock.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true)
  await act(async () => { jest.advanceTimersByTime(60_000) })
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

const outage = () => ({ok:false,status:503,json:async()=>({status:'unavailable',stage:'session-read'})})
test('a persistent datastore outage stays blocked and stops after two automatic GETs',async()=>{
  fetchMock.mockImplementation(outage)
  await mount()
  await act(async()=>{jest.advanceTimersByTime(5000)})
  expect(fetchMock).toHaveBeenCalledTimes(2)
  await act(async()=>{jest.advanceTimersByTime(10_000)})
  expect(fetchMock).toHaveBeenCalledTimes(3)
  await act(async()=>{jest.advanceTimersByTime(5*60_000)})
  expect(fetchMock).toHaveBeenCalledTimes(3)
  expect(screen.getByRole('heading',{name:'Session verification unavailable'})).toBeVisible()
  expect(fetchMock.mock.calls.every(([,init])=>init.method==='GET')).toBe(true)
  fetchMock.mockResolvedValueOnce(ok())
  fireEvent.click(screen.getByRole('button',{name:'Retry verification'}))
  await act(async()=>{})
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test.each(['configuration','origin'])('does not automatically retry %s failures',async stage=>{
  fetchMock.mockResolvedValue({ok:false,status:503,json:async()=>({status:'unavailable',stage})})
  await mount()
  await act(async()=>{jest.advanceTimersByTime(60_000)})
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('heading',{name:'Session verification unavailable'})).toBeVisible()
})

test('hidden tabs cancel recovery checks and returning verifies without sending activity',async()=>{
  let visible=true
  Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>visible?'visible':'hidden'})
  try{
    fetchMock.mockImplementation(outage)
    await mount()
    visible=false
    fireEvent(document,new Event('visibilitychange'))
    await act(async()=>{jest.advanceTimersByTime(60_000)})
    expect(fetchMock).toHaveBeenCalledTimes(1)
    fetchMock.mockResolvedValueOnce(ok())
    visible=true
    fireEvent(document,new Event('visibilitychange'))
    await act(async()=>{jest.advanceTimersByTime(250)})
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([,init])=>init.method)).toEqual(['GET','GET'])
  }finally{delete (document as unknown as {visibilityState?:string}).visibilityState}
})

test('automatic recovery does not discard an unsaved draft or replay a failed activity POST',async()=>{
  const fixed=deadline()
  fetchMock.mockImplementation(async()=>({ok:true,status:200,json:async()=>({...fixed,serverNow:Date.now()})}))
  await mount()
  fireEvent.change(screen.getByLabelText('Synthetic draft'),{target:{value:'Synthetic unsaved draft'}})
  await act(async()=>{jest.advanceTimersByTime(40*60_000)})
  expect(screen.getByRole('button',{name:'Stay signed in'})).toBeVisible()
  fetchMock.mockResolvedValueOnce({ok:false,status:503,json:async()=>({status:'unavailable',stage:'activity-write'})})
  fireEvent.click(screen.getByRole('button',{name:'Stay signed in'}))
  await act(async()=>{})
  expect(screen.getByRole('heading',{name:'Session verification unavailable'})).toBeVisible()
  await act(async()=>{jest.advanceTimersByTime(5000)})
  expect(fetchMock.mock.calls.map(([,init])=>init.method)).toEqual(['GET','GET','POST','GET'])
  expect(screen.getByLabelText('Synthetic draft')).toHaveValue('Synthetic unsaved draft')
  // The failed POST was not replayed: the original idle deadline still requires its warning.
  expect(screen.getByRole('heading',{name:'Your session is about to end'})).toBeVisible()
})

test.each([
  ['network', () => Promise.reject(new Error('synthetic private provider details')), undefined],
  ['http', () => Promise.resolve({ ok: false, status: 403 }), 403],
  ['response', () => Promise.resolve({ ok: true, status: 200, json: async () => ({ private: 'never log this' }) }), 200],
])('classifies %s without raw errors, body contents, identities or credentials', async (stage, result, httpStatus) => {
  fetchMock.mockImplementationOnce(result as any)
  await mount()
  expect(screen.getByRole('heading', { name: 'Session verification unavailable' })).toBeVisible()
  expect(warning.mock.calls).toEqual([['[auth] Session lifecycle check unavailable', { stage, method: 'GET', ...(httpStatus ? { httpStatus } : {}) }]])
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('later verification keeps its ten-second budget and cleanup cancellation is silent', async () => {
  const view = await mount()
  fetchMock.mockImplementationOnce(stalled)
  fireEvent(window, new Event('focus'))
  await act(async () => { jest.advanceTimersByTime(250) })
  await act(async () => { jest.advanceTimersByTime(10_000) })
  expect(warning).toHaveBeenCalledWith('[auth] Session lifecycle check unavailable', { stage: 'timeout', method: 'GET' })
  warning.mockClear()
  fetchMock.mockImplementationOnce(stalled)
  fireEvent.click(screen.getByRole('button', { name: 'Retry verification' }))
  await act(async () => {})
  view.unmount()
  await act(async () => {})
  expect(warning).not.toHaveBeenCalled()
  expect(jest.getTimerCount()).toBe(0)
})
