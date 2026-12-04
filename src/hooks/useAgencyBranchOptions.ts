'use client'

import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { branchOptionsAction } from '@/app/actions/agency-branches'

export type AgencyBranchOptionsResult = Awaited<ReturnType<typeof branchOptionsAction>>
type OptionsState = { result: AgencyBranchOptionsResult | null; loading: boolean; retry: () => void }
const OptionsContext = createContext<OptionsState | null>(null)

/** Share choices within one authorized page, including its on-demand editors. */
export function AgencyBranchOptionsProvider({ value, children }: { value: OptionsState; children: ReactNode }) {
  return createElement(OptionsContext.Provider, { value }, children)
}

/** Per-mounted-surface cache; no polling, global identity cache or browser storage. */
export function useAgencyBranchOptions(enabled = true, initialResult?: AgencyBranchOptionsResult) {
  const inherited = useContext(OptionsContext)
  const localEnabled = enabled && !inherited
  // A new server render replaces the seed. A manual retry belongs only to that seed.
  const generation = useMemo(() => ({ initialResult }), [initialResult])
  const [request, setRequest] = useState({ seed: generation, version: 0 })
  const version = request.seed === generation ? request.version : 0
  const [state, setState] = useState({ seed: generation, version: 0, result: initialResult ?? null, loading: localEnabled && !initialResult })
  const current = state.seed === generation && state.version === version
    ? state : { result: initialResult ?? null, loading: localEnabled && (!initialResult || version > 0) }
  const pending = useRef<{ seed: typeof generation; version: number; promise: ReturnType<typeof branchOptionsAction> } | null>(null)
  useEffect(() => {
    if (!localEnabled || (initialResult && version === 0)) return
    let cancelled = false
    setState(previous => ({ seed: generation, version, result: previous.seed === generation ? previous.result : initialResult ?? null, loading: true }))
    if (!pending.current || pending.current.seed !== generation || pending.current.version !== version) {
      pending.current = { seed: generation, version, promise: branchOptionsAction() }
    }
    void pending.current.promise.then(result => {
      if (!cancelled) setState({ seed: generation, version, result, loading: false })
    }).catch(() => {
      if (!cancelled) setState({ seed: generation, version, result: { success: false, error: 'Unable to load branches.' }, loading: false })
    })
    return () => { cancelled = true }
  }, [localEnabled, initialResult, generation, version])
  const retry = useCallback(() => {
    setRequest(previous => ({ seed: generation, version: previous.seed === generation ? previous.version + 1 : 1 }))
  }, [generation])
  return inherited ?? { result: current.result, loading: localEnabled && current.loading, retry }
}
