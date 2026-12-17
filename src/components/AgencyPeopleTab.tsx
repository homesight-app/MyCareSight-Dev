'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import {
  UserPlus, Loader2, KeyRound,
} from 'lucide-react'
import Modal from './Modal'
import { useTableState } from '@/hooks/useTableState'
import {
  updateAgencyAdminStatus,
  updateCareCoordinatorStatus,
  createAndLinkAgencyAdmin,
  addCareCoordinatorForAgency,
  promoteKeyStaffToUser,
} from '@/app/actions/agency-users'
import { addKeyStaffWithRoles } from '@/app/actions/agency-onboarding'
import {getAgencyPeopleDirectory} from '@/app/actions/agency-people'
import type {AgencyPersonRow as PersonRow} from '@/lib/schemas/agency-people-directory'
import DataTable,{type DataTableColumn} from '@/components/ui/DataTable'
import PhoneInput from '@/components/ui/PhoneInput'
import EmailInput from '@/components/ui/EmailInput'
import { isValidUSPhone, isValidEmail, PHONE_ERROR, EMAIL_ERROR } from '@/lib/validation'
import AgencyPersonEditor from '@/components/AgencyPersonEditor'
import {OFFICER_ROLES} from '@/lib/constants/agency-people'

// ——— Constants ————————————————————————————————————————————

type OfficerRoleKey = typeof OFFICER_ROLES[number]['key']

const OFFICER_ROLE_LABEL: Record<string, string> = Object.fromEntries(
  OFFICER_ROLES.map(r => [r.key, r.label])
)

const CREDENTIAL_LABEL: Record<string, string> = {
  company_owner:    'Agency Admin',
  care_coordinator: 'Care Coordinator',
}

// ——— Give Access modal (reused) ————————————————————————————

interface GiveAccessModalProps {
  isOpen: boolean
  onClose: () => void
  agencyId: string
  person: PersonRow
  onSuccess: () => void
}

function GiveAccessModal({ isOpen, onClose, agencyId, person, onSuccess }: GiveAccessModalProps) {
  const [firstName, setFirstName] = useState(person.firstName)
  const [lastName, setLastName]   = useState(person.lastName)
  const [email, setEmail]         = useState(person.email ?? '')
  const [role, setRole]           = useState<'company_owner' | 'care_coordinator'>('company_owner')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [emailError, setEmailError] = useState<string | null>(null)

  useEffect(() => {
    if (isOpen) {
      setFirstName(person.firstName)
      setLastName(person.lastName)
      setEmail(person.email ?? '')
      setRole('company_owner')
      setError(null)
      setEmailError(null)
    }
  }, [isOpen, person])

  const handleSubmit = async () => {
    if (!firstName.trim() || !email.trim()) {
      setError('First name and email are required.')
      return
    }
    if (!isValidEmail(email)) {
      setEmailError(EMAIL_ERROR)
      return
    }
    setSubmitting(true)
    setError(null)
    const result = await promoteKeyStaffToUser(person.keyStaffId!, agencyId, role, {
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      email: email.trim(),
    })
    setSubmitting(false)
    if (result.error) { setError(result.error); return }
    onSuccess()
    onClose()
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Give System Access" size="md">
      <div className="space-y-4">
        <p className="text-sm text-gray-600">
          Create a login account for this person. We will email them a secure, one-time link to set their password.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <FieldInput label="First Name" value={firstName} onChange={setFirstName} required />
          <FieldInput label="Last Name" value={lastName} onChange={setLastName} />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">
            Email<span className="text-red-500 ml-0.5">*</span>
          </label>
          <EmailInput
            value={email}
            onChange={e => { setEmail(e.target.value); if (emailError) setEmailError(null) }}
            error={emailError ?? undefined}
            className="w-full px-3 py-1.5 text-sm border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">
            System Role<span className="text-red-500 ml-0.5">*</span>
          </label>
          <div className="grid grid-cols-2 gap-2">
            {([
              { value: 'company_owner',    label: 'Agency Admin',     desc: 'Full agency access' },
              { value: 'care_coordinator', label: 'Care Coordinator', desc: 'Scheduling & coordination' },
            ] as const).map(opt => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setRole(opt.value)}
                className={`text-left px-3 py-2.5 rounded-lg border-2 transition-colors ${role === opt.value ? 'border-blue-500 bg-blue-50' : 'border-gray-200 hover:border-gray-300'}`}
              >
                <p className="text-sm font-medium text-gray-900">{opt.label}</p>
                <p className="text-xs text-gray-500 mt-0.5">{opt.desc}</p>
              </button>
            ))}
          </div>
        </div>
        <div>
          <p className="text-xs text-gray-500">A secure account setup link will be sent to this email address.</p>
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={handleSubmit}
            disabled={submitting}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-brand text-white text-sm font-semibold rounded-lg hover:bg-brand-hover transition-colors disabled:opacity-50"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
            {submitting ? 'Creating…' : 'Create Login'}
          </button>
          <button type="button" onClick={onClose} className="px-4 py-2 text-sm text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors">
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  )
}

