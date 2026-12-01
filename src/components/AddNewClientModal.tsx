'use client'

import { useState, useEffect } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { X, Plus } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { createAgencyAdminAccount } from '@/app/actions/users'
import { US_STATES } from '@/lib/constants'
import PhoneInput from '@/components/ui/PhoneInput'
import EmailInput from '@/components/ui/EmailInput'
import { showValidationToast, showSuccessToast } from '@/lib/form-validation-toast'
import { agencyAdminFormSchema, type AgencyAdminFormData } from '@/lib/schemas/client'
import { convertPatientLeadToClientAction } from '@/app/actions/leads'
import { createCareRecipientAction } from '@/app/actions/patients'
import { careRecipientCreateSchema, careRecipientDefaults, type CareRecipientCreateData } from '@/lib/schemas/care-recipient'

type AddNewClientModalMode = 'agency_admin' | 'care_recipient'

interface AddNewClientModalProps {
  isOpen: boolean
  onClose: () => void
  /** Care recipient inserts return the inserted row for immediate list merge; agency admin ignores args. */
  onSuccess?: (insertedPatient?: Record<string, unknown>) => void
  /** When 'agency_admin', form targets clients table (company/contact fields). When 'care_recipient', targets patients. */
  mode?: AddNewClientModalMode
  /** Pre-fills contact fields when opening from a lead conversion. */
  prefill?: {
    firstName?: string
    lastName?: string
    email?: string
    phone?: string
    streetAddress?: string
    city?: string
    state?: string
    zipCode?: string
  }
  /** Enables the transactional lead conversion flow and creates the client in In-Progress status. */
  conversionLeadId?: string | null
}

