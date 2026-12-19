'use client'
import { useEffect } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { toast } from 'sonner'
import Modal from './Modal'
import Button from './ui/PrimaryButton'
import { CLIENT_STATUSES, clientStatusLabel, clientStatusNeedsReason, type ClientStatus } from '@/lib/client-status'
import { clientStatusChangeSchema, type ClientStatusChangeInput } from '@/lib/schemas/client-status'
import { changeClientStatusAction } from '@/app/actions/client-status'
import { localDateInputValue } from '@/lib/format-date'

/** Mounted only while open; selection and reason stay local until a successful atomic save. */
export default function ClientStatusModal({ patientId, currentStatus, currentEndDate, initialStatus = currentStatus, hasPrimaryAddress, onClose, onSaved }: {
  patientId: string; currentStatus: ClientStatus; initialStatus?: ClientStatus; currentEndDate?: string | null
  hasPrimaryAddress?: boolean
  onClose: () => void; onSaved: (status: ClientStatus, serviceEndDate?: string | null) => void
}) {
  const { register, handleSubmit, watch, setValue, getValues, setError, setFocus, formState: { errors, isSubmitting } } = useForm<ClientStatusChangeInput, unknown, ReturnType<typeof clientStatusChangeSchema.parse>>({
    resolver: zodResolver(clientStatusChangeSchema), mode: 'onBlur',
    defaultValues: { patientId, expectedStatus: currentStatus, expectedEndDate: currentEndDate, status: initialStatus, reason: '',
      endDate: clientStatusNeedsReason(initialStatus) ? initialStatus === currentStatus ? currentEndDate ?? localDateInputValue() : localDateInputValue() : undefined },
  })
  useEffect(() => {
    const previous = document.activeElement
    setFocus('status')
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus() }
  }, [setFocus])
  const status = watch('status')
  const missingPrimaryAddress = status === 'active' && currentStatus !== 'active' && hasPrimaryAddress === false
  const endDate = watch('endDate')
  const closing = clientStatusNeedsReason(status)
  const correctingEnd = closing && currentEndDate !== undefined && endDate !== currentEndDate
  const reasonRequired = closing && (status !== currentStatus || correctingEnd)
  useEffect(() => {
    if (!clientStatusNeedsReason(status)) setValue('endDate', undefined)
    else if (!getValues('endDate'))
      setValue('endDate', status === currentStatus ? currentEndDate ?? localDateInputValue() : localDateInputValue())
  }, [status, currentStatus, currentEndDate, setValue, getValues])
  async function save(data: ReturnType<typeof clientStatusChangeSchema.parse>) {
    if (missingPrimaryAddress) return
    try {
      const result = await changeClientStatusAction({ ...data, endDate: closing ? data.endDate : undefined })
      if (!result.success) {
        if (result.fieldErrors) for (const [field, messages] of Object.entries(result.fieldErrors)) {
          setError(field as keyof ClientStatusChangeInput, { message: messages[0] })
        }
        if (result.error) toast.error(result.error)
        return
      }
      onSaved(result.status, result.serviceEndDate)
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
        {missingPrimaryAddress && <p role="alert" className="mt-1 text-sm text-amber-700">Add or complete a primary address in the client Overview before activating.</p>}
      </div>
      {closing && <div>
        <label htmlFor="client-service-end" className="block text-sm font-medium mb-1">Service End Date <span className="text-red-500">*</span></label>
        <input id="client-service-end" type="date" {...register('endDate')} required disabled={isSubmitting || (status === currentStatus && currentEndDate === undefined)}
          className="w-full border border-gray-300 rounded-lg p-2" aria-invalid={!!errors.endDate} aria-describedby="client-end-help client-end-error" />
        <p id="client-end-help" className="text-sm text-gray-500">The selected status applies immediately when you save, including with a future End Date. Dates do not schedule a later status change. Previous dates remain in Notes. Scheduled visits are not changed.</p>
        <p id="client-end-error" role={errors.endDate ? 'alert' : undefined} className="text-sm text-red-600">{errors.endDate?.message}</p>

      </div>}
      {reasonRequired && <div>
        <label htmlFor="client-status-reason" className="block text-sm font-medium mb-1">Reason <span className="text-red-500">*</span></label>
        <textarea id="client-status-reason" {...register('reason')} required maxLength={9000} disabled={isSubmitting} rows={4} className="w-full border border-gray-300 rounded-lg p-2" aria-invalid={!!errors.reason} aria-describedby="client-reason-help client-reason-error" />
        <p id="client-reason-help" className="text-sm text-gray-500">Saved in client Notes as a permanent status-change note.</p>
        <p id="client-reason-error" role={errors.reason ? 'alert' : undefined} className="text-sm text-red-600">{errors.reason?.message}</p>
      </div>}
      <div className="flex justify-end gap-3">
        <Button type="button" variant="secondary" disabled={isSubmitting} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={isSubmitting || missingPrimaryAddress || (status === currentStatus && !correctingEnd)}>{isSubmitting ? 'Saving…' : 'Save Status'}</Button>
      </div>
    </form>
  </Modal>
}
