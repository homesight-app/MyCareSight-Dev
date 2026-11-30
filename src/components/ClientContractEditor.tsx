'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import type { z } from 'zod'
import { toast } from 'sonner'
import Modal from '@/components/Modal'
import Button from '@/components/ui/PrimaryButton'
import { serviceContractEditorFormSchema } from '@/lib/schemas/patient-service-contracts'
import { contractBillingOptionsAction, saveClientContractAction } from '@/app/actions/client-contracts'
import type { PatientServiceContractRow } from '@/lib/repositories/patient-service-contracts'

type Values = z.infer<typeof serviceContractEditorFormSchema>
const codeOrder = ['S5125','S5126','T1019','T1020','G0156','G0159','97110','97530','99509','W1726']
const localDate = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}` }
const nullableNumber = (v: unknown) => v === '' || v == null ? null : Number(v)
const nullableText = (v: unknown) => String(v ?? '').trim() || null

function Field({ name, label, required, error, children }: { name: string; label: string; required?: boolean; error?: string; children: ReactNode }) {
  return <div><label htmlFor={`contract-${name}`} className="mb-1 block text-sm font-medium">{label}{required && <span className="text-red-600"> *</span>}</label>{children}
    {error && <p id={`contract-${name}-error`} role="alert" className="mt-1 text-xs text-red-600">{error}</p>}</div>
}

export default function ClientContractEditor({ patientId, contract, onClose, onSaved, nested = false }: {
  patientId: string; contract: PatientServiceContractRow | null; onClose: () => void; onSaved: (row: PatientServiceContractRow) => void; nested?: boolean
}) {
  const [codes, setCodes] = useState<{id:string;code:string;name:string;unit_type:string}[]>([])
  const [codeError, setCodeError] = useState<string | null>(null)
  const [codeRetry, setCodeRetry] = useState(0)
  const { register, handleSubmit, watch, setError, formState: { errors, isSubmitting } } = useForm<Values>({
    resolver: zodResolver(serviceContractEditorFormSchema), mode: 'onBlur', defaultValues: contract ? {
      id: contract.id, patient_id: contract.patient_id, contract_name: contract.contract_name, contract_type: contract.contract_type,
      service_type: contract.service_type, billing_code_id: contract.billing_code_id, bill_rate: nullableNumber(contract.bill_rate),
      bill_unit_type: contract.bill_unit_type, weekly_hours_limit: nullableNumber(contract.weekly_hours_limit), effective_date: contract.effective_date,
      end_date: contract.end_date, note: contract.note, bill_mileage: contract.bill_mileage ?? false, mileage_bill_rate_per_mile: nullableNumber(contract.mileage_bill_rate_per_mile),
    } : {
      patient_id: patientId, contract_name: null, contract_type: 'Private Pay', service_type: 'non_skilled', billing_code_id: null,
      bill_rate: null, bill_unit_type: 'hour', weekly_hours_limit: null, effective_date: localDate(), end_date: null,
      note: null, bill_mileage: false, mileage_bill_rate_per_mile: null,
    },
  })
  useEffect(() => {
    if (contract) return
    let current = true
    setCodeError(null)
    void contractBillingOptionsAction().then(result => {
      if (!current) return
      if (!result.success) { setCodeError(result.error); return }
      setCodes([...result.data].sort((a,b) => {
        const rank = (code: string) => { const n=codeOrder.indexOf(code.toUpperCase());return n < 0 ? codeOrder.length : n }
        return rank(a.code)-rank(b.code) || a.code.localeCompare(b.code)
      }))
      if (!result.data.length) setCodeError('No active billing codes are configured. Contact your administrator.')
    }).catch(() => { if(current) setCodeError('Unable to load billing codes. Try again.') })
    return () => { current = false }
  }, [contract, codeRetry])
  const fieldProps = (name: keyof Values) => ({ id: `contract-${name}`, 'aria-invalid': !!errors[name], 'aria-describedby': errors[name] ? `contract-${name}-error` : undefined,
    className: 'w-full rounded border border-gray-300 px-3 py-2 text-sm bg-white' })
  const submit = handleSubmit(async values => {
    try {
      const result = await saveClientContractAction(values)
      if (!result.success) {
        if ('fieldErrors' in result && result.fieldErrors) for (const [key,messages] of Object.entries(result.fieldErrors)) setError(key as keyof Values,{message:messages[0]})
        toast.error(result.error); return
      }
      toast.success('Contract saved.')
      onSaved(result.data)
    } catch { toast.error('Unable to confirm the save. Refresh contracts before retrying.') }
  })
  return <Modal isOpen onClose={() => { if(!isSubmitting) onClose() }} title={contract ? 'Edit Contract' : 'Add Contract'} size="lg" closeOnBackdropClick={false} lockBodyScroll={!nested} overlayClassName="z-[100]">
    <form onSubmit={submit} noValidate className="space-y-4">
      <fieldset disabled={isSubmitting} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field name="contract_name" label="Contract name" error={errors.contract_name?.message}><input {...fieldProps('contract_name')} {...register('contract_name',{setValueAs:nullableText})} /></Field>
        {!contract && <>
          <Field name="contract_type" label="Contract type" required error={errors.contract_type?.message}><select {...fieldProps('contract_type')} {...register('contract_type')}>
            {['Private Pay','Medicaid','Insurance','Medicare','Veterans Affairs','Waiver','Other'].map(v=><option key={v}>{v}</option>)}
          </select></Field>
          <Field name="service_type" label="Service type" required error={errors.service_type?.message}><select {...fieldProps('service_type')} {...register('service_type')}><option value="non_skilled">Non-Skilled</option><option value="skilled">Skilled</option></select></Field>
          <Field name="billing_code_id" label="Billing code" required error={errors.billing_code_id?.message}><select {...fieldProps('billing_code_id')} {...register('billing_code_id',{setValueAs:(v:string)=>v||null})}><option value="">Select billing code…</option>{codes.map(c=><option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}</select>
            {codeError && <div role="alert">{codeError} <Button variant="secondary" type="button" onClick={()=>setCodeRetry(v=>v+1)}>Retry</Button></div>}
          </Field>
        </>}
        <Field name="bill_rate" label="Billing rate ($)" error={errors.bill_rate?.message}><input type="number" min="0" step="0.01" {...fieldProps('bill_rate')} {...register('bill_rate',{setValueAs:nullableNumber})}/></Field>
        {!contract && <>
          <Field name="bill_unit_type" label="Bill unit" required error={errors.bill_unit_type?.message}><select {...fieldProps('bill_unit_type')} {...register('bill_unit_type')}><option value="hour">Hour</option><option value="visit">Visit</option><option value="15_min_unit">15-minute unit</option></select></Field>
          <Field name="weekly_hours_limit" label="Weekly hours limit" error={errors.weekly_hours_limit?.message}><input type="number" min="0" max="168" step="0.25" {...fieldProps('weekly_hours_limit')} {...register('weekly_hours_limit',{setValueAs:nullableNumber})}/></Field>
          <Field name="effective_date" label="Effective date" required error={errors.effective_date?.message}><input type="date" {...fieldProps('effective_date')} {...register('effective_date')}/></Field>
        </>}
        {contract && <p className="text-sm">{contract.service_type === 'skilled' ? 'Skilled' : 'Non-Skilled'} · {contract.bill_unit_type} · Effective {contract.effective_date}<br/>Weekly hours: {contract.weekly_hours_limit ?? 'Not set'}</p>}
        <Field name="end_date" label="End date" error={errors.end_date?.message}><input type="date" {...fieldProps('end_date')} {...register('end_date',{setValueAs:(v:string)=>v||null})}/></Field>
        <Field name="note" label="Notes" error={errors.note?.message}><textarea rows={3} {...fieldProps('note')} {...register('note',{setValueAs:nullableText})}/></Field>
        <label className="flex items-center gap-2"><input type="checkbox" {...register('bill_mileage')}/>Bill mileage to this client</label>
        {watch('bill_mileage') && <Field name="mileage_bill_rate_per_mile" label="Mileage rate per mile (blank uses agency default)" error={errors.mileage_bill_rate_per_mile?.message}><input type="number" min="0" step="0.0001" {...fieldProps('mileage_bill_rate_per_mile')} {...register('mileage_bill_rate_per_mile',{setValueAs:nullableNumber})}/></Field>}
      </fieldset>
      <div className="flex justify-end gap-2"><Button type="button" variant="secondary" disabled={isSubmitting} onClick={onClose}>Cancel</Button><Button type="submit" loading={isSubmitting}>Save Contract</Button></div>
    </form>
  </Modal>
}
