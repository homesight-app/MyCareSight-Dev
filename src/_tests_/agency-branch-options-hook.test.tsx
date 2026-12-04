import { StrictMode, type ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { AgencyBranchOptionsProvider, useAgencyBranchOptions, type AgencyBranchOptionsResult } from '@/hooks/useAgencyBranchOptions'
import { branchOptionsAction } from '@/app/actions/agency-branches'
jest.mock('@/app/actions/agency-branches', () => ({ branchOptionsAction: jest.fn() }))

const first: AgencyBranchOptionsResult = { success: true, data: [{ id: 'synthetic-main', name: 'Main', status: 'active', is_default: true }] }
const second: AgencyBranchOptionsResult = { success: true, data: [{ id: 'synthetic-west', name: 'West', status: 'active', is_default: true }] }
const failure: AgencyBranchOptionsResult = { success: false, error: 'Unable to load branches.' }
const strict = ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>
beforeEach(() => { jest.clearAllMocks(); jest.mocked(branchOptionsAction).mockResolvedValue(second) })

test('new server seeds replace choices without fetching, including after a manual retry', async () => {
  const { result, rerender } = renderHook(({ seed }: { seed: AgencyBranchOptionsResult }) => useAgencyBranchOptions(true, seed), { initialProps: { seed: first as AgencyBranchOptionsResult }, wrapper: strict })
  expect(result.current).toMatchObject({ result: first, loading: false })
  expect(branchOptionsAction).not.toHaveBeenCalled()
  act(() => result.current.retry())
  await waitFor(() => expect(result.current.result).toBe(second))
  expect(branchOptionsAction).toHaveBeenCalledTimes(1)
  rerender({ seed: failure })
  expect(result.current).toMatchObject({ result: failure, loading: false })
  rerender({ seed: first })
  expect(result.current.result).toBe(first)
  expect(branchOptionsAction).toHaveBeenCalledTimes(1)
})

test('seeded failures wait for an explicit retry, which updates all consumers once', async () => {
  let parent: ReturnType<typeof useAgencyBranchOptions>
  function Wrapper({ children }: { children: ReactNode }) {
    parent = useAgencyBranchOptions(true, failure)
    return <AgencyBranchOptionsProvider value={parent}>{children}</AgencyBranchOptionsProvider>
  }
  const { result } = renderHook(() => useAgencyBranchOptions(), { wrapper: Wrapper })
  expect(result.current.result).toBe(failure)
  expect(branchOptionsAction).not.toHaveBeenCalled()
  act(() => result.current.retry())
  await waitFor(() => expect(result.current.result).toBe(second))
  expect(result.current).toBe(parent!)
  expect(branchOptionsAction).toHaveBeenCalledTimes(1)
})

test('standalone consumers still deduplicate StrictMode and ignore a stale in-flight result after a server refresh', async () => {
  let finish: (value: AgencyBranchOptionsResult) => void = () => {}
  jest.mocked(branchOptionsAction).mockReturnValue(new Promise(resolve => { finish = resolve }))
  const { result, rerender } = renderHook(({ seed }: { seed?: AgencyBranchOptionsResult }) => useAgencyBranchOptions(true, seed), { initialProps: {}, wrapper: strict })
  expect(branchOptionsAction).toHaveBeenCalledTimes(1)
  expect(result.current.loading).toBe(true)
  rerender({ seed: first })
  expect(result.current.result).toBe(first)
  await act(async () => finish(second))
  expect(result.current.result).toBe(first)
})

test('disabled consumers perform no request; a rejected action remains retryable', async () => {
  const { result, rerender } = renderHook(({ enabled }) => useAgencyBranchOptions(enabled), { initialProps: { enabled: false }, wrapper: strict })
  expect(result.current.loading).toBe(false)
  expect(branchOptionsAction).not.toHaveBeenCalled()
  jest.mocked(branchOptionsAction).mockRejectedValueOnce(Error('synthetic private error'))
  rerender({ enabled: true })
  await waitFor(() => expect(result.current.result).toEqual(failure))
  act(() => result.current.retry())
  await waitFor(() => expect(result.current.result).toBe(second))
  expect(branchOptionsAction).toHaveBeenCalledTimes(2)
})
