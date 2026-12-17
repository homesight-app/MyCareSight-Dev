'use client'
import { forwardRef, useEffect, useImperativeHandle, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Loader2, LockKeyhole } from 'lucide-react'
import StateSelect from '@/components/ui/StateSelect'
import { normalizeUSState, US_STATE_NAMES_BY_CODE } from '@/lib/constants'
import { getPersonnelDetailsAction } from '@/app/actions/personnel-details'
import {
  personnelDetailsSchema,
  type PersonnelDetailsInput,
  type PersonnelTarget,
} from '@/lib/schemas/personnel-details'

export interface PersonnelDetailsEditorHandle {
  isDirty: () => boolean
  validate: () => Promise<PersonnelDetailsInput | null>
  setServerErrors: (errors: Record<string, string[]>) => void
}
export const EMPTY_PERSONNEL: PersonnelDetailsInput = {
  birth_date: '',
  hire_date: '',
  job_title: '',
  department: '',
  work_location: '',
  ssn: '',
  ssn_action: 'keep',
  home_address_street: '',
  home_address_city: '',
  home_address_state: '',
  home_address_zip: '',
}
const inputClass =
  'block w-full rounded-ui-control border border-ui-border-strong bg-surface px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-focus disabled:bg-surface-subtle disabled:text-foreground-muted read-only:bg-surface-subtle'

/** The standalone personnel dialog and combined person editor reuse these fields. */
const PersonnelDetailsEditor = forwardRef<
  PersonnelDetailsEditorHandle,
  { target: PersonnelTarget; personName: string; busy?: boolean }
