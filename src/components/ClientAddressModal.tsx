'use client'

import { useForm } from 'react-hook-form'
import { useEffect, useRef } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { toast } from 'sonner'
import Modal from './Modal'
import Button from './ui/PrimaryButton'
import StateSelect from './ui/StateSelect'
import { normalizeUSState } from '@/lib/constants'
import { patientAddressSchema, type PatientAddressData } from '@/lib/schemas/patient-address'
import { addPatientAddressAction, updatePatientAddressAction } from '@/app/actions/patient-addresses'
import type { PatientAddress } from '@/lib/supabase/query/patient-addresses'

export default function ClientAddressModal({ patientId, address, firstAddress, nested = false, onClose, onSaved }: {
  patientId: string; address: PatientAddress | null; firstAddress: boolean
  nested?: boolean
  onClose: () => void; onSaved: (address: PatientAddress) => void
}) {
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const { register, handleSubmit, setError, formState: { errors, isSubmitting } } = useForm<PatientAddressData>({
    resolver: zodResolver(patientAddressSchema), mode: 'onBlur',
    defaultValues: {
      label: address?.label ?? 'Home', street_address: address?.street_address ?? '', city: address?.city ?? '',
      state: normalizeUSState(address?.state ?? ''), zip_code: address?.zip_code ?? '', is_primary: !!address?.is_primary || firstAddress,
    },
  })
  const close = () => { if (!isSubmitting) onClose() }
  const submit = handleSubmit(async data => {
    try {
      const result = address
        ? await updatePatientAddressAction(address.id, patientId, data)
        : await addPatientAddressAction(patientId, data)
      if (!mounted.current) return
      if (!result.success || !result.address) {
        if (result.fieldErrors && Object.keys(result.fieldErrors).some(key => key in data)) {
          for (const [key, messages] of Object.entries(result.fieldErrors)) {
            if (key in data) setError(key as keyof PatientAddressData, { message: messages[0] })
          }
        } else toast.error(result.error ?? 'Unable to save address. Refresh before retrying.')
        return
      }
      onSaved(result.address)
    } catch { if (mounted.current) toast.error('Unable to confirm the save. Refresh before retrying.') }
  })
  const controlClass = 'w-full rounded border border-gray-300 px-3 py-2 text-sm'
  const feedback = (key: keyof PatientAddressData) => errors[key]
    ? <p id={`address-${key}-error`} role="alert" className="mt-1 text-sm text-danger">{errors[key]?.message}</p> : null
  const a11y = (key: keyof PatientAddressData) => ({
    'aria-invalid': !!errors[key], 'aria-describedby': errors[key] ? `address-${key}-error` : undefined,
  })
  return <Modal isOpen onClose={close} title={address ? 'Edit Address' : 'Add Address'} closeOnBackdropClick={false} closeOnEscape={!isSubmitting}
    overlayClassName={nested ? 'z-[100]' : undefined} lockBodyScroll={!nested}>
    <form noValidate onSubmit={submit} aria-label="Client address" className="space-y-4">
      <div><label htmlFor="address-label" className="block text-sm font-medium text-gray-700 mb-1">Label</label>
        <select id="address-label" className={`${controlClass} bg-white`} disabled={isSubmitting} {...register('label')} {...a11y('label')}>
          {address?.label && !['Home', 'Work', 'Facility', 'Other'].includes(address.label) && <option>{address.label}</option>}
          {['Home', 'Work', 'Facility', 'Other'].map(label => <option key={label}>{label}</option>)}
        </select>{feedback('label')}
      </div>
      <div><label htmlFor="address-street" className="block text-sm font-medium text-gray-700 mb-1">Street Address <span className="text-danger">*</span></label>
        <input id="address-street" autoFocus className={controlClass} placeholder="123 Main Street" disabled={isSubmitting} {...register('street_address')} {...a11y('street_address')} />{feedback('street_address')}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div><label htmlFor="address-city" className="block text-sm font-medium text-gray-700 mb-1">City <span className="text-danger">*</span></label>
          <input id="address-city" className={controlClass} placeholder="Austin" disabled={isSubmitting} {...register('city')} {...a11y('city')} />{feedback('city')}
        </div>
        <div><label htmlFor="address-zip" className="block text-sm font-medium text-gray-700 mb-1">ZIP Code <span className="text-danger">*</span></label>
          <input id="address-zip" className={controlClass} placeholder="78701" disabled={isSubmitting} {...register('zip_code')} {...a11y('zip_code')} />{feedback('zip_code')}
        </div>
      </div>
      <div><label htmlFor="client-address-state" className="block text-sm font-medium text-gray-700 mb-1">State <span className="text-danger">*</span></label>
        <StateSelect id="client-address-state" currentValue={normalizeUSState(address?.state ?? '')} className={`${controlClass} bg-white`} disabled={isSubmitting} {...register('state')} {...a11y('state')} />{feedback('state')}
      </div>
      <div className="flex items-center gap-2">
        <input id="addr-is-primary" type="checkbox" className="h-4 w-4 rounded border-gray-300 text-blue-600"
          {...register('is_primary')} disabled={isSubmitting || !!address?.is_primary || firstAddress} />
        <label htmlFor="addr-is-primary" className="text-sm text-gray-700">Set as primary address</label>
      </div>
      <div className="flex justify-end gap-3 pt-2">
        <Button variant="secondary" type="button" disabled={isSubmitting} onClick={close}>Cancel</Button>
        <Button variant="primary" type="submit" loading={isSubmitting} disabled={isSubmitting}>{address ? 'Save Changes' : 'Add Address'}</Button>
      </div>
    </form>
  </Modal>
}
