'use client'
import { useEffect, useMemo, useState } from 'react'
import { getAdminAgencyDetail } from '@/app/actions/admin-agency-detail'
import type { AdminAgencyDetailRequest } from '@/lib/schemas/admin-agency-detail'
import type { AdminAgencyDetailData } from '@/lib/admin-agency-detail'

/** Per-mounted-record cache; no polling, persistent storage or cross-account data cache. */
export function useAdminAgencySurface(
  enabled: boolean,
  request: AdminAgencyDetailRequest,
  revision: number|string,
) {
  const key = JSON.stringify(request)
  const cacheScope = useMemo(
    () => ({
      agencyId: request.agencyId,
      revision,
      entries: new Map<string, AdminAgencyDetailData>(),
    }),
    [request.agencyId, revision],
  )
  const cache = cacheScope.entries
  const [retry, setRetry] = useState(0)
  const [busy,setBusy]=useState(false)
  const [settled, setSettled] = useState<{
    key: string
    data: AdminAgencyDetailData | null
    error: string | null
  } | null>(null)
  const [debouncedKey, setDebouncedKey] = useState(key)
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedKey(key), 300)
    return () => clearTimeout(timer)
  }, [key])
  useEffect(() => {
    if (!enabled || key !== debouncedKey) return
    let current = true
    const cached = cache.get(key)
    if (cached) {
      setSettled({ key, data: cached, error: null })
      setBusy(false)
      return
    }
    // Keep this same-record view mounted during refresh; an open certification
    // editor must receive fresh props without losing its tab/draft by unmounting.
    setBusy(true)
    getAdminAgencyDetail(JSON.parse(key))
      .then((result) => {
        if (!current) return
        if (result.data) {
          if (cache.size >= 20) cache.delete(cache.keys().next().value!)
          cache.set(key, result.data)
        }
        setSettled({ key, ...result })
        setBusy(false)
      })
      .catch(() => {
        if (current){
          setSettled({
            key,
            data: null,
            error: 'Unable to load this agency section. Please try again.',
          })
          setBusy(false)
        }
      })
    return () => {
      current = false
    }
  }, [enabled, key, debouncedKey, cache, retry])
  const result = settled?.key === key ? settled : null
  return {
    data: result?.data ?? null,
    error: result?.error ?? null,
    loading: enabled && (busy || !result || key !== debouncedKey),
    retry: () => {
      cache.delete(key)
      setRetry((value) => value + 1)
    },
  }
}
