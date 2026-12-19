'use client'

import { useId, useState } from 'react'
import Button from './ui/PrimaryButton'
import ClientStatusModal from './ClientStatusModal'
import { CLIENT_STATUSES, clientStatusLabel, clientStatusNeedsReason, type ClientStatus } from '@/lib/client-status'

/** Discoverable status selection; the existing dialog owns confirmation and required reasons. */
export default function ClientStatusManagement({ patientId, status, endDate, hasPrimaryAddress, onSaved }: {
  patientId: string
  status: ClientStatus
  endDate: string | null
  hasPrimaryAddress?: boolean
  onSaved: (status: ClientStatus, endDate?: string | null) => void
}) {
  const id = useId()
  const [selection, setSelection] = useState<ClientStatus | null>(null)
  return <div className="bg-gray-50 rounded-lg p-6 border border-gray-200">
    <h3 className="text-lg font-semibold text-gray-900 mb-4">Status Management</h3>
    <div className="flex items-center justify-between gap-4">
      <div><label htmlFor={id} className="text-sm font-medium text-gray-900">Client Status</label>
        <p className="text-xs text-gray-500">Manage the client lifecycle status</p></div>
      <select id={id} value={status} onChange={event => setSelection(event.target.value as ClientStatus)}
        className="border border-gray-300 rounded-lg p-2 text-sm">
        {CLIENT_STATUSES.map(value => <option key={value} value={value}>{clientStatusLabel(value)}</option>)}
      </select>
    </div>
    {hasPrimaryAddress === false && <p className="mt-3 text-sm text-amber-700" role="status">Add or complete a primary address in Addresses {status === 'active' ? 'for this active client.' : 'before activating this client.'}</p>}
    {clientStatusNeedsReason(status) && <Button type="button" variant="ghost" size="sm" className="mt-3" onClick={() => setSelection(status)}>Edit Service End Date</Button>}
    {selection && <ClientStatusModal patientId={patientId} currentStatus={status} initialStatus={selection} currentEndDate={endDate} hasPrimaryAddress={hasPrimaryAddress}
      onClose={() => setSelection(null)} onSaved={(nextStatus, nextEnd) => { setSelection(null); onSaved(nextStatus, nextEnd) }} />}
  </div>
}
