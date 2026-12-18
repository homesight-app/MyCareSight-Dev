'use client'

import { useEffect, useId, useState } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import PrimaryButton from '@/components/ui/PrimaryButton'
import {
  readManagerVisitTaskNotesAction, readManagerVisitTaskPageAction, updateManagerVisitTaskAction,
} from '@/app/actions/manager-visit-tasks'
import {
  managerVisitTaskFormSchema, type ManagerVisitTask, type ManagerVisitTaskForm, type ManagerVisitTaskPage,
  type ManagerVisitTaskNotes,
} from '@/lib/schemas/manager-visit-tasks'

function TaskDocumentation({
  visitId, task, canDocument, onSaved, onEditStateChange,
}: {
  visitId: string
  task: ManagerVisitTask
  canDocument: boolean
  onSaved: (completion: Pick<ManagerVisitTask, 'completed' | 'completedByManager'>) => void
  onEditStateChange: (state: 'idle' | 'dirty' | 'saving') => void
}) {
  const noteId = useId()
  const [before, setBefore] = useState<string | null>(null)
  const [notes, setNotes] = useState<ManagerVisitTaskNotes | null>(null)
  const [request, setRequest] = useState(0)
  const [notesError, setNotesError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [feedback, setFeedback] = useState('')
  const { register, handleSubmit, reset, setError, formState: { errors, isDirty, isSubmitting } } = useForm<ManagerVisitTaskForm>({
    resolver: zodResolver(managerVisitTaskFormSchema), mode: 'onBlur', defaultValues: { complete: false, note: '' },
  })
  const { id, name } = task

  useEffect(() => {
    onEditStateChange(isSubmitting ? 'saving' : isDirty ? 'dirty' : 'idle')
  }, [isDirty, isSubmitting, onEditStateChange])

  useEffect(() => {
    let current = true
    readManagerVisitTaskNotesAction(visitId, id, before).then(result => {
      if (!current) return
      if ('data' in result) setNotes(result.data)
      else setNotesError(result.error)
    }).catch(() => {
      if (current) setNotesError('Unable to load task notes.')
    })
    return () => { current = false }
  }, [visitId, id, before, request])

  function loadNotes(cursor: string | null) {
    setNotes(null)
    setNotesError('')
    setBefore(cursor)
    setRequest(value => value + 1)
  }

  const save = handleSubmit(async values => {
    setSaveError('')
    setFeedback('')
    try {
      const result = await updateManagerVisitTaskAction({ visitId, taskId: id, values })
      if (!result.success) {
        const noteError = result.fieldErrors?.note?.[0]
        if (noteError) setError('note', { message: noteError })
        else setSaveError(result.error)
        return
      }
      onSaved({ completed: result.completed, completedByManager: result.completedByManager })
      reset()
      setFeedback('Task update saved.')
      if (values.note) loadNotes(null)
    } catch {
      setSaveError('Unable to save the task update. Try again.')
    }
  })

  return <div className="mt-3 space-y-3 border-t border-gray-200 pt-3">
    {task.instructions && <p className="whitespace-pre-wrap break-words text-sm text-gray-700">
      <span className="font-medium">Instructions</span><br />{task.instructions}
    </p>}
    {canDocument && <form noValidate onSubmit={save} aria-label={`Update ${name}`} className="space-y-2">
      {!task.completed && <label className="flex min-h-8 items-center gap-2 text-sm">
        <input type="checkbox" {...register('complete')} disabled={isSubmitting} />
        Mark complete on behalf of the assigned caregiver
      </label>}
      <label htmlFor={noteId} className="block text-sm font-medium">Add task note</label>
      <textarea id={noteId} {...register('note')} rows={3} maxLength={4000} disabled={isSubmitting}
        aria-invalid={Boolean(errors.note)} aria-describedby={errors.note ? `${noteId}-help ${noteId}-error` : `${noteId}-help`}
        className="w-full rounded-ui-control border border-secondary-border px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus" />
      <p id={`${noteId}-help`} className="text-xs text-gray-600">Visible to authorized agency staff.</p>
      {errors.note && <p id={`${noteId}-error`} role="alert" className="text-xs text-danger">{errors.note.message}</p>}
      {saveError && <p role="alert" className="text-sm text-danger">{saveError}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <PrimaryButton type="submit" size="sm" loading={isSubmitting}>Save task update</PrimaryButton>
        <span role="status" className="text-sm text-gray-700">{feedback}</span>
      </div>
    </form>}
    <div className="space-y-2">
      <h4 className="text-sm font-medium">Task notes</h4>
      {notesError ? <div className="flex flex-wrap items-center gap-2">
        <p role="alert" className="text-sm text-danger">{notesError}</p>
        <PrimaryButton type="button" variant="secondary" size="sm" onClick={() => loadNotes(before)}>Retry notes</PrimaryButton>
      </div> : !notes ? <p role="status" className="text-sm text-gray-600">Loading task notes…</p>
        : notes.notes.length === 0 ? <p className="text-sm text-gray-600">No task notes yet.</p>
          : <ul className="divide-y divide-gray-200">{notes.notes.map(note => <li key={note.id} className="space-y-1 py-2">
            <p className="text-xs text-gray-600">
              {note.recordedByName && `${note.recordedByName} · `}
              {note.recordedByRole === 'company_owner' ? 'Agency Admin' : 'Care Coordinator'}
              {' · '}<time dateTime={new Date(note.recordedAt).toISOString()}>{new Date(note.recordedAt).toLocaleString()}</time>
            </p>
            <p className="whitespace-pre-wrap break-words text-sm text-gray-800">{note.note}</p>
          </li>)}</ul>}
      <div className="flex flex-wrap gap-2">
        {before && <PrimaryButton type="button" variant="secondary" size="sm" onClick={() => loadNotes(null)}>Newest notes</PrimaryButton>}
        {notes?.next && <PrimaryButton type="button" variant="secondary" size="sm" onClick={() => loadNotes(notes.next)}>Older notes</PrimaryButton>}
      </div>
    </div>
  </div>
}

export default function VisitTasksPanel({ visitId }: { visitId: string }) {
  const editorId = useId()
  const [page, setPage] = useState(0)
  const [data, setData] = useState<ManagerVisitTaskPage | null>(null)
  const [error, setError] = useState('')
  const [request, setRequest] = useState(0)
  const [openTask, setOpenTask] = useState<string | null>(null)
  const [editState, setEditState] = useState<'idle' | 'dirty' | 'saving'>('idle')
  const [showDiscard, setShowDiscard] = useState(false)

  useEffect(() => {
    let current = true
    readManagerVisitTaskPageAction(visitId, page).then(result => {
      if (!current) return
      if ('data' in result) setData(result.data)
      else setError(result.error)
    }).catch(() => {
      if (current) setError('Unable to load visit tasks.')
    })
    return () => { current = false }
  }, [visitId, page, request])

  function changePage(next: number) {
    setData(null)
    setOpenTask(null)
    setPage(next)
  }

  if (error) return <div className="flex flex-wrap items-center gap-2">
    <p role="alert" className="text-sm text-danger">{error}</p>
    <PrimaryButton type="button" size="sm" variant="secondary" onClick={() => {
      setError('')
      setRequest(value => value + 1)
    }}>Retry tasks</PrimaryButton>
  </div>
  if (!data) return <p role="status" className="text-sm text-gray-600">Loading visit tasks…</p>

  return <div className="space-y-3">
    {data.tasks.length === 0 ? <p className="text-sm text-gray-600">No care tasks listed.</p>
      : <ul className="space-y-2">{data.tasks.map(task => <li key={task.id} className="rounded-lg border border-gray-200 p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="font-medium text-gray-900">{task.name}</p>
            <p className={task.completed ? 'text-xs text-emerald-800' : 'text-xs text-gray-600'}>
              {task.completed ? task.completedByManager ? 'Completed by agency staff on behalf of the caregiver' : 'Completed' : 'Incomplete'}
            </p>
          </div>
          <PrimaryButton type="button" size="sm" variant="secondary"
            aria-label={`${openTask === task.id ? 'Close' : data.canDocument ? 'Update' : 'View'} ${task.name}`}
            aria-expanded={openTask === task.id} aria-controls={openTask === task.id ? editorId : undefined}
            disabled={editState === 'saving' || (editState === 'dirty' && openTask !== task.id)}
            onClick={() => {
              if (openTask === task.id && editState === 'dirty') setShowDiscard(true)
              else setOpenTask(openTask === task.id ? null : task.id)
            }}>
            {openTask === task.id ? 'Close' : data.canDocument ? 'Update task' : 'View task'}
          </PrimaryButton>
        </div>
        {openTask === task.id && <div id={editorId}>
          <TaskDocumentation visitId={visitId} task={task} canDocument={data.canDocument} onEditStateChange={setEditState}
            onSaved={completion => {
              setShowDiscard(false)
              setData(current => current && ({
                ...current, tasks: current.tasks.map(item => item.id === task.id ? { ...item, ...completion } : item),
              }))
            }} />
          {showDiscard && editState === 'dirty' && <div className="mt-2 flex flex-wrap items-center gap-2">
            <p role="status" className="text-sm text-gray-700">Discard the unsaved changes to this task?</p>
            <PrimaryButton type="button" size="sm" variant="secondary" onClick={() => setShowDiscard(false)}>Keep editing</PrimaryButton>
            <PrimaryButton type="button" size="sm" variant="danger" onClick={() => {
              setShowDiscard(false)
              setEditState('idle')
              setOpenTask(null)
            }}>Discard changes</PrimaryButton>
          </div>}
        </div>}
      </li>)}</ul>}
    {(page > 0 || data.hasNext) && <div className="flex justify-end gap-2">
      <PrimaryButton type="button" size="sm" variant="secondary" disabled={editState !== 'idle' || page === 0} onClick={() => changePage(page - 1)}>Previous tasks</PrimaryButton>
      <PrimaryButton type="button" size="sm" variant="secondary" disabled={editState !== 'idle' || !data.hasNext} onClick={() => changePage(page + 1)}>Next tasks</PrimaryButton>
    </div>}
  </div>
}
