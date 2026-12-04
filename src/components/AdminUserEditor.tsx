'use client'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import type { z } from 'zod'
import Modal from '@/components/Modal'
import Button from '@/components/ui/PrimaryButton'
import EmailChangeForm from '@/components/EmailChangeForm'
import { managedUserEditorSchema } from '@/lib/schemas/email-change'

type Values = z.infer<typeof managedUserEditorSchema>
export default function AdminUserEditor({
  user,
  isSelf,
  agencies,
  onConfirm,
  onClose,
  isPending,
  error,
}: {
  user: {
    id: string
    fullName: string
    email: string
    role: string
    agencyId: string | null
  }
  isSelf: boolean
  agencies: { id: string; name: string }[]
  onConfirm: (
    input: Values
  ) => void | Promise<void | { fieldErrors?: Record<string, string[]> }>
  onClose: () => void
  isPending: boolean
  error: string | null
}) {
  const [emailBusy, setEmailBusy] = useState(false)
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    setError,
    formState: { errors, isDirty },
  } = useForm<Values>({
    resolver: zodResolver(managedUserEditorSchema),
    mode: 'onBlur',
    defaultValues: {
      fullName: user.fullName,
      role: user.role as Values['role'],
      agencyId: user.agencyId,
    },
  })
  const role = watch('role'),
    agencyRole = ['company_owner', 'care_coordinator', 'staff_member'].includes(
      role
    )
  const props = (field: keyof Values) => ({
    id: 'admin-user-' + field,
    'aria-invalid': !!errors[field],
    'aria-describedby': errors[field]
      ? 'admin-user-' + field + '-error'
      : undefined,
    className: 'w-full rounded border border-gray-300 px-3 py-2',
  })
  const errorFor = (field: keyof Values) =>
    errors[field] && (
      <p
        role="alert"
        id={'admin-user-' + field + '-error'}
        className="text-sm text-red-600"
      >
        {errors[field]?.message}
      </p>
    )
  const busy = isPending || emailBusy
  return (
    <Modal
      isOpen
      title="Edit User"
      subtitle={user.email}
      onClose={() => {
        if (!busy) onClose()
      }}
      size="md"
      closeOnBackdropClick={false}
    >
      <div className="space-y-5">
        <form
          noValidate
          onSubmit={handleSubmit(async (input) => {
            const result = await onConfirm(input)
            if (result?.fieldErrors)
              for (const [field, messages] of Object.entries(
                result.fieldErrors
              ))
                setError(field as keyof Values, { message: messages[0] })
          })}
          className="space-y-4"
        >
          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}
          <fieldset disabled={busy} className="space-y-4">
            <div>
              <label
                htmlFor="admin-user-fullName"
                className="block text-sm font-medium"
              >
                Full Name <span className="text-red-600">*</span>
              </label>
              <input {...props('fullName')} {...register('fullName')} />
              {errorFor('fullName')}
            </div>
            <div>
              <label
                htmlFor="admin-user-role"
                className="block text-sm font-medium"
              >
                Role
              </label>
              <select
                {...props('role')}
                {...register('role')}
                disabled={isSelf || busy}
                onChange={(event) => {
                  setValue('role', event.target.value as Values['role'], {
                    shouldDirty: true,
                  })
                  if (
                    ![
                      'company_owner',
                      'staff_member',
                      'care_coordinator',
                    ].includes(event.target.value)
                  )
                    setValue('agencyId', null, { shouldDirty: true })
                }}
              >
                {[
                  ['admin', 'Admin'],
                  ['company_owner', 'Agency Admin'],
                  ['care_coordinator', 'Care Coordinator'],
                  ['staff_member', 'Caregiver'],
                  ['expert', 'Expert'],
                ].map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              {errorFor('role')}
              {isSelf && (
                <p className="text-xs text-gray-500">
                  You cannot change your own role.
                </p>
              )}
            </div>
            {agencyRole && (
              <div>
                <label
                  htmlFor="admin-user-agencyId"
                  className="block text-sm font-medium"
                >
                  Agency
                </label>
                <select
                  {...props('agencyId')}
                  {...register('agencyId', {
                    setValueAs: (value: string) => value || null,
                  })}
                >
                  <option value="">No agency</option>
                  {agencies.map((agency) => (
                    <option key={agency.id} value={agency.id}>
                      {agency.name}
                    </option>
                  ))}
                </select>
                {errorFor('agencyId')}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={!isDirty} loading={isPending}>
                Save Changes
              </Button>
            </div>
          </fieldset>
        </form>
        <EmailChangeForm
          userId={user.id}
          currentEmail={user.email}
          onBusyChange={setEmailBusy}
          disabled={isPending}
        />
      </div>
    </Modal>
  )
}