// ——— Add Person modal ——————————————————————————————————————

interface AddPersonModalProps {
  isOpen: boolean
  onClose: () => void
  agencyId: string
  onSuccess: () => void
}

function AddPersonModal({ isOpen, onClose, agencyId, onSuccess }: AddPersonModalProps) {
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName]   = useState('')
  const [officerRoles, setOfficerRoles] = useState<OfficerRoleKey[]>([])
  const [ownershipPct, setOwnershipPct] = useState('')
  const [phone, setPhone]         = useState('')
  const [email, setEmail]         = useState('')
  const [createLogin, setCreateLogin] = useState(false)
  const [credential, setCredential]   = useState<'company_owner' | 'care_coordinator'>('company_owner')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [phoneError, setPhoneError] = useState<string | null>(null)
  const [emailError, setEmailError] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen) return
    setFirstName(''); setLastName(''); setOfficerRoles([]); setOwnershipPct('')
    setPhone(''); setEmail(''); setCreateLogin(false)
    setCredential('company_owner'); setError(null)
    setPhoneError(null); setEmailError(null)
  }, [isOpen])

  const toggleRole = (key: OfficerRoleKey) => {
    setOfficerRoles(prev =>
      prev.includes(key) ? prev.filter(r => r !== key) : [...prev, key]
    )
  }

  const handleSubmit = async () => {
    if (!firstName.trim() || !lastName.trim()) { setError('First and last name are required.'); return }
    if (createLogin && !email.trim()) { setError('Email is required when creating a login.'); return }
    const newPhoneError = phone.trim() && !isValidUSPhone(phone) ? PHONE_ERROR : null
    const newEmailError = email.trim() && !isValidEmail(email) ? EMAIL_ERROR : null
    if (newPhoneError || newEmailError) {
      setPhoneError(newPhoneError)
      setEmailError(newEmailError)
      return
    }
    setSubmitting(true)
    setError(null)

    const fullName = `${firstName.trim()} ${lastName.trim()}`
    let staffId: string | null = null

    if (officerRoles.length > 0) {
      const res = await addKeyStaffWithRoles(agencyId, {
        officer_roles: officerRoles,
        full_legal_name: fullName,
        telephone: phone.trim() || undefined,
        email: email.trim() || undefined,
        ownership_percentage: officerRoles.includes('member_owner') ? (ownershipPct.trim() || undefined) : undefined,
      })
      if (res.error) { setError(res.error); setSubmitting(false); return }
      staffId = res.data?.id ?? null
    }

    if (createLogin) {
      if (staffId) {
        const res = await promoteKeyStaffToUser(staffId, agencyId, credential, {
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          email: email.trim(),
        })
        if (res.error) { setError(res.error); setSubmitting(false); return }
      } else {
        const res = credential === 'company_owner'
          ? await createAndLinkAgencyAdmin(agencyId, { firstName: firstName.trim(), lastName: lastName.trim(), email: email.trim(), phone: phone.trim() || undefined })
          : await addCareCoordinatorForAgency(agencyId, { firstName: firstName.trim(), lastName: lastName.trim(), email: email.trim() })
        if (res.error) { setError(res.error); setSubmitting(false); return }
      }
    }

    setSubmitting(false)
    onSuccess()
    onClose()
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Add Person" size="md">
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <FieldInput label="First Name" value={firstName} onChange={setFirstName} required />
          <FieldInput label="Last Name" value={lastName} onChange={setLastName} required />
        </div>

        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">Officer Role(s)</label>
          <div className="grid grid-cols-2 gap-1.5">
            {OFFICER_ROLES.map(r => (
              <label key={r.key} className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-gray-200 cursor-pointer hover:bg-gray-50 transition-colors select-none">
                <input
                  type="checkbox"
                  checked={officerRoles.includes(r.key)}
                  onChange={() => toggleRole(r.key)}
                  className="w-3.5 h-3.5 rounded border-gray-300 text-brand focus:ring-brand"
                />
                <span className="text-xs text-gray-700">{r.label}</span>
              </label>
            ))}
          </div>
          {officerRoles.length === 0 && (
            <p className="mt-1 text-xs text-gray-400">No role selected — person will be added as a contact only.</p>
          )}
        </div>

        {officerRoles.includes('member_owner') && (
          <FieldInput label="Ownership %" value={ownershipPct} onChange={setOwnershipPct} placeholder="e.g. 25" />
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">Phone</label>
            <PhoneInput
              value={phone}
              onChange={e => { setPhone(e.target.value); if (phoneError) setPhoneError(null) }}
              error={phoneError ?? undefined}
              className="w-full px-3 py-1.5 text-sm border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">
              Email{createLogin && <span className="text-red-500 ml-0.5">*</span>}
            </label>
            <EmailInput
              value={email}
              onChange={e => { setEmail(e.target.value); if (emailError) setEmailError(null) }}
              error={emailError ?? undefined}
              className="w-full px-3 py-1.5 text-sm border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none"
            />
          </div>
        </div>

        <div className="border-t border-gray-100 pt-3">
          <label className="flex items-center gap-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={createLogin}
              onChange={e => setCreateLogin(e.target.checked)}
              className="w-4 h-4 rounded border-gray-300 text-brand focus:ring-brand"
            />
            <span className="text-sm font-medium text-gray-700">Create system login for this person</span>
          </label>
        </div>

        {createLogin && (
          <div className="space-y-3 bg-blue-50/50 rounded-lg p-3 border border-blue-100">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">System Role<span className="text-red-500 ml-0.5">*</span></label>
              <div className="grid grid-cols-2 gap-2">
                {([
                  { value: 'company_owner',    label: 'Agency Admin',     desc: 'Full agency access' },
                  { value: 'care_coordinator', label: 'Care Coordinator', desc: 'Scheduling & coordination' },
                ] as const).map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setCredential(opt.value)}
                    className={`text-left px-3 py-2 rounded-lg border-2 transition-colors ${credential === opt.value ? 'border-blue-500 bg-white' : 'border-gray-200 hover:border-gray-300 bg-white'}`}
                  >
                    <p className="text-xs font-semibold text-gray-900">{opt.label}</p>
                    <p className="text-xs text-gray-500 mt-0.5">{opt.desc}</p>
                  </button>
                ))}
              </div>
            </div>
            <p className="text-xs text-gray-500">A secure, one-time account setup link will be emailed to this person.</p>
          </div>
        )}

        {error && <p className="text-xs text-red-600">{error}</p>}

        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={handleSubmit}
            disabled={submitting}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-brand text-white text-sm font-semibold rounded-lg hover:bg-brand-hover transition-colors disabled:opacity-50"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
            {submitting ? 'Adding…' : 'Add Person'}
          </button>
          <button type="button" onClick={onClose} className="px-4 py-2 text-sm text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors">
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  )
}