>(function PersonnelDetailsEditor({ target, personName, busy = false }, ref) {
  const { agencyId, userProfileId, caregiverMemberId, keyStaffId } = target
  const [loading, setLoading] = useState(true),
    [loadError, setLoadError] = useState<string | null>(null),
    [ssnLast4, setSsnLast4] = useState<string | null>(null),
    [canEditSensitive, setCanEditSensitive] = useState(false),
    [employmentNeedsReview, setEmploymentNeedsReview] = useState(false),
    [legacyStartDate, setLegacyStartDate] = useState('')
  const {
    register,
    reset,
    watch,
    setValue,
    trigger,
    getValues,
    setError,
    formState: { errors, isDirty },
  } = useForm<PersonnelDetailsInput>({
    resolver: zodResolver(personnelDetailsSchema),
    mode: 'onBlur',
    defaultValues: EMPTY_PERSONNEL,
  })
  const ssnAction = watch('ssn_action')
  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadError(null)
    getPersonnelDetailsAction({ agencyId, userProfileId, caregiverMemberId, keyStaffId })
      .then((result) => {
        if (!active) return
        if (!result.success || !result.data) {
          setLoadError(result.error ?? 'Unable to load personnel details.')
          return
        }
        const d = result.data
        setSsnLast4(d.ssn_last4)
        setCanEditSensitive(d.can_edit_sensitive)
        setEmploymentNeedsReview(!!d.employment_needs_review)
        setLegacyStartDate(d.legacy_profile_start_date ?? '')
        reset({
          ...EMPTY_PERSONNEL,
          birth_date: d.birth_date,
          hire_date: d.hire_date,
          job_title: d.job_title ?? '',
          department: d.department ?? '',
          work_location: d.work_location ?? '',
          home_address_street: d.home_address_street,
          home_address_city: d.home_address_city,
          home_address_state: d.home_address_state,
          home_address_zip: d.home_address_zip,
        })
      })
      .catch(() => {
        if (active) setLoadError('Unable to load personnel details.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [agencyId, userProfileId, caregiverMemberId, keyStaffId, reset])
  useImperativeHandle(
    ref,
    () => ({
      isDirty: () => isDirty,
      validate: async () =>
        !loading && !loadError && (await trigger()) ? getValues() : null,
      setServerErrors: (messages) => {
        for (const [key, errors] of Object.entries(messages))
          setError(key as keyof PersonnelDetailsInput, { message: errors[0] })
      },
    }),
    [isDirty, loading, loadError, trigger, getValues, setError]
  )
  if (loading)
    return (
      <div className="flex justify-center py-8">
        <Loader2
          className="h-5 w-5 animate-spin"
          aria-label="Loading personnel details"
        />
      </div>
    )
  if (loadError)
    return (
      <p role="alert" className="text-danger">
        {loadError} Close and reopen the editor to retry.
      </p>
    )
  return (
    <div className="space-y-5">
      {' '}
      <p className="text-sm text-gray-600">
        Optional private details for{' '}
        <span className="font-medium text-gray-900">{personName}</span>.
      </p>
      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <LockKeyhole className="w-4 h-4 text-gray-500" aria-hidden />
          <h3 className="text-sm font-semibold text-gray-900">
            Restricted personal information
          </h3>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="personnel-birth-date"
              className="block text-sm font-medium text-gray-700 mb-1"
            >
              Birth date <span className="text-gray-400">(optional)</span>
            </label>
            {canEditSensitive ? (
              <input
                id="personnel-birth-date"
                type="date"
                {...register('birth_date')}
                disabled={busy}
                className={inputClass}
              />
            ) : (
              <>
                <input type="hidden" {...register('birth_date')} />
                <div
                  id="personnel-birth-date"
                  className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-600"
                >
                  {watch('birth_date') || 'Not provided'}
                </div>
              </>
            )}
            {errors.birth_date && (
              <p className="mt-1 text-xs text-red-600">
                {errors.birth_date.message}
              </p>
            )}
          </div>
          <div>
            <label
              htmlFor="personnel-ssn"
              className="block text-sm font-medium text-gray-700 mb-1"
            >
              SSN <span className="text-gray-400">(optional)</span>
            </label>
            {canEditSensitive ? (
              <>
                <input
                  id="personnel-ssn"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder={
                    ssnLast4 && ssnAction !== 'clear'
                      ? `Stored ending in ${ssnLast4}`
                      : 'XXX-XX-XXXX'
                  }
                  {...register('ssn', {
                    onChange: (event) =>
                      setValue(
                        'ssn_action',
                        event.target.value ? 'replace' : 'keep',
                        { shouldDirty: true, shouldValidate: true }
                      ),
                  })}
                  disabled={busy || ssnAction === 'clear'}
                  className={inputClass}
                />
                <input type="hidden" {...register('ssn_action')} />
                <div className="mt-1 flex items-center justify-between gap-3">
                  <p className="text-xs text-gray-500">
                    {ssnLast4 && ssnAction !== 'clear'
                      ? `Current value ends in ${ssnLast4}. Enter all 9 digits to replace it.`
                      : 'The complete value is encrypted before storage and is never displayed again.'}
                  </p>
                  {ssnLast4 && (
                    <button
                      type="button"
                      className="text-xs text-red-600 hover:text-red-700"
                      onClick={() => {
                        setValue('ssn', '', { shouldDirty: true })
                        setValue(
                          'ssn_action',
                          ssnAction === 'clear' ? 'keep' : 'clear',
                          { shouldDirty: true, shouldValidate: true }
                        )
                      }}
                    >
                      {ssnAction === 'clear' ? 'Keep stored SSN' : 'Remove SSN'}
                    </button>
                  )}
                </div>
                {errors.ssn && (
                  <p className="mt-1 text-xs text-red-600">
                    {errors.ssn.message}
                  </p>
                )}
              </>
            ) : (
              <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-600">
                {ssnLast4 ? `***-**-${ssnLast4}` : 'Not provided'}
              </div>
            )}
          </div>
        </div>
      </section>
      <section className="space-y-4 border-t border-gray-100 pt-5">
        <h3 className="text-sm font-semibold text-gray-900">Employment</h3>
        {employmentNeedsReview && (
          <p className="text-sm text-warning-subtle-foreground">
            Previous profile employment values are shown for administrator
            review. Saving confirms the values below.
          </p>
        )}
        {legacyStartDate && legacyStartDate !== watch('hire_date') && (
          <p className="text-sm text-foreground-muted">
            Previous profile start date: {legacyStartDate}. This has not been
            used as the hire date.
          </p>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {(['job_title', 'department', 'work_location'] as const).map(
            (field) => (
              <div key={field}>
                <label
                  htmlFor={'personnel-' + field}
                  className="block text-sm font-medium mb-1"
                >
                  {
                    {
                      job_title: 'Job title',
                      department: 'Department',
                      work_location: 'Work location',
                    }[field]
                  }
                </label>
                <input
                  id={'personnel-' + field}
                  {...register(field)}
                  aria-invalid={!!errors[field]}
                  aria-describedby={
                    errors[field] ? 'personnel-error-' + field : undefined
                  }
                  readOnly={!canEditSensitive}
                  disabled={busy}
                  className={inputClass}
                />
                {errors[field] && (
                  <p
                    id={'personnel-error-' + field}
                    role="alert"
                    className="text-sm text-danger"
                  >
                    {errors[field]?.message}
                  </p>
                )}
              </div>
            )
          )}
        </div>
        <div className="max-w-xs">
          <label
            htmlFor="personnel-hire-date"
            className="block text-sm font-medium text-gray-700 mb-1"
          >
            Hire date <span className="text-gray-400">(optional)</span>
          </label>
          <input
            id="personnel-hire-date"
            type="date"
            {...register('hire_date')}
            readOnly={!canEditSensitive}
            disabled={busy}
            className={inputClass}
          />
          {errors.hire_date && (
            <p className="mt-1 text-xs text-red-600">
              {errors.hire_date.message}
            </p>
          )}
        </div>
      </section>
      <section className="space-y-4 border-t border-gray-100 pt-5">
        <h3 className="text-sm font-semibold text-gray-900">
          Personal / home address
        </h3>
        <div>
          <label
            htmlFor="personnel-street"
            className="block text-sm font-medium text-gray-700 mb-1"
          >
            Street address <span className="text-gray-400">(optional)</span>
          </label>
          <input
            id="personnel-street"
            {...register('home_address_street')}
            disabled={busy}
            className={inputClass}
          />
          {errors.home_address_street && (
            <p className="mt-1 text-xs text-red-600">
              {errors.home_address_street.message}
            </p>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_7rem_9rem] gap-4">
          <div>
            <label
              htmlFor="personnel-city"
              className="block text-sm font-medium text-gray-700 mb-1"
            >
              City
            </label>
            <input
              id="personnel-city"
              {...register('home_address_city')}
              disabled={busy}
              className={inputClass}
            />
            {errors.home_address_city && (
              <p className="mt-1 text-xs text-red-600">
                {errors.home_address_city.message}
              </p>
            )}
          </div>
          <div>
            <label
              htmlFor="personnel-state"
              className="block text-sm font-medium text-gray-700 mb-1"
            >
              State
            </label>
            <StateSelect
              id="personnel-state"
              {...register('home_address_state')}
              value={normalizeUSState(watch('home_address_state') ?? '')}
              currentValue={normalizeUSState(watch('home_address_state') ?? '')}
              onChange={(event) => {
                const value = event.target.value
                setValue(
                  'home_address_state',
                  Object.entries(US_STATE_NAMES_BY_CODE).find(
                    ([, name]) => name === value
                  )?.[0] ?? value,
                  { shouldDirty: true, shouldValidate: true }
                )
              }}
              disabled={busy}
              className={inputClass}
            />
            {errors.home_address_state && (
              <p className="mt-1 text-xs text-red-600">
                {errors.home_address_state.message}
              </p>
            )}
          </div>
          <div>
            <label
              htmlFor="personnel-zip"
              className="block text-sm font-medium text-gray-700 mb-1"
            >
              ZIP
            </label>
            <input
              id="personnel-zip"
              {...register('home_address_zip')}
              disabled={busy}
              className={inputClass}
            />
            {errors.home_address_zip && (
              <p className="mt-1 text-xs text-red-600">
                {errors.home_address_zip.message}
              </p>
            )}
          </div>
        </div>
      </section>
    </div>
  )
})
export default PersonnelDetailsEditor
