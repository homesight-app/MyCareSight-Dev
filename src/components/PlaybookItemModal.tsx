'use client'

import { useState, useEffect, useRef } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import Modal from '@/components/Modal'
import Button from '@/components/ui/PrimaryButton'
import type { PlaybookItem, ValidationRule } from '@/lib/supabase/query/playbooks'
import { EXPERT_STEP_PHASES } from '@/lib/constants'
import { playbookItemFormSchema, type PlaybookItemFormData } from '@/lib/schemas/playbook'

type ItemType = 'step' | 'document'
type FormState = PlaybookItemFormData
const EMPTY_FORM: FormState = {
  item_type: 'step', name: '', description: '', instructions: '', estimated_days: '',
  document_type: '', phase: '', assignment: 'client', requirement_type: 'required',
}
interface Props {
  isOpen: boolean
  onClose: () => void
  onSave: (data: Omit<FormState, 'estimated_days'> & { estimated_days: number | null }, selectedRuleIds: string[]) => Promise<void>
  editItem?: PlaybookItem | null
  initialSelectedRuleIds?: string[]
  ruleLibrary?: ValidationRule[]
  isSaving?: boolean
  rulesLoading?: boolean
  rulesError?: string | null
  libraryLoading?: boolean
  libraryError?: string | null
  saveError?: string | null
  fieldErrors?: Record<string, string[]>
  onRetryRules?: () => void
  onRetryLibrary?: () => void
}
export default function PlaybookItemModal({
  isOpen, onClose, onSave, editItem, initialSelectedRuleIds = [], ruleLibrary = [], isSaving = false,
  rulesLoading = false, rulesError = null, libraryLoading = false, libraryError = null,
  saveError = null, fieldErrors, onRetryRules, onRetryLibrary,
}: Props) {
  const { register, watch, reset, setValue, setError, handleSubmit, formState: { errors } } = useForm<FormState>({
    resolver: zodResolver(playbookItemFormSchema), mode: 'onBlur', defaultValues: EMPTY_FORM,
  })
  const activeTypeTab = watch('item_type')
  const name = watch('name')
  const [selectedRuleIds, setSelectedRuleIds] = useState<string[]>([])
  const rulesInitialized = useRef(false)
  useEffect(() => {
    if (!isOpen) return
    reset(editItem ? {
      item_type: editItem.item_type, name: editItem.name, description: editItem.description ?? '',
      instructions: editItem.instructions ?? '', estimated_days: editItem.estimated_days != null ? String(editItem.estimated_days) : '',
      document_type: editItem.document_type ?? '', phase: editItem.phase ?? '',
      assignment: editItem.assignment, requirement_type: editItem.requirement_type,
    } : EMPTY_FORM)
    setSelectedRuleIds([])
    rulesInitialized.current = !editItem
  }, [editItem, isOpen, reset])
  useEffect(() => {
    if (!isOpen || !editItem || rulesLoading || rulesError || rulesInitialized.current) return
    setSelectedRuleIds(initialSelectedRuleIds)
    rulesInitialized.current = true
  }, [initialSelectedRuleIds, isOpen, editItem, rulesLoading, rulesError])
  useEffect(() => {
    if (!fieldErrors) return
    for (const [key, messages] of Object.entries(fieldErrors)) {
      if (key in EMPTY_FORM && messages[0]) setError(key as keyof FormState, { message: messages[0] })
    }
  }, [fieldErrors, setError])

  const blocked = !!(isSaving || rulesLoading || rulesError ||
    (activeTypeTab === 'document' && (libraryLoading || libraryError)))
  const submit = handleSubmit(async values => {
    if (blocked) return
    await onSave({ ...values, estimated_days: values.estimated_days ? Number(values.estimated_days) : null },
      activeTypeTab === 'document' ? selectedRuleIds : [])
  })
  const control = 'w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm'
  const field = (key: keyof FormState, label: string, children: React.ReactNode) => <div>
    <label htmlFor={'playbook-item-' + key} className="block text-sm font-medium text-gray-700 mb-1">
      {label}{key === 'name' && <span className="text-red-600"> *</span>}
    </label>
    {children}
    {errors[key] && <p id={'playbook-item-' + key + '-error'} role="alert" className="text-sm text-red-600">{errors[key]?.message}</p>}
  </div>
  const unavailableRuleIds = selectedRuleIds.filter(id => !ruleLibrary.some(rule => rule.id === id))
  return <Modal isOpen={isOpen} onClose={onClose} title={editItem ? 'Edit Item' : 'Add Item'} size="lg">
    {!editItem && <div className="flex border-b border-gray-200 mb-5">
      {(['step', 'document'] as ItemType[]).map(type => <button key={type} type="button"
        onClick={() => { setValue('item_type', type); if (type !== 'document') setSelectedRuleIds([]) }}
        className={'py-2.5 px-5 border-b-2 font-medium text-sm capitalize transition-colors -mb-px ' +
          (activeTypeTab === type ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700')}>
        {type}</button>)}
    </div>}
    {rulesLoading && <p role="status">Loading saved validation rules...</p>}
    {rulesError && <div role="alert"><p>{rulesError}</p><Button type="button" variant="secondary" onClick={onRetryRules}>Retry saved rules</Button></div>}
    {activeTypeTab === 'document' && libraryLoading && <p role="status">Loading validation rule choices...</p>}
    {activeTypeTab === 'document' && libraryError && <div role="alert"><p>{libraryError}</p><Button type="button" variant="secondary" onClick={onRetryLibrary}>Retry rule choices</Button></div>}
    {saveError && <p role="alert">{saveError}</p>}
    <form onSubmit={submit} noValidate className="space-y-4">
      <fieldset disabled={blocked} className="space-y-4">
        {field('name', 'Name', <input id="playbook-item-name" {...register('name')} aria-invalid={!!errors.name}
          aria-describedby={errors.name ? 'playbook-item-name-error' : undefined} className={control}
          placeholder={activeTypeTab === 'step' ? 'e.g., Client provides Certificate of Status' : 'e.g., Certificate of Insurance (COI)'} />)}
        {field('description', 'Description', <textarea id="playbook-item-description" {...register('description')} rows={3} className={control + ' resize-none'} placeholder="Optional details about this item" />)}
        {activeTypeTab === 'step' && <>
          {field('instructions', 'Instructions', <textarea id="playbook-item-instructions" {...register('instructions')} rows={3} className={control + ' resize-none'} placeholder="Step-by-step guidance for completing this item" />)}
          {field('estimated_days', 'Estimated Days', <input id="playbook-item-estimated_days" {...register('estimated_days')} type="number" min="0"
            aria-invalid={!!errors.estimated_days} aria-describedby={errors.estimated_days ? 'playbook-item-estimated_days-error' : undefined} className={control} placeholder="e.g., 5" />)}
        </>}
        {activeTypeTab === 'document' && field('document_type', 'Document Type', <input id="playbook-item-document_type" {...register('document_type')} className={control} placeholder="e.g., Government ID, Certificate, License" />)}
        <div className="grid grid-cols-3 gap-3 pt-1">
          {field('phase', 'Phase', <select id="playbook-item-phase" {...register('phase')} className={control + ' bg-white'}>
            <option value="">None</option>{EXPERT_STEP_PHASES.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>)}
          {field('assignment', 'Assignment', <select id="playbook-item-assignment" {...register('assignment')} className={control + ' bg-white'}>
            <option value="client">Client</option><option value="expert">Expert</option>
            {editItem?.assignment === 'both' && <option value="both">Both</option>}
          </select>)}
          {field('requirement_type', 'Requirement', <select id="playbook-item-requirement_type" {...register('requirement_type')} className={control + ' bg-white'}>
            <option value="required">Required</option><option value="optional">Optional</option>
          </select>)}
        </div>
        {activeTypeTab === 'document' && (ruleLibrary.length > 0 || unavailableRuleIds.length > 0) && <div className="pt-1">
          <p className="block text-sm font-medium text-gray-700 mb-2">Validation Rules
            <span className="ml-1 text-xs font-normal text-gray-400">(expert checks these against the agency record when reviewing)</span>
          </p>
          <div className="border border-gray-200 rounded-lg divide-y divide-gray-100">
            {unavailableRuleIds.map(id => <label key={id} className="flex items-center gap-3 px-4 py-3 text-sm text-gray-500">
              <input type="checkbox" checked disabled />Previously assigned rule (currently unavailable)</label>)}
            {ruleLibrary.map(rule => {
              const checked = selectedRuleIds.includes(rule.id)
              return <label key={rule.id} className={'flex items-start gap-3 px-4 py-3 cursor-pointer transition-colors ' + (checked ? 'bg-blue-50' : 'hover:bg-gray-50')}>
                <input type="checkbox" checked={checked} onChange={() => setSelectedRuleIds(ids => ids.includes(rule.id) ? ids.filter(id => id !== rule.id) : [...ids, rule.id])}
                  className="mt-0.5 h-4 w-4 rounded border-gray-300 text-brand focus:ring-brand flex-shrink-0" />
                <div className="min-w-0"><p className={'text-sm font-medium ' + (checked ? 'text-blue-800' : 'text-gray-800')}>{rule.name}</p>
                  {rule.description && <p className="text-xs text-gray-500 mt-0.5">{rule.description}</p>}</div>
              </label>
            })}
          </div>
          {selectedRuleIds.length > 0 && <p className="text-xs text-gray-500 mt-1.5">{selectedRuleIds.length} rule{selectedRuleIds.length !== 1 ? 's' : ''} selected</p>}
        </div>}
      </fieldset>
      <div className="flex justify-end gap-3 pt-2">
        <Button variant="secondary" type="button" disabled={isSaving} onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={blocked || !name.trim()} loading={isSaving}>{editItem ? 'Save Changes' : 'Add Item'}</Button>
      </div>
    </form>
  </Modal>
}