// ——— Edit Person modal ———————————————————————————————————

function FieldInput({ label, value, onChange, placeholder, required, type = 'text' }: {
  label: string; value: string; onChange: (v: string) => void
  placeholder?: string; required?: boolean; type?: string
}) {
  return (
    <div>
      <label className="block text-xs font-medium text-gray-600 mb-1">
        {label}{required && <span className="text-red-500 ml-0.5">*</span>}
      </label>
      <input
        type={type}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        required={required}
        className="w-full px-3 py-1.5 text-sm border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none"
      />
    </div>
  )
}

function CredentialBadge({ credential }: { credential: string | null }) {
  if (!credential) return <span className="text-gray-400 text-sm">—</span>
  const styles: Record<string, string> = {
    company_owner:    'bg-purple-100 text-purple-700',
    care_coordinator: 'bg-teal-100 text-teal-700',
  }
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${styles[credential] ?? 'bg-gray-100 text-gray-600'}`}>
      {CREDENTIAL_LABEL[credential] ?? credential}
    </span>
  )
}

function StatusBadge({ row }: { row: PersonRow }) {
  if (!row.credential && row.status === 'active') {
    return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-500">Contact</span>
  }
  const isActive = row.status === 'active'
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
      isActive ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'
    }`}>
      {isActive ? 'Active' : 'Inactive'}
    </span>
  )
}

// ——— Main component ——————————————————————————————————————

