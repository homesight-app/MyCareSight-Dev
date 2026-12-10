'use client'

import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Lock, Trash2, ChevronUp, ChevronDown, Plus } from 'lucide-react'
import {
  createAgencyLeadStageAction,
  updateAgencyLeadStageAction,
  deleteAgencyLeadStageAction,
  reorderAgencyLeadStagesAction,
} from '@/app/actions/agency-lead-stages'
import { agencyLeadStageLabel, type AgencyLeadStage } from '@/lib/constants/lead-configs'
import { agencyStageRenameSchema } from '@/lib/schemas/agency-lead-stage'

const COLOR_PRESETS = [
  { label: 'Gray',   value: 'bg-gray-100 text-gray-600',    swatch: 'bg-gray-400' },
  { label: 'Blue',   value: 'bg-blue-100 text-blue-700',    swatch: 'bg-blue-500' },
  { label: 'Indigo', value: 'bg-indigo-100 text-indigo-700', swatch: 'bg-indigo-500' },
  { label: 'Cyan',   value: 'bg-cyan-100 text-cyan-700',    swatch: 'bg-cyan-500' },
  { label: 'Yellow', value: 'bg-yellow-100 text-yellow-700', swatch: 'bg-yellow-400' },
  { label: 'Orange', value: 'bg-orange-100 text-orange-700', swatch: 'bg-orange-500' },
  { label: 'Purple', value: 'bg-purple-100 text-purple-700', swatch: 'bg-purple-500' },
  { label: 'Green',  value: 'bg-green-100 text-green-700',  swatch: 'bg-green-500' },
]

interface Props {
  agencyId: string
  initialStages: AgencyLeadStage[]
}

