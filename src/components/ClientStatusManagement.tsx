'use client'

import { useId, useState } from 'react'
import Button from './ui/PrimaryButton'
import ClientStatusModal from './ClientStatusModal'
import { CLIENT_STATUSES, clientStatusLabel, clientStatusNeedsReason, type ClientStatus, type ScheduledClientStatus } from '@/lib/client-status'
import { cancelClientStatusScheduleAction } from '@/app/actions/client-status'
import { formatDate } from '@/lib/format-date'
import { toast } from 'sonner'

/** Discoverable status selection; the existing dialog owns confirmation and required reasons. */
export default function ClientStatusManagement({ patientId, status, endDate, pendingChange = null, onSaved, onRefresh }: {
  patientId: string
  status: ClientStatus
  endDate: string | null
  pendingChange?: ScheduledClientStatus | null
  onSaved: (status: ClientStatus, endDate?: string | null, pendingChange?: ScheduledClientStatus | null) => void
  onRefresh?: () => void
}) {
  const id = useId()
  const [selection, setSelection] = useState<ClientStatus | null>(null)
  const [cancelling, setCancelling] = useState(false)
  async function cancelScheduled() {
    if (!pendingChange || cancelling) return
    setCancelling(true)
    try {
      const result = await cancelClientStatusScheduleAction({ patientId, scheduleId: pendingChange.id })
      if (!result.success) toast.error(result.error)
      else onSaved(result.status, result.serviceEndDate, null)
    } catch { toast.error('Unable to cancel the scheduled change. Refresh before retrying.') }
    finally { setCancelling(false) }
  }
  return <div className="bg-gray-50 rounded-lg p-6 border border-gray-200">
    <h3 className="text-lg font-semibold text-gray-900 mb-4">Status Management</h3>
    <div className="flex items-center justify-between gap-4">
      <div><label htmlFor={id} className="text-sm font-medium text-gray-900">Client Status</label>
        <p className="text-xs text-gray-500">Manage the client lifecycle status</p></div>
      <select id={id} value={status} disabled={cancelling} onChange={event => setSelection(event.target.value as ClientStatus)}
        className="border border-gray-300 rounded-lg p-2 text-sm">
        {CLIENT_STATUSES.map(value => <option key={value} value={value}>{clientStatusLabel(value)}</option>)}
      </select>
    </div>
    {pendingChange && <div className="mt-4 space-y-2 text-sm" role="status">
      <p><strong>{pendingChange.state === 'pending' ? 'Scheduled:' : 'Scheduled change needs review:'}</strong>{' '}
        {clientStatusLabel(pendingChange.targetStatus)} on {formatDate(pendingChange.endDate)} ({pendingChange.timeZone}).</p>
      <p className="text-xs text-gray-500">{pendingChange.state === 'pending' ? 'The current status remains in effect until this change is processed. Scheduled visits are not changed.' : 'The planned change was not applied. Review current status, permissions and dates before resubmitting.'}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" size="sm" disabled={cancelling} onClick={() => setSelection(pendingChange.targetStatus)}>Edit scheduled change</Button>
        <Button type="button" variant="secondary" size="sm" loading={cancelling} disabled={cancelling} onClick={() => void cancelScheduled()}>Cancel scheduled change</Button>
        {onRefresh && <Button type="button" variant="ghost" size="sm" disabled={cancelling} onClick={onRefresh}>Refresh status</Button>}
      </div>
    </div>}
    {clientStatusNeedsReason(status) && <Button type="button" variant="ghost" size="sm" className="mt-3" onClick={() => setSelection(status)}>Edit Service End Date</Button>}
    {selection && <ClientStatusModal patientId={patientId} currentStatus={status} initialStatus={selection} currentEndDate={endDate} pendingChange={pendingChange}
      onClose={() => setSelection(null)} onSaved={(nextStatus, nextEnd, plan) => { setSelection(null); onSaved(nextStatus, nextEnd, plan) }} />}
  </div>
}
