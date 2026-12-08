'use client'

import { type ReactNode,useState }  from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import type { z } from 'zod'
import { toast } from 'sonner'
import ClientDocumentLibrary from '@/components/ClientDocumentLibrary'
import { clientDocumentFileError,uploadClientDocumentFiles } from '@/lib/storage/client-document-uploads'
import Modal from '@/components/Modal'
import Button from '@/components/ui/PrimaryButton'
import { serviceContractEditorFormSchema } from '@/lib/schemas/patient-service-contracts'
import { saveClientContractAction } from '@/app/actions/client-contracts'
import type { PatientServiceContractRow } from '@/lib/repositories/patient-service-contracts'

type Values = z.infer<typeof serviceContractEditorFormSchema>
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
  const [queuedFiles,setQueuedFiles]=useState<File[]>([])
  const [attachmentRevision,setAttachmentRevision]=useState(0)
  const [attachmentError,setAttachmentError]=useState<string|null>(null)
  const [savedContract,setSavedContract]=useState<PatientServiceContractRow|null>(null)
  const [saveUnconfirmed,setSaveUnconfirmed]=useState(false)
  const { register, handleSubmit, watch, setError, formState: { errors, isSubmitting } } = useForm<Values>({
    resolver: zodResolver(serviceContractEditorFormSchema), mode: 'onBlur', defaultValues: contract ? {
      id: contract.id, status:contract.status as Values['status'], patient_id: contract.patient_id, contract_name: contract.contract_name, contract_type: contract.contract_type,
      service_type: contract.service_type, billing_code_id: contract.billing_code_id, bill_rate: nullableNumber(contract.bill_rate),
      bill_unit_type: contract.bill_unit_type, weekly_hours_limit: nullableNumber(contract.weekly_hours_limit), effective_date: contract.effective_date,
      end_date: contract.end_date, note: contract.note, bill_mileage: contract.bill_mileage ?? false, mileage_bill_rate_per_mile: nullableNumber(contract.mileage_bill_rate_per_mile),
    } : {
      patient_id: patientId, contract_name: null, contract_type: 'Private Pay', service_type: 'non_skilled', billing_code_id: null,
      bill_rate: null, bill_unit_type: 'hour', weekly_hours_limit: null, effective_date: localDate(), end_date: null,
      note: null, bill_mileage: false, mileage_bill_rate_per_mile: null,
    },
  })
  const fieldProps = (name: keyof Values) => ({ id: `contract-${name}`, 'aria-invalid': !!errors[name], 'aria-describedby': errors[name] ? `contract-${name}-error` : undefined,
    className: 'w-full rounded border border-gray-300 px-3 py-2 text-sm bg-white' })
  const submit = handleSubmit(async values => {
    if(saveUnconfirmed)return
    try {
      const result = await saveClientContractAction(savedContract?{...values,id:savedContract.id}:values)
      if (!result.success) {
        if ('fieldErrors' in result && result.fieldErrors) for (const [key,messages] of Object.entries(result.fieldErrors)) setError(key as keyof Values,{message:messages[0]})
        toast.error(result.error); return
      }
      setSavedContract(result.data)
      if(queuedFiles.length){
        const uploaded=await uploadClientDocumentFiles(patientId,result.data.id,queuedFiles)
        setQueuedFiles(uploaded.remaining)
        setAttachmentRevision(v=>v+1)
        if(uploaded.unconfirmed)setSaveUnconfirmed(true)
        if(uploaded.error){setAttachmentError('Contract saved. '+uploaded.error+(uploaded.unconfirmed?' Close this window to refresh before trying again.':''));return}
      }
      setAttachmentError(null)
      toast.success('Contract saved.')
      onSaved(result.data)
    } catch { setSaveUnconfirmed(true);setAttachmentError('Unable to confirm the save. Close this window to refresh contracts before trying again.') }
  })
  const close=()=>{if(isSubmitting)return;if(savedContract)onSaved(savedContract);else onClose()}
  return <Modal isOpen onClose={close} title={contract ? 'Edit Contract' : 'Add Contract'} size="lg" closeOnBackdropClick={false} lockBodyScroll={!nested} overlayClassName="z-[100]">
    <form id="client-contract-form" onSubmit={submit} noValidate className="space-y-4">
      {contract && <p className="text-sm text-gray-500">Changes can affect future scheduling. Existing visits and approved billing remain unchanged.</p>}
      <fieldset disabled={isSubmitting||saveUnconfirmed} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field name="contract_name" label="Contract name" error={errors.contract_name?.message}><input {...fieldProps('contract_name')} {...register('contract_name',{setValueAs:nullableText})} /></Field>
        <>
          <Field name="contract_type" label="Contract type" required error={errors.contract_type?.message}><select {...fieldProps('contract_type')} {...register('contract_type')}>
            {Array.from(new Set(['Private Pay','Medicaid','Insurance','Medicare','Veterans Affairs','Waiver','Other',...(contract ? [contract.contract_type] : [])])).map(v=><option key={v}>{v}</option>)}
          </select></Field>
          <Field name="service_type" label="Service type" required error={errors.service_type?.message}><select {...fieldProps('service_type')} {...register('service_type')}><option value="non_skilled">Non-Skilled</option><option value="skilled">Skilled</option></select></Field>

        </>
        <Field name="billing_code_id" label="Billing code" error={errors.billing_code_id?.message}>
          <select {...fieldProps('billing_code_id')} value={contract?.billing_code_id ?? ''} disabled
            aria-describedby="contract-billing-disabled-help" className="w-full rounded border border-gray-300 px-3 py-2 text-sm bg-gray-100 text-gray-500 cursor-not-allowed">
            <option value="">Not assigned</option>
            {contract?.billing_code_id && <option value={contract.billing_code_id}>Previously assigned (unchanged)</option>}
          </select>
          <p id="contract-billing-disabled-help" className="mt-1 text-xs text-gray-500">Billing code assignment is not available yet.</p>
        </Field>
        <Field name="bill_rate" label="Billing rate ($)" error={errors.bill_rate?.message}><input type="number" min="0" step="0.01" {...fieldProps('bill_rate')} {...register('bill_rate',{setValueAs:nullableNumber})}/></Field>
        <>
          <Field name="bill_unit_type" label="Bill unit" required error={errors.bill_unit_type?.message}><select {...fieldProps('bill_unit_type')} {...register('bill_unit_type')}><option value="hour">Hour</option><option value="visit">Visit</option><option value="15_min_unit">15-minute unit</option></select></Field>
          <Field name="weekly_hours_limit" label="Weekly hours limit" error={errors.weekly_hours_limit?.message}><input type="number" min="0" max="168" step="0.25" {...fieldProps('weekly_hours_limit')} {...register('weekly_hours_limit',{setValueAs:nullableNumber})}/></Field>
          <Field name="effective_date" label="Effective date" required error={errors.effective_date?.message}><input type="date" {...fieldProps('effective_date')} {...register('effective_date')}/></Field>
        </>
        {contract && <Field name="status" label="Status" error={errors.status?.message}><select {...fieldProps('status')} {...register('status')}><option value="active">Active</option><option value="inactive">Inactive</option><option value="scheduled">Scheduled (by effective date)</option></select></Field>}
        <Field name="end_date" label="End date" error={errors.end_date?.message}><input type="date" {...fieldProps('end_date')} {...register('end_date',{setValueAs:(v:string)=>v||null})}/></Field>
        <Field name="note" label="Notes" error={errors.note?.message}><textarea rows={3} {...fieldProps('note')} {...register('note',{setValueAs:nullableText})}/></Field>
        <label className="flex items-center gap-2"><input type="checkbox" {...register('bill_mileage')}/>Bill mileage to this client</label>
        {watch('bill_mileage') && <Field name="mileage_bill_rate_per_mile" label="Mileage rate per mile (blank uses agency default)" error={errors.mileage_bill_rate_per_mile?.message}><input type="number" min="0" step="0.0001" {...fieldProps('mileage_bill_rate_per_mile')} {...register('mileage_bill_rate_per_mile',{setValueAs:nullableNumber})}/></Field>}
      </fieldset>
    </form>
    <div className="mt-5 space-y-3 border-t border-gray-200 pt-4">
      <ClientDocumentLibrary patientId={patientId} contractId={contract?.id??savedContract?.id} draftContract={!contract&&!savedContract} nested allowUpload disabled={isSubmitting||saveUnconfirmed} refreshKey={attachmentRevision}
        onFilesSelected={files=>{
          const invalid=files.map(clientDocumentFileError).find(Boolean)
          if(invalid){setAttachmentError(invalid);return}
          setAttachmentError(null);setQueuedFiles(current=>[...current,...files])
        }}/>
      <p className="text-xs text-gray-500">Selected files upload when you save the contract. Existing attachments remain available in the client Documents tab.</p>
      {queuedFiles.length>0&&<ul aria-label="Selected contract documents" className="space-y-2">{queuedFiles.map((file,index)=><li key={index} className="flex items-center justify-between gap-3 text-sm"><span className="break-all">{file.name}</span><Button type="button" variant="secondary" size="sm" disabled={isSubmitting} onClick={()=>setQueuedFiles(files=>files.filter((_,i)=>i!==index))}>Remove selected file</Button></li>)}</ul>}
      {attachmentError&&<p role="alert" className="text-sm text-red-600">{attachmentError}</p>}
    </div>
    <div className="flex justify-end gap-2 mt-5"><Button type="button" variant="secondary" disabled={isSubmitting} onClick={close}>Cancel</Button><Button form="client-contract-form" type="submit" disabled={saveUnconfirmed} loading={isSubmitting}>Save Contract</Button></div>
  </Modal>
}