export default function AgencyPeopleTab({ agencyId }: { agencyId: string }) {
  const [rows, setRows] = useState<PersonRow[]>([])
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [mutationError, setMutationError] = useState<string | null>(null)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [roleFilter, setRoleFilter] = useState('')
  const [credentialFilter, setCredentialFilter] = useState('')
  const [statusTab, setStatusTab] = useState<'active' | 'inactive'>('active')
  const [totalCount, setTotalCount] = useState(0)
  const [inactiveCount, setInactiveCount] = useState(0)
  const {
    search,
    setSearch,
    sort,
    setSort,
    page,
    setPage,
    pageSize,
    resetPage,
  } = useTableState({ defaultSort: { key: 'name', dir: 'asc' } })
  const [debouncedSearch, setDebouncedSearch] = useState(search)
  const [addOpen, setAddOpen] = useState(false)
  const [editPerson, setEditPerson] = useState<PersonRow | null>(null)
  const [accessPerson, setAccessPerson] = useState<PersonRow | null>(null)
  const [viewer, setViewer] = useState<{
    id: string
    role: string
    canReadPersonnel: boolean
    canManageAccess: boolean
  }>()
  useEffect(() => {
    setEditPerson(null)
    setAccessPerson(null)
    setAddOpen(false)
    setViewer(undefined)
    setMutationError(null)
  }, [agencyId])
  const query = {
    page,
    search: debouncedSearch,
    status: statusTab,
    role: roleFilter,
    credential: credentialFilter,
    sortKey: sort?.key ?? 'name',
    sortDir: sort?.dir ?? 'asc',
  }
  const requestKey = JSON.stringify([agencyId, query])
  const current = useRef({ agencyId, query, key: requestKey, waiting: false })
  current.current = {
    agencyId,
    query,
    key: requestKey,
    waiting: search !== debouncedSearch,
  }
  const [loadedKey, setLoadedKey] = useState('')
  const generation = useRef(0)
  const pending = useRef(
    new Map<string, ReturnType<typeof getAgencyPeopleDirectory>>()
  )
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 400)
    return () => clearTimeout(timer)
  }, [search])
  const fetchData = useCallback(async () => {
    const target = current.current
    if (target.waiting) return
    const request = ++generation.current
    setLoading(true)
    setFetchError(null)
    let work = pending.current.get(target.key)
    if (!work) {
      work = getAgencyPeopleDirectory(target.agencyId, target.query)
      pending.current.set(target.key, work)
    }
    try {
      const result = await work
      if (request !== generation.current || target.key !== current.current.key)
        return
      setLoadedKey(target.key)
      if (result.error || !result.data) {
        setRows([])
        setFetchError(result.error ?? 'Unable to load agency people.')
        return
      }
      setRows(result.data.rows)
      setTotalCount(result.data.totalCount)
      setInactiveCount(result.data.inactiveCount)
      setViewer(result.data.viewer)
      if (result.data.page !== target.query.page) setPage(result.data.page)
    } catch {
      if (
        request === generation.current &&
        target.key === current.current.key
      ) {
        setRows([])
        setLoadedKey(target.key)
        setFetchError('Unable to load agency people. Try again.')
      }
    } finally {
      if (pending.current.get(target.key) === work)
        pending.current.delete(target.key)
      if (request === generation.current) setLoading(false)
    }
  }, [setPage])
  useEffect(() => {
    const requests = generation
    void fetchData()
    return () => {
      requests.current++
    }
  }, [fetchData, requestKey])
  const handleToggle = async (row: PersonRow) => {
    if (!row.credential) return
    setMutationError(null)
    setTogglingId(row.rowKey)
    try {
      const next = row.status === 'active' ? 'inactive' : 'active'
      const result = row.adminRecordId
        ? await updateAgencyAdminStatus(agencyId, row.adminRecordId, next)
        : row.coordinatorRecordId
          ? await updateCareCoordinatorStatus(
              agencyId,
              row.coordinatorRecordId,
              next
            )
          : { error: 'Account record not found.' }
      if (result.error) setMutationError(result.error)
      else await fetchData()
    } catch {
      setMutationError('Unable to update account status.')
    } finally {
      setTogglingId(null)
    }
  }
  const columns: DataTableColumn<PersonRow>[] = [
    {
      key: 'name',
      label: 'Name',
      sortable: true,
      render: (row) => (
        <span className="font-medium text-gray-900">{row.fullName || '—'}</span>
      ),
    },
    {
      key: 'role',
      label: 'Role',
      sortable: true,
      render: (row) =>
        row.officerRoles.length ? (
          <div className="flex flex-wrap gap-1">
            {row.officerRoles.map((role) => (
              <span
                key={role}
                className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-700"
              >
                {OFFICER_ROLE_LABEL[role] ?? role}
              </span>
            ))}
          </div>
        ) : (
          <span className="text-gray-400">—</span>
        ),
    },
    {
      key: 'phone',
      label: 'Phone',
      sortable: true,
      className: 'hidden sm:table-cell',
      render: (row) => row.phone || '—',
    },
    {
      key: 'email',
      label: 'Email',
      sortable: true,
      className: 'hidden md:table-cell',
      render: (row) => row.email || '—',
    },
    {
      key: 'credential',
      label: 'Credential',
      sortable: true,
      render: (row) => <CredentialBadge credential={row.credential} />,
    },
    {
      key: 'status',
      label: 'Status',
      sortable: true,
      retainEmphasis: true,
      render: (row) => <StatusBadge row={row} />,
    },
  ]
  return (
    <div className="space-y-4">
      {mutationError && (
        <div
          role="alert"
          className="bg-red-50 border border-red-200 text-red-700 rounded-lg px-4 py-3 text-sm"
        >
          {mutationError}
        </div>
      )}
      <div className="flex gap-1 bg-gray-100 p-1 rounded-lg w-fit">
        {(['active', 'inactive'] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={statusTab === value}
            disabled={!!togglingId}
            onClick={() => {
              setStatusTab(value)
              resetPage()
            }}
            className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${statusTab === value ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
          >
            {value === 'active'
              ? 'Active'
              : `Inactive${inactiveCount > 0 ? ` (${inactiveCount})` : ''}`}
          </button>
        ))}
      </div>
      <DataTable
        label="Agency people"
        entityLabel="people"
        rows={rows}
        columns={columns}
        getRowKey={(row) => row.rowKey}
        getRowLabel={(row) => row.fullName || 'person'}
        pagination={{ page, pageSize, totalCount, onPageChange: setPage }}
        search={{
          value: search,
          onChange: setSearch,
          placeholder: 'Search by name or email…',
        }}
        filters={[
          {
            key: 'role',
            label: 'Filter people by officer role',
            value: roleFilter,
            onChange: setRoleFilter,
            options: [
              { value: '', label: 'All Roles' },
              ...OFFICER_ROLES.map((role) => ({
                value: role.key,
                label: role.label,
              })),
              { value: '__none__', label: 'No Role' },
            ],
          },
          {
            key: 'credential',
            label: 'Filter people by credential',
            value: credentialFilter,
            onChange: setCredentialFilter,
            options: [
              { value: '', label: 'All Credentials' },
              { value: 'company_owner', label: 'Agency Admin' },
              { value: 'care_coordinator', label: 'Care Coordinator' },
              { value: '__none__', label: 'No Credential' },
            ],
          },
        ]}
        sort={{ value: sort, onChange: setSort }}
        addAction={{ label: 'Add Person', onClick: () => setAddOpen(true) }}
        onRefresh={fetchData}
        loading={
          loading || search !== debouncedSearch || loadedKey !== requestKey
        }
        error={fetchError}
        disabled={!!togglingId}
        rowNavigation={{
          columnKey: 'name',
          onOpen: setEditPerson,
          getLabel: (row) => `Edit ${row.fullName || 'person'}`,
        }}
        rowActions={(row) => [
          { label: 'Edit Person', onClick: () => setEditPerson(row) },
          {
            label: 'Give System Access',
            icon: KeyRound,
            onClick: () => setAccessPerson(row),
            hidden: !row.keyStaffId || !!row.credential || row.status !== 'active',
          },
          {
            label: row.status === 'active' ? 'Deactivate' : 'Activate',
            onClick: () => handleToggle(row),
            destructive: row.status === 'active',
            positive: row.status !== 'active',
            hidden: !row.credential,
          },
        ]}
        isRowInactive={(row) => row.status !== 'active'}
        emptyMessage="No people match the current filters."
      />
      <AddPersonModal
        isOpen={addOpen}
        onClose={() => setAddOpen(false)}
        agencyId={agencyId}
        onSuccess={fetchData}
      />
      {editPerson && (
        <AgencyPersonEditor
          isOpen
          onClose={() => setEditPerson(null)}
          agencyId={agencyId}
          person={editPerson}
          viewer={viewer}
          onSuccess={() => {
            setEditPerson(null)
            void fetchData()
          }}
        />
      )}
      {accessPerson && (
        <GiveAccessModal
          isOpen
          onClose={() => setAccessPerson(null)}
          agencyId={agencyId}
          person={accessPerson}
          onSuccess={() => {
            setAccessPerson(null)
            void fetchData()
          }}
        />
      )}
    </div>
  )
}
