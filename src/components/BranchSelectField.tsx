'use client'

import { useEffect } from 'react'
import { useAgencyBranchOptions } from '@/hooks/useAgencyBranchOptions'
import { branchOptionLabel, sortBranchOptions } from '@/lib/agency-branches'
import Button from '@/components/ui/PrimaryButton'

/** Mounted only inside an existing editor. One authorized, bounded options read. */
export default function BranchSelectField({ id, value, currentName, onChange, disabled, error, allowDefault = false }: {
  id: string; value?: string; currentName?: string | null; onChange: (value: string, name?: string) => void; disabled?: boolean; error?: string; allowDefault?: boolean
}) {
  const { result, loading, retry } = useAgencyBranchOptions()
  const rows = result?.success ? sortBranchOptions(result.data) : []
  const defaultBranch = rows.find(row => row.is_default && row.status === 'active')
  const defaultId = defaultBranch?.id, defaultName = defaultBranch?.name
  const initializingDefault = allowDefault && !value && Boolean(defaultId)
  useEffect(() => {
    if (allowDefault && !value && !disabled && !loading && defaultId)
      onChange(defaultId, defaultName)
  }, [allowDefault, value, disabled, loading, defaultId, defaultName, onChange])
  return <div>
    <label htmlFor={id} className="block text-sm text-gray-600 mb-1">Branch {!allowDefault && <span className="text-danger">*</span>}</label>
    <select id={id} value={value ?? ''} onChange={event => onChange(event.target.value, rows.find(row => row.id === event.target.value)?.name)} disabled={disabled || loading || initializingDefault || !result?.success}
      aria-invalid={!!error} aria-describedby={error ? id + '-error' : undefined}
      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
      {!value && <option value="" disabled>Choose a branch</option>}
      {value && !rows.some(row => row.id === value) && <option value={value}>{currentName || 'Current branch'}</option>}
      {rows.map(row => <option key={row.id} value={row.id} disabled={row.status !== 'active'}>{branchOptionLabel(row)}</option>)}
    </select>
    {loading && <p role="status" className="text-sm text-gray-500">Loading branches…</p>}
    {!loading && result && !result.success && <p role="alert" className="text-sm text-danger">{result.error} <Button size="sm" variant="secondary" type="button" onClick={retry}>Retry</Button></p>}
    {error && <p id={id + '-error'} role="alert" className="text-sm text-danger">{error}</p>}
  </div>
}
