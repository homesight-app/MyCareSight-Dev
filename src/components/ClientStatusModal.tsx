'use client'
import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { toast } from 'sonner'
import Modal from './Modal'
import Button from './ui/PrimaryButton'
import { CLIENT_STATUSES, clientStatusLabel, clientStatusNeedsReason, type ClientStatus, type ScheduledClientStatus } from '@/lib/client-status'
import { clientStatusChangeSchema, type ClientStatusChangeInput } from '@/lib/schemas/client-status'
import { changeClientStatusAction } from '@/app/actions/client-status'
import { calendarDateInTimeZone } from '@/lib/format-date'

/** Mounted only while open; selection and reason stay local until a successful atomic save. */
export default function ClientStatusModal({ patientId, currentStatus, currentEndDate, pendingChange, initialStatus = currentStatus, onClose, onSaved }: {
  patientId: string; currentStatus: ClientStatus; initialStatus?: ClientStatus; currentEndDate?: string | null; pendingChange?: ScheduledClientStatus | null
  onClose: () => void; onSaved: (status: ClientStatus, serviceEndDate?: string | null, pendingChange?: ScheduledClientStatus | null) => void
}) {
  const [requestId] = useState(() => crypto.randomUUID())
  const [zoneOptions] = useState(() => Array.from(new Set(['UTC', pendingChange?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['America/New_York','America/Chicago','America/Denver','America/Los_Angeles','America/Phoenix','America/Anchorage','Pacific/Honolulu'])])).sort())
  const initialZone = pendingChange?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const { register, handleSubmit, watch, setValue, getValues, setError, setFocus, formState: { errors, isSubmitting } } = useForm<ClientStatusChangeInput, unknown, ReturnType<typeof clientStatusChangeSchema.parse>>({
    resolver: zodResolver(clientStatusChangeSchema), mode: 'onBlur',
    defaultValues: { patientId, requestId, expectedScheduleId: pendingChange?.id ?? null, expectedStatus: currentStatus, expectedEndDate: currentEndDate, status: initialStatus, reason: '', timeZone: initialZone,
      endDate: clientStatusNeedsReason(initialStatus) ? pendingChange && pendingChange.targetStatus === initialStatus ? pendingChange.endDate
        : initialStatus === currentStatus ? currentEndDate ?? calendarDateInTimeZone(initialZone) : calendarDateInTimeZone(initialZone) : undefined },
  })
  useEffect(() => {
    const previous = document.activeElement
    setFocus('status')
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus() }
  }, [setFocus])
  const status = watch('status')
  const endDate = watch('endDate')
  const timeZone = watch('timeZone') ?? initialZone
  const closing = clientStatusNeedsReason(status)
  const future = closing && !!endDate && endDate > calendarDateInTimeZone(timeZone)
  const correctingEnd = closing && currentEndDate !== undefined && endDate !== currentEndDate
  const reasonRequired = closing && (status !== currentStatus || correctingEnd)
  useEffect(() => {
    if (!clientStatusNeedsReason(status)) setValue('endDate', undefined)
    else if (!getValues('endDate'))
      setValue('endDate', status === currentStatus ? currentEndDate ?? calendarDateInTimeZone(timeZone) : calendarDateInTimeZone(timeZone))
  }, [status, currentStatus, currentEndDate, setValue, getValues, timeZone])
  async function save(data: ReturnType<typeof clientStatusChangeSchema.parse>) {
    try {
      const result = await changeClientStatusAction({ ...data, endDate: closing ? data.endDate : undefined })
      if (!result.success) {
        if (result.fieldErrors) for (const [field, messages] of Object.entries(result.fieldErrors)) {
          setError(field as keyof ClientStatusChangeInput, { message: messages[0] })
        }
        if (result.error) toast.error(result.error)
        return
      }
      if (result.scheduled) toast.success('Status change scheduled. The current status remains in effect until the selected date.')
      onSaved(result.status, result.serviceEndDate, result.pendingChange ?? null)
    } catch { toast.error('Unable to change client status. Refresh before retrying.') }
  }
  return <Modal isOpen onClose={() => { if (!isSubmitting) onClose() }} title="Change Client Status" size="md">
    <form noValidate onSubmit={handleSubmit(save)} className="space-y-4" aria-busy={isSubmitting} role="dialog" aria-modal="true" aria-label="Change Client Status"
      onKeyDown={event => {
        if (event.key !== 'Tab') return
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('select:not(:disabled), input:not(:disabled), textarea:not(:disabled), button:not(:disabled)'))
        const first = controls[0], last = controls[controls.length - 1]
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }}>
      <div>
        <label htmlFor="client-next-status" className="block text-sm font-medium mb-1">Status <span className="text-red-500">*</span></label>
        <select id="client-next-status" {...register('status')} required disabled={isSubmitting} className="w-full border border-gray-300 rounded-lg p-2" aria-invalid={!!errors.status} aria-describedby={errors.status ? 'client-status-error' : undefined}>
          {CLIENT_STATUSES.map(value => <option key={value} value={value}>{clientStatusLabel(value)}</option>)}
        </select>
        {errors.status && <p id="client-status-error" role="alert" className="text-sm text-red-600">{errors.status.message}</p>}
      </div>
      {closing && <div>
        <label htmlFor="client-service-end" className="block text-sm font-medium mb-1">Service End Date <span className="text-red-500">*</span></label>
        <input id="client-service-end" type="date" {...register('endDate')} required disabled={isSubmitting || (status === currentStatus && currentEndDate === undefined)}
          className="w-full border border-gray-300 rounded-lg p-2" aria-invalid={!!errors.endDate} aria-describedby="client-end-help client-end-error" />
        <p id="client-end-help" className="text-sm text-gray-500">{future ? 'The current status stays in effect until midnight at the start of this date in the selected time zone.' : 'Today/past dates apply the selected status now.'} Previous dates remain in Notes. Scheduled visits are not changed.</p>
        <p id="client-end-error" role={errors.endDate ? 'alert' : undefined} className="text-sm text-red-600">{errors.endDate?.message}</p>
        <label htmlFor="client-status-time-zone" className="block text-sm font-medium mt-3 mb-1">Effective Time Zone</label>
        <select id="client-status-time-zone" {...register('timeZone')} disabled={isSubmitting} className="w-full border border-gray-300 rounded-lg p-2">
          {zoneOptions.map(zone => <option key={zone} value={zone}>{zone}</option>)}
        </select>
      </div>}
      {pendingChange && <p className="text-sm text-gray-500">Saving a different status or date will replace the existing planned change. Its reason remains in Notes.</p>}
      {reasonRequired && <div>
        <label htmlFor="client-status-reason" className="block text-sm font-medium mb-1">Reason <span className="text-red-500">*</span></label>
        <textarea id="client-status-reason" {...register('reason')} required maxLength={9000} disabled={isSubmitting} rows={4} className="w-full border border-gray-300 rounded-lg p-2" aria-invalid={!!errors.reason} aria-describedby="client-reason-help client-reason-error" />
        <p id="client-reason-help" className="text-sm text-gray-500">Saved in client Notes as a permanent status-change note.</p>
        <p id="client-reason-error" role={errors.reason ? 'alert' : undefined} className="text-sm text-red-600">{errors.reason?.message}</p>
      </div>}
      <div className="flex justify-end gap-3">
        <Button type="button" variant="secondary" disabled={isSubmitting} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={isSubmitting || (status === currentStatus && !correctingEnd)}>{isSubmitting ? 'Saving…' : 'Save Status'}</Button>
      </div>
    </form>
  </Modal>
}