export default function AgencyLeadStageSettings({ agencyId, initialStages }: Props) {
  const [stages, setStages] = useState<AgencyLeadStage[]>(() => initialStages.map(stage => ({ ...stage, label: agencyLeadStageLabel(stage) })))
  const [editingId, setEditingId] = useState<string | null>(null)
  const { register, reset, handleSubmit, setError: setFieldError, formState: { errors } } = useForm<{ label: string }>({
    resolver: zodResolver(agencyStageRenameSchema), mode: 'onBlur', defaultValues: { label: '' },
  })
  const [colorPickerId, setColorPickerId] = useState<string | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const customStages = stages.filter(s => !s.is_entry && !s.is_won && !s.is_lost)
  const startEdit = (stage: AgencyLeadStage) => {
    setEditingId(stage.id)
    reset({ label: stage.label })
  }

  const cancelEdit = () => {
    setEditingId(null)
    reset({ label: '' })
  }

  const saveLabel = async (stage: AgencyLeadStage, values: { label: string }) => {
    if (saving) return
    setSaving(stage.id)
    const result = await updateAgencyLeadStageAction(agencyId, stage.id, { label: values.label })
    setSaving(null)
    if (!result.success) {
      if ('fieldErrors' in result && result.fieldErrors?.label?.[0]) {
        setFieldError('label', { message: result.fieldErrors.label[0] })
        return
      }
      setError(result.error ?? 'Failed to save')
      return
    }
    setStages(prev => prev.map(s => s.id === stage.id ? { ...s, label: result.data?.label ?? values.label } : s))
    setEditingId(null)
  }

  const saveColor = async (stageId: string, color: string) => {
    setSaving(stageId)
    const result = await updateAgencyLeadStageAction(agencyId, stageId, { color })
    setSaving(null)
    if (!result.success) {
      setError(result.error ?? 'Failed to save')
      return
    }
    setStages(prev => prev.map(s => s.id === stageId ? { ...s, color } : s))
    setColorPickerId(null)
  }

  const deleteStage = async (stageId: string) => {
    if (!confirm('Delete this stage? It can only be deleted if no leads are assigned to it.')) return
    setSaving(stageId)
    const result = await deleteAgencyLeadStageAction(agencyId, stageId)
    setSaving(null)
    if (!result.success) {
      setError(result.error ?? 'Failed to delete')
      return
    }
    setStages(prev => prev.filter(s => s.id !== stageId))
  }

  const moveStage = async (stageId: string, direction: 'up' | 'down') => {
    const custom = [...customStages]
    const idx = custom.findIndex(s => s.id === stageId)
    if (idx === -1) return
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1
    if (swapIdx < 0 || swapIdx >= custom.length) return

    const reordered = [...custom]
    ;[reordered[idx], reordered[swapIdx]] = [reordered[swapIdx], reordered[idx]]

    const newFullOrder = [
      stages.find(s => s.is_entry)!,
      ...reordered,
      stages.find(s => s.is_won)!,
      stages.find(s => s.is_lost)!,
    ].filter(Boolean)
    setStages(newFullOrder)

    const orderedIds = newFullOrder.map(s => s.id)
    const result = await reorderAgencyLeadStagesAction(agencyId, orderedIds)
    if (!result.success) {
      setStages(stages)
      setError(result.error ?? 'Failed to reorder')
    }
  }

  const addStage = async () => {
    const result = await createAgencyLeadStageAction(agencyId, {
      label: 'New Stage',
      color: 'bg-gray-100 text-gray-600',
    })
    if (!result.success) {
      setError(result.error ?? 'Failed to add stage')
      return
    }
    if (result.data) {
      const newStage: AgencyLeadStage = {
        id: result.data.id,
        key: result.data.key,
        label: result.data.label,
        color: result.data.color,
        sort_order: result.data.sort_order,
        is_entry: false,
        is_won: false,
        is_lost: false,
      }
      setStages(prev => {
        const wonIdx = prev.findIndex(s => s.is_won)
        const next = [...prev]
        next.splice(wonIdx, 0, newStage)
        return next
      })
      startEdit(newStage)
    }
  }

  const badgeCls = (color: string) => {
    const parts = color.split(' ')
    return `${parts[0]} ${parts[1]} px-2 py-0.5 rounded-full text-xs font-medium`
  }

  return (
    <div className="space-y-3">
      {error && (
        <div role="alert" className="px-3 py-2 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
          {error}
          <button className="ml-2 underline text-xs" onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}

      <div className="space-y-1">
        {stages.map((stage, stageIdx) => {
          const isLocked = stage.is_entry || stage.is_won || stage.is_lost
          const isEditing = editingId === stage.id
          const isSaving = saving === stage.id
          const customIdx = customStages.findIndex(s => s.id === stage.id)
          const canMoveUp = !isLocked && customIdx > 0
          const canMoveDown = !isLocked && customIdx < customStages.length - 1

          return (
            <div
              key={stage.id}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-lg border ${isLocked ? 'bg-gray-50 border-gray-100' : 'bg-white border-gray-200'}`}
            >
              {/* Drag handle placeholder / reorder buttons */}
              <div className="flex flex-col gap-0.5 flex-shrink-0">
                <button
                  type="button"
                  disabled={!canMoveUp || isSaving}
                  aria-label={`Move ${stage.label} up`}
                  title={`Move ${stage.label} up`}
                  onClick={() => moveStage(stage.id, 'up')}
                  className="text-primary hover:text-primary-hover rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:text-foreground-subtle disabled:hover:text-foreground-subtle disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  <ChevronUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={!canMoveDown || isSaving}
                  aria-label={`Move ${stage.label} down`}
                  title={`Move ${stage.label} down`}
                  onClick={() => moveStage(stage.id, 'down')}
                  className="text-primary hover:text-primary-hover rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:text-foreground-subtle disabled:hover:text-foreground-subtle disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  <ChevronDown className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Color swatch */}
              <div className="relative flex-shrink-0">
                <button
                  type="button"
                  disabled={isLocked || isSaving}
                  onClick={() => setColorPickerId(colorPickerId === stage.id ? null : stage.id)}
                  className="w-5 h-5 rounded-full border-2 border-white shadow-sm disabled:cursor-not-allowed"
                  style={{}}
                >
                  <span className={`block w-full h-full rounded-full ${COLOR_PRESETS.find(p => p.value === stage.color)?.swatch ?? 'bg-gray-400'}`} />
                </button>
                {colorPickerId === stage.id && (
                  <div className="absolute left-0 top-7 z-20 bg-white border border-gray-200 rounded-lg shadow-lg p-2 flex gap-1.5 flex-wrap w-40">
                    {COLOR_PRESETS.map(preset => (
                      <button
                        key={preset.value}
                        type="button"
                        title={preset.label}
                        onClick={() => saveColor(stage.id, preset.value)}
                        className={`w-6 h-6 rounded-full border-2 ${preset.value === stage.color ? 'border-gray-800' : 'border-white'} shadow-sm hover:scale-110 transition-transform`}
                      >
                        <span className={`block w-full h-full rounded-full ${preset.swatch}`} />
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Label */}
              <div className="flex-1 min-w-0">
                {isEditing ? (
                  <form noValidate onSubmit={handleSubmit(values => saveLabel(stage, values))}>
                    <input
                      type="text"
                      aria-label="Stage name"
                      aria-invalid={!!errors.label}
                      aria-describedby={errors.label ? `stage-name-error-${stage.id}` : undefined}
                      {...register('label', { onBlur: () => { void handleSubmit(values => saveLabel(stage, values))() } })}
                      onKeyDown={e => {
                        if (e.key === 'Escape') { e.preventDefault(); cancelEdit() }
                      }}
                      autoFocus
                      className="w-full px-2 py-0.5 text-sm border border-blue-400 rounded focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                    {errors.label && (
                      <p id={`stage-name-error-${stage.id}`} role="alert" className="mt-0.5 text-xs text-red-600">{errors.label.message}</p>
                    )}
                  </form>
                ) : (
                  <button
                    type="button"
                    disabled={isLocked}
                    onClick={() => !isLocked && startEdit(stage)}
                    className={`text-sm font-medium text-left w-full truncate ${isLocked ? 'text-gray-500 cursor-default' : 'text-gray-800 hover:text-blue-600'}`}
                  >
                    <span className={badgeCls(stage.color)}>{stage.label}</span>
                  </button>
                )}
              </div>

              {/* Lock / Delete */}
              <div className="flex-shrink-0 flex items-center gap-1">
                {isLocked ? (
                  <span title={stage.is_entry ? 'Entry stage — locked' : stage.is_won ? 'Closed – Signed — conversion gate, locked' : 'Closed – Not Signed — locked'}>
                    <Lock className="w-3.5 h-3.5 text-gray-300" />
                  </span>
                ) : (
                  <button
                    type="button"
                    aria-label={`Delete ${stage.label}`}
                    disabled={isSaving}
                    onClick={() => deleteStage(stage.id)}
                    className="text-gray-300 hover:text-red-500 transition-colors disabled:opacity-40"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>

      <button
        type="button"
        onClick={addStage}
        className="inline-flex items-center gap-1.5 text-sm text-blue-600 hover:text-blue-700 font-medium"
      >
        <Plus className="w-4 h-4" />
        Add Stage
      </button>

      <p className="text-xs text-gray-400">
        Click a stage label to rename it. Click a color swatch to change color. Locked stages (New, Closed – Signed, Closed – Not Signed) cannot be renamed or deleted.
      </p>
    </div>
  )
}
