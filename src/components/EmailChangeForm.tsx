'use client'
import { useEffect, useId, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import Button from '@/components/ui/PrimaryButton'
import EmailInput from '@/components/ui/EmailInput'
import {
  emailChangeRequestSchema,
  type EmailChangeRequestInput,
} from '@/lib/schemas/email-change'
import { requestUserEmailChangeAction } from '@/app/actions/user-email-change'

/** Shared self/admin flow; this form never changes the login address directly. */
export default function EmailChangeForm({
  userId,
  currentEmail,
  onBusyChange,
  disabled = false,
}: {
  userId: string
  currentEmail: string
  onBusyChange?: (busy: boolean) => void
  disabled?: boolean
}) {
  const id = useId(),
    [open, setOpen] = useState(false),
    [error, setErrorMessage] = useState<string | null>(null),
    [sent, setSent] = useState(false)
  const {
    register,
    handleSubmit,
    setError,
    resetField,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<EmailChangeRequestInput>({
    resolver: zodResolver(emailChangeRequestSchema),
    mode: 'onBlur',
    defaultValues: { userId, email: '', currentPassword: '' },
  })
  useEffect(() => {
    onBusyChange?.(isSubmitting)
    return () => onBusyChange?.(false)
  }, [isSubmitting, onBusyChange])
  const submit = handleSubmit(async (values) => {
    setErrorMessage(null)
    setSent(false)
    try {
      const result = await requestUserEmailChangeAction({ ...values, userId })
      if (!result.success) {
        setErrorMessage(result.error)
        if ('fieldErrors' in result)
          for (const [key, messages] of Object.entries(
            result.fieldErrors ?? {}
          ))
            setError(key as keyof EmailChangeRequestInput, {
              message: messages[0],
            })
        return
      }
      setSent(true)
    } catch {
      setErrorMessage(
        'Unable to confirm the request. Your current login email is unchanged. Refresh before retrying.'
      )
    } finally {
      setValue('currentPassword', '', { shouldValidate: false })
    }
  })
  return (
    <section
      aria-label="Login email"
      className="space-y-3 border-t border-gray-200 pt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-semibold">Login email</h3>
          <p className="break-all text-sm text-gray-600">{currentEmail}</p>
        </div>
        {!open && (
          <Button
            type="button"
            variant="secondary"
            disabled={disabled}
            onClick={() => setOpen(true)}
          >
            Change login email
          </Button>
        )}
      </div>
      {open && (
        <form noValidate onSubmit={submit} className="space-y-3">
          <p className="text-sm text-gray-500">
            Confirm your own current password to send a verification link. The
            current email remains usable until the new address is confirmed. The
            account ID, role, agency and password stay the same.
          </p>
          <fieldset disabled={isSubmitting || disabled} className="space-y-3">
            <div>
              <label
                htmlFor={id + '-email'}
                className="block text-sm font-medium"
              >
                New email address <span className="text-red-600">*</span>
              </label>
              <EmailInput
                id={id + '-email'}
                {...register('email')}
                autoComplete="email"
                className="w-full rounded border border-gray-300 px-3 py-2"
                aria-invalid={!!errors.email}
                aria-describedby={
                  errors.email ? id + '-email-error' : undefined
                }
              />
              {errors.email && (
                <p
                  id={id + '-email-error'}
                  role="alert"
                  className="text-sm text-red-600"
                >
                  {errors.email.message}
                </p>
              )}
            </div>
            <div>
              <label
                htmlFor={id + '-password'}
                className="block text-sm font-medium"
              >
                Your current password <span className="text-red-600">*</span>
              </label>
              <input
                id={id + '-password'}
                type="password"
                {...register('currentPassword')}
                autoComplete="current-password"
                className="w-full rounded border border-gray-300 px-3 py-2"
                aria-invalid={!!errors.currentPassword}
                aria-describedby={
                  errors.currentPassword ? id + '-password-error' : undefined
                }
              />
              {errors.currentPassword && (
                <p
                  id={id + '-password-error'}
                  role="alert"
                  className="text-sm text-red-600"
                >
                  {errors.currentPassword.message}
                </p>
              )}
            </div>
            <div className="flex gap-2">
              <Button type="submit" loading={isSubmitting}>
                Send confirmation
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setOpen(false)
                  resetField('currentPassword')
                }}
              >
                Close
              </Button>
            </div>
          </fieldset>
          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}
          {sent && (
            <p role="status" className="text-sm text-green-700">
              Confirmation sent to the new address. The link expires in 30
              minutes. After confirmation, sign in with the new email and
              existing password.
            </p>
          )}
        </form>
      )}
    </section>
  )
}