export default function AddNewClientModal({ isOpen, onClose, onSuccess, mode = 'care_recipient', prefill, conversionLeadId }: AddNewClientModalProps) {
  const router = useRouter()
  const [isLoading, setIsLoading] = useState(false)
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null)
  const { firstName: prefillFirstName, lastName: prefillLastName, email: prefillEmail, phone: prefillPhone,
    streetAddress: prefillStreet, city: prefillCity, state: prefillState, zipCode: prefillZip } = prefill ?? {}

  // ─── Agency admin form (RHF + Zod) ───────────────────────────────────────
  const {
    register: agencyRegister,
    handleSubmit: agencyHandleSubmit,
    formState: { errors: agencyErrors },
    reset: resetAgencyForm,
  } = useForm<AgencyAdminFormData>({
    resolver: zodResolver(agencyAdminFormSchema),
    mode: 'onBlur',
    defaultValues: {
      first_name: '',
      last_name: '',
      contact_email: '',
      contact_phone: '',
      job_title: '',
      department: '',
      work_location: '',
      status: 'active',
    },
  })

  useEffect(() => {
    if (!isOpen) resetAgencyForm()
  }, [isOpen, resetAgencyForm])

  const onAgencySubmit = async (data: AgencyAdminFormData) => {
    setIsLoading(true)
    try {
      const result = await createAgencyAdminAccount(
        data.first_name.trim(),
        data.last_name.trim(),
        data.contact_email.trim(),
        data.contact_phone?.trim() ?? '',
        data.job_title?.trim() || undefined,
        data.department?.trim() || undefined,
        data.work_location.trim(),
        data.status
      )
      if (result.error) {
        showValidationToast({ error: result.error })
        return
      }
      showSuccessToast('Agency admin added successfully')
      resetAgencyForm()
      onSuccess?.()
      await router.refresh()
      onClose()
    } finally {
      setIsLoading(false)
    }
  }

  const {
    register: careRegister, handleSubmit: careHandleSubmit, reset: resetCareForm,
    setError: setCareError, formState: { errors: careErrors },
  } = useForm<CareRecipientCreateData>({
    resolver: zodResolver(careRecipientCreateSchema), mode: 'onBlur', defaultValues: careRecipientDefaults,
  })

  useEffect(() => {
    if (!isOpen) return
    resetCareForm({
      ...careRecipientDefaults,
      first_name: prefillFirstName ?? '', last_name: prefillLastName ?? '',
      email_address: prefillEmail ?? '', phone_number: prefillPhone ?? '',
      street_address: prefillStreet ?? '', city: prefillCity ?? '',
      state: prefillState ?? '', zip_code: prefillZip ?? '',
    })
    setDuplicateWarning(null)
  }, [isOpen, conversionLeadId, prefillFirstName, prefillLastName, prefillEmail, prefillPhone, prefillStreet, prefillCity, prefillState, prefillZip, resetCareForm])

  const careField = (name: keyof CareRecipientCreateData) => ({
    ...careRegister(name), 'aria-invalid': Boolean(careErrors[name]),
    'aria-describedby': careErrors[name] ? name + '-error' : undefined,
  })
  const careError = (name: keyof CareRecipientCreateData) => careErrors[name]
    ? <p id={name + '-error'} role="alert" className="mt-1 text-sm text-red-600">{careErrors[name]?.message}</p>
    : null

  if (!isOpen) return null

  const handleCareRecipientSubmit = async (formData: CareRecipientCreateData) => {
    setIsLoading(true)

    try {
      if (conversionLeadId) {
        const result = await convertPatientLeadToClientAction({
          leadId: conversionLeadId,
          firstName: formData.first_name,
          lastName: formData.last_name,
          phone: formData.phone_number,
          email: formData.email_address,
          streetAddress: formData.street_address,
          city: formData.city,
          state: formData.state,
          zipCode: formData.zip_code,
          confirmPossibleDuplicate: Boolean(duplicateWarning),
        })
        if (result.requiresDuplicateConfirmation) {
          setDuplicateWarning(result.error ?? 'A possible duplicate client was found.')
          return
        }
        if (!result.success || !result.patient) {
          const conversionFields: Record<string, keyof CareRecipientCreateData> = {
            firstName: 'first_name', lastName: 'last_name', phone: 'phone_number', email: 'email_address',
            streetAddress: 'street_address', city: 'city', state: 'state', zipCode: 'zip_code',
          }
          if (result.fieldErrors) Object.entries(result.fieldErrors).forEach(([key, messages]) => {
            if (conversionFields[key]) setCareError(conversionFields[key], { message: messages[0] })
          })
          else showValidationToast({ error: result.error ?? 'Unable to convert this lead.' })
          return
        }
        showSuccessToast('Lead converted to client intake')
        onSuccess?.(result.patient)
        await router.refresh()
        onClose()
        return
      }
      const result = await createCareRecipientAction(formData)
      if (!result.success) {
        if (result.fieldErrors) Object.entries(result.fieldErrors).forEach(([key, messages]) =>
          setCareError(key as keyof CareRecipientCreateData, { message: messages[0] }))
        else showValidationToast({ error: result.error ?? 'Unable to create client.' })
        return
      }
      resetCareForm(careRecipientDefaults)
      showSuccessToast('Client added successfully')
      onSuccess?.(result.patient)
      await router.refresh()
      onClose()
    } catch {
      showValidationToast({ error: 'An unexpected error occurred. Please try again.' })
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-4xl max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
          <div>
            <h2 className="text-2xl font-bold text-gray-900">
              {mode === 'agency_admin' ? 'Add New Agency Admin' : conversionLeadId ? 'Convert Lead to Client' : 'Add New Care Recipient'}
            </h2>
            <p className="text-sm text-gray-600 mt-1">
              {mode === 'agency_admin'
                ? 'Add an agency admin. Data is stored in user_profiles first, then in the clients table. A login link will be sent to the contact email.'
                : conversionLeadId
                  ? 'Confirm the basic contact information. Clinical and insurance information will be collected during intake.'
                  : 'Only first and last name are required. Add the remaining information when it becomes available.'}
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
            aria-label="Close"
          >
            <X className="w-5 h-5 text-gray-500" />
          </button>
        </div>

        {mode === 'agency_admin' ? (
          <form onSubmit={agencyHandleSubmit(onAgencySubmit)} noValidate className="p-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="first_name" className="block text-sm font-semibold text-gray-700 mb-2">
                  First Name <span className="text-red-500">*</span>
                </label>
                <input
                  {...agencyRegister('first_name')}
                  type="text"
                  id="first_name"
                  placeholder="Jane"
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
                {agencyErrors.first_name && <p className="mt-1 text-sm text-red-600">{agencyErrors.first_name.message}</p>}
              </div>
              <div>
                <label htmlFor="last_name" className="block text-sm font-semibold text-gray-700 mb-2">
                  Last Name <span className="text-red-500">*</span>
                </label>
                <input
                  {...agencyRegister('last_name')}
                  type="text"
                  id="last_name"
                  placeholder="Smith"
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
                {agencyErrors.last_name && <p className="mt-1 text-sm text-red-600">{agencyErrors.last_name.message}</p>}
              </div>
              <div>
                <label htmlFor="contact_email" className="block text-sm font-semibold text-gray-700 mb-2">
                  Contact Email <span className="text-red-500">*</span>
                </label>
                <EmailInput
                  {...agencyRegister('contact_email')}
                  id="contact_email"
                  placeholder="contact@company.com"
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  error={agencyErrors.contact_email?.message}
                />
              </div>
              <div>
                <label htmlFor="contact_phone" className="block text-sm font-semibold text-gray-700 mb-2">
                  Contact Phone
                </label>
                <PhoneInput
                  {...agencyRegister('contact_phone')}
                  id="contact_phone"
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  error={agencyErrors.contact_phone?.message}
                />
              </div>
              <div>
                <label htmlFor="job_title" className="block text-sm font-semibold text-gray-700 mb-2">
                  Job Title
                </label>
                <input
                  {...agencyRegister('job_title')}
                  type="text"
                  id="job_title"
                  placeholder="Operations Manager"
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
              </div>
              <div>
                <label htmlFor="department" className="block text-sm font-semibold text-gray-700 mb-2">
                  Department
                </label>
                <input
                  {...agencyRegister('department')}
                  type="text"
                  id="department"
                  placeholder="Licensing"
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
              </div>
              <div>
                <label htmlFor="work_location" className="block text-sm font-semibold text-gray-700 mb-2">
                  Work Location <span className="text-red-500">*</span>
                </label>
                <input
                  {...agencyRegister('work_location')}
                  type="text"
                  id="work_location"
                  placeholder="Austin, TX"
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
                {agencyErrors.work_location && <p className="mt-1 text-sm text-red-600">{agencyErrors.work_location.message}</p>}
              </div>
              <div>
                <label htmlFor="agency_status" className="block text-sm font-semibold text-gray-700 mb-2">
                  Status <span className="text-red-500">*</span>
                </label>
                <select
                  {...agencyRegister('status')}
                  id="agency_status"
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                  <option value="pending">Pending</option>
                </select>
              </div>
            </div>

            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={onClose}
                className="px-6 py-2 text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isLoading}
                className="px-6 py-2 bg-brand text-white rounded-lg hover:bg-brand-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
              >
                {isLoading ? 'Adding...' : <><Plus className="w-4 h-4" />Add Client</>}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={careHandleSubmit(handleCareRecipientSubmit)} onChange={() => setDuplicateWarning(null)} noValidate className="p-6">
          {conversionLeadId && (
            <div className="mb-5 rounded-lg border border-blue-100 bg-blue-50 px-4 py-3 text-sm text-blue-800">
              This creates an <strong>In-Progress</strong> client, links the original lead and documents, and preserves the lead history.
            </div>
          )}
          {duplicateWarning && (
            <div role="alert" className="mb-5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              {duplicateWarning} Review the information, then select <strong>Convert Anyway</strong> to confirm this is a different person.
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* First Name */}
            <div>
              <label htmlFor="first_name" className="block text-sm font-semibold text-gray-700 mb-2">
                First Name <span className="text-red-500">*</span>
              </label>
              {careError('first_name')}
              <input
                type="text"
                id="first_name"
                {...careField('first_name')}
                placeholder="Jane"
                required
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            {/* Last Name */}
            <div>
              <label htmlFor="last_name" className="block text-sm font-semibold text-gray-700 mb-2">
                Last Name <span className="text-red-500">*</span>
              </label>
              {careError('last_name')}
              <input
                type="text"
                id="last_name"
                {...careField('last_name')}
                placeholder="Doe"
                required
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            {/* Date of Birth is collected during intake for converted leads. */}
            {!conversionLeadId && <div>
              <label htmlFor="date_of_birth" className="block text-sm font-semibold text-gray-700 mb-2">
                Date of Birth
              </label>
              {careError('date_of_birth')}
              <input
                type="date"
                id="date_of_birth"
                {...careField('date_of_birth')}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>}

            {/* Street Address */}
            <div>
              <label htmlFor="street_address" className="block text-sm font-semibold text-gray-700 mb-2">
                Street Address
              </label>
              {careError('street_address')}
              <input
                type="text"
                id="street_address"
                {...careField('street_address')}
                placeholder="123 Main Street"
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            {/* City */}
            <div>
              <label htmlFor="city" className="block text-sm font-semibold text-gray-700 mb-2">
                City
              </label>
              {careError('city')}
              <input
                type="text"
                id="city"
                {...careField('city')}
                placeholder="Austin"
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            {/* State */}
            <div>
              <label htmlFor="state" className="block text-sm font-semibold text-gray-700 mb-2">
                State
              </label>
              {careError('state')}
              <select
                id="state"
                {...careField('state')}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              >
                <option value="">Select state</option>
                {US_STATES.map(state => (
                  <option key={state} value={state}>{state}</option>
                ))}
              </select>
            </div>

            {/* ZIP Code */}
            <div>
              <label htmlFor="zip_code" className="block text-sm font-semibold text-gray-700 mb-2">
                ZIP Code
              </label>
              {careError('zip_code')}
              <input
                type="text"
                id="zip_code"
                {...careField('zip_code')}
                placeholder="78701"
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            {/* Phone Number */}
            <div>
              <label htmlFor="phone_number" className="block text-sm font-semibold text-gray-700 mb-2">
                Phone Number
              </label>
              {careError('phone_number')}
              <PhoneInput
                id="phone_number"
                {...careField('phone_number')}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            {/* Email Address */}
            <div>
              <label htmlFor="email_address" className="block text-sm font-semibold text-gray-700 mb-2">
                Email Address
              </label>
              {careError('email_address')}
              <EmailInput
                id="email_address"
                {...careField('email_address')}
                placeholder="client@email.com"
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            {!conversionLeadId && <>
            {/* Emergency Contact Name */}
            <div>
              <label htmlFor="emergency_contact_name" className="block text-sm font-semibold text-gray-700 mb-2">
                Emergency Contact Name
              </label>
              {careError('emergency_contact_name')}
              <input
                type="text"
                id="emergency_contact_name"
                {...careField('emergency_contact_name')}
                placeholder="Jane Doe (Daughter)"
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            {/* Emergency Phone */}
            <div>
              <label htmlFor="emergency_phone" className="block text-sm font-semibold text-gray-700 mb-2">
                Emergency Phone
              </label>
              {careError('emergency_phone')}
              <PhoneInput
                id="emergency_phone"
                {...careField('emergency_phone')}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            {/* Gender */}
            <div>
              <label htmlFor="gender" className="block text-sm font-semibold text-gray-700 mb-2">
                Gender
              </label>
              {careError('gender')}
              <select
                id="gender"
                {...careField('gender')}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              >
                <option value="">Select gender</option>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                <option value="Other">Other</option>
                <option value="Prefer not to say">Prefer not to say</option>
              </select>
            </div>

            {/* Class */}
            <div>
              <label htmlFor="class" className="block text-sm font-semibold text-gray-700 mb-2">
                Class
              </label>
              {careError('class')}
              <select
                id="class"
                {...careField('class')}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              >
                <option value="">Select class</option>
                <option value="Private Pay">Private Pay</option>
                <option value="Medicare">Medicare</option>
                <option value="Medicaid">Medicaid</option>
                <option value="Other">Other</option>
              </select>
            </div>

            {/* Primary Diagnosis */}
            <div className="md:col-span-2">
              <label htmlFor="primary_diagnosis" className="block text-sm font-semibold text-gray-700 mb-2">
                Primary Diagnosis
              </label>
              {careError('primary_diagnosis')}
              <textarea
                id="primary_diagnosis"
                {...careField('primary_diagnosis')}
                placeholder="e.g., Alzheimer's Disease"
                rows={2}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            {/* Current Medications */}
            <div className="md:col-span-2">
              <label htmlFor="current_medications" className="block text-sm font-semibold text-gray-700 mb-2">
                Current Medications
              </label>
              {careError('current_medications')}
              <textarea
                id="current_medications"
                {...careField('current_medications')}
                placeholder="List medications with dosages"
                rows={2}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            {/* Allergies */}
            <div className="md:col-span-2">
              <label htmlFor="allergies" className="block text-sm font-semibold text-gray-700 mb-2">
                Allergies
              </label>
              {careError('allergies')}
              <textarea
                id="allergies"
                {...careField('allergies')}
                placeholder="e.g., Penicillin, Peanuts"
                rows={2}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>
            </>}
          </div>

          {/* Action Buttons */}
          <div className="mt-6 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-6 py-2 text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isLoading}
              className="px-6 py-2 bg-brand text-white rounded-lg hover:bg-brand-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
            >
              {isLoading ? (
                'Adding...'
              ) : (
                <>
                  <Plus className="w-4 h-4" />
                  {conversionLeadId ? (duplicateWarning ? 'Convert Anyway' : 'Convert to In-Progress') : 'Add Client'}
                </>
              )}
            </button>
          </div>
          </form>
        )}
      </div>
    </div>
  )
}
