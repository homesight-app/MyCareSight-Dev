'use client'
import { useEffect, useRef, useState } from 'react'
import Modal from '@/components/Modal'
import Button from '@/components/ui/PrimaryButton'
import PersonnelDetailsEditor, {
  type PersonnelDetailsEditorHandle,
} from '@/components/PersonnelDetailsEditor'
import { savePersonnelDetailsAction } from '@/app/actions/personnel-details'
import type { PersonnelTarget } from '@/lib/schemas/personnel-details'
interface Props {
  isOpen: boolean
  onClose: () => void
  target: PersonnelTarget
  personName: string
  onSuccess?: () => void
}
export default function PersonnelDetailsModal({
  isOpen,
  onClose,
  target,
  personName,
  onSuccess,
}: Props) {
  const editor = useRef<PersonnelDetailsEditorHandle>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setError(null)
  }, [isOpen, target.agencyId, target.userProfileId, target.caregiverMemberId])
  const save = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const data = await editor.current?.validate()
      if (!data) return
      const result = await savePersonnelDetailsAction(target, data)
      if (!result.success) {
        editor.current?.setServerErrors(result.fieldErrors ?? {})
        setError(result.error ?? 'Unable to save personnel details.')
        return
      }
      onSuccess?.()
      onClose()
    } catch {
      setError('Unable to confirm the save. Refresh before retrying.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        if (!busy) onClose()
      }}
      title="Personal & Employment Details"
      size="lg"
    >
      {isOpen && (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
          className="space-y-5"
        >
          <PersonnelDetailsEditor
            ref={editor}
            target={target}
            personName={personName}
            busy={busy}
          />
          {error && (
            <p role="alert" className="text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-3 border-t border-ui-border pt-4">
            <Button
              type="button"
              variant="secondary"
              onClick={onClose}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Save Details
            </Button>
          </div>
        </form>
      )}
    </Modal>
  )
}
