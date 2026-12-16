'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import DataTable from '@/components/ui/DataTable'
import Modal from './Modal'
import ResetPasswordModal from './ResetPasswordModal'
import { useTableState } from '@/hooks/useTableState'
import {caregiverDirectorySchema} from '@/lib/schemas/caregiver-directory'
import Button from '@/components/ui/PrimaryButton'
import StatusBadge from '@/components/ui/StatusBadge'
import PersonnelDetailsModal from './PersonnelDetailsModal'
import {
  updateCaregiverStatus,
  addCaregiverForAgency,
  updateCaregiverProfile,
  getAgencyCaregiverDirectory,
} from '@/app/actions/agency-users'

interface CaregiverRecord {
  id: string
  user_id: string | null
  first_name: string
  last_name: string
  email: string
  phone: string | null
  role: string
  job_title: string | null
  status: string
}

function Avatar({ name, email }: { name?: string | null; email?: string }) {
  const initial = (name || email || '?')[0].toUpperCase()
  return (
    <div className="w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 font-semibold text-sm bg-teal-100 text-teal-700">
      {initial}
    </div>
  )
}

function FieldInput({ label, value, onChange, placeholder, required, type = 'text' }: {
  label: string; value: string; onChange: (v: string) => void
  placeholder?: string; required?: boolean; type?: string
}) {
  return (
    <div>
      <label className="block text-xs font-medium text-gray-600 mb-1">
        {label}
        {required && <span className="text-red-500 ml-0.5">*</span>}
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

function AddPanel({ children, onSave, onCancel, submitting, error }: {
  children: React.ReactNode
  onSave: () => void
  onCancel: () => void
  submitting: boolean
  error: string | null
}) {
  return (
    <div className="mb-4 p-4 border border-dashed border-blue-200 rounded-lg bg-blue-50/40">
      <h4 className="text-xs font-semibold text-gray-700 mb-3 uppercase tracking-wide">
        Add New Caregiver
      </h4>
      <div className="space-y-3">{children}</div>
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
      <div className="flex gap-2 mt-3">
        <Button
          variant="primary"
          type="button"
          size="sm"
          onClick={onSave}
          loading={submitting}
        >
          {submitting ? 'Creating…' : 'Create Account'}
        </Button>
        <Button
          variant="secondary"
          type="button"
          size="sm"
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </div>
  )
}

function UserSettingsModal({
  isOpen, onClose, userId, name, email, agencyId, children, onSave, saving, saveError,
}: {
  isOpen: boolean
  onClose: () => void
  userId: string | null
  name: string
  email: string
  agencyId: string
  children: React.ReactNode
  onSave: () => void
  saving: boolean
  saveError: string | null
}) {
  const [passwordOpen, setPasswordOpen] = useState(false)
  const handleClose = () => { setPasswordOpen(false); onClose() }
  return (
    <>
      <Modal isOpen={isOpen} onClose={handleClose} title="Caregiver Settings" size="md">
        <div className="space-y-5">
          <div>
            <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3">
              Edit Profile
            </h3>
            <div className="space-y-3">{children}</div>
            {saveError && (
              <p className="mt-2 text-xs text-red-600">{saveError}</p>
            )}
            <div className="flex gap-2 mt-3">
              <Button
                variant="primary"
                type="button"
                size="sm"
                onClick={onSave}
                loading={saving}
              >
                {saving ? 'Saving…' : 'Save Changes'}
              </Button>
            </div>
          </div>
          <div className="border-t border-gray-200" />
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-gray-900">Password</p>
              <p className="text-xs text-gray-500 mt-0.5">
                {userId ? 'Set a new password for this user.' : 'No system account linked.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => userId && setPasswordOpen(true)}
              disabled={!userId}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-gray-700 border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Change Password
            </button>
          </div>
        </div>
      </Modal>
      {userId && (
        <ResetPasswordModal
          isOpen={passwordOpen}
          onClose={() => setPasswordOpen(false)}
          userName={name}
          userEmail={email}
          userId={userId}
          agencyId={agencyId}
        />
      )}
    </>
  )
}

type TabKey = 'active' | 'inactive'

export default function AgencyCaregiversTab({
  agencyId,
}: {
  agencyId: string
}) {
  const [tab, setTab] = useState<TabKey>('active')
  const [rows, setRows] = useState<CaregiverRecord[]>([])
  const [totalCount, setTotalCount] = useState(0)
  const [inactiveCount, setInactiveCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [togglingId, setTogglingId] = useState<string | null>(null)

  const [showAdd, setShowAdd] = useState(false)
  const [addForm, setAddForm] = useState({
    firstName: '',
    lastName: '',
    email: '',
  })
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)

  const [settingsCg, setSettingsCg] = useState<CaregiverRecord | null>(null)
  const [personnelCg, setPersonnelCg] = useState<CaregiverRecord | null>(null)
  const [editFirst, setEditFirst] = useState('')
  const [editLast, setEditLast] = useState('')
  const [editPhone, setEditPhone] = useState('')
  const [editJobTitle, setEditJobTitle] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  useEffect(() => {
    setSettingsCg(null)
    setPersonnelCg(null)
    setShowAdd(false)
    setEditError(null)
    setAddError(null)
  }, [agencyId])

  const {
    search,
    setSearch,
    sort,
    setSort,
    page,
    setPage,
    pageSize,
    resetPage,
  } = useTableState({
    defaultSort: { key: 'name', dir: 'asc' },
  })

  const [debouncedSearch, setDebouncedSearch] = useState(search)
  const requestKey = JSON.stringify([
    agencyId,
    tab,
    page,
    debouncedSearch,
    sort,
  ])
  const [loadedKey, setLoadedKey] = useState('')
  const pending = useRef(
    new Map<string, ReturnType<typeof getAgencyCaregiverDirectory>>()
  )
  const generation = useRef(0)
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 400)
    return () => clearTimeout(timer)
  }, [search])
  const fetchActive = useCallback(async () => {
    if (search !== debouncedSearch) return
    const request = ++generation.current
    setLoading(true)
    setFetchError(null)
    try {
      let work = pending.current.get(requestKey)
      if (!work) {
        work = getAgencyCaregiverDirectory(agencyId, {
          status: tab,
          page,
          search: debouncedSearch,
          sortKey: caregiverDirectorySchema.shape.sortKey.parse(sort?.key),
          sortDir: sort?.dir ?? 'asc',
        })
        pending.current.set(requestKey, work)
      }
      const result = await work
      if (request !== generation.current) return
      setLoadedKey(requestKey)
      if (result.error || !result.data) {
        setRows([])
        setLoadedKey(requestKey)
        setFetchError(result.error ?? 'Unable to load caregivers.')
        return
      }
      setRows(result.data.rows)
      setTotalCount(result.data.totalCount)
      setInactiveCount(result.data.inactiveCount)
      if (result.data.page !== page) setPage(result.data.page)
    } catch {
      if (request === generation.current) {
        setRows([])
        setLoadedKey(requestKey)
        setFetchError('Unable to load caregivers.')
      }
    } finally {
      pending.current.delete(requestKey)
      if (request === generation.current) setLoading(false)
    }
  }, [
    agencyId,
    tab,
    page,
    debouncedSearch,
    search,
    sort?.key,
    sort?.dir,
    setPage,
    requestKey,
  ])
  useEffect(() => {
    const requests = generation
    void fetchActive()
    return () => {
      requests.current++
    }
  }, [fetchActive])
  const handleTabChange = (newTab: TabKey) => {
    if (newTab !== tab) {
      setTab(newTab)
      setSearch('')
      resetPage()
    }
  }

  const handleToggle = async (cg: CaregiverRecord) => {
    setTogglingId(cg.id)
    try {
      const result = await updateCaregiverStatus(
        agencyId,
        cg.id,
        cg.status === 'active' ? 'inactive' : 'active'
      )
      if (result.error) setFetchError(result.error)
      else await fetchActive()
    } finally {
      setTogglingId(null)
    }
  }

  const handleAdd = async () => {
    if (
      !addForm.firstName.trim() ||
      !addForm.lastName.trim() ||
      !addForm.email.trim()
    ) {
      setAddError('All fields are required.')
      return
    }
    setAdding(true)
    setAddError(null)
    const result = await addCaregiverForAgency(agencyId, {
      firstName: addForm.firstName.trim(),
      lastName: addForm.lastName.trim(),
      email: addForm.email.trim(),
    })
    setAdding(false)
    if (result.error) {
      setAddError(result.error)
      return
    }
    setShowAdd(false)
    setAddForm({ firstName: '', lastName: '', email: '' })
    fetchActive()
  }

  const openSettings = (cg: CaregiverRecord) => {
    setSettingsCg(cg)
    setEditFirst(cg.first_name)
    setEditLast(cg.last_name)
    setEditPhone(cg.phone ?? '')
    setEditJobTitle(cg.job_title ?? '')
    setEditError(null)
  }

  const handleSaveEdit = async () => {
    if (!settingsCg) return
    if (!editFirst.trim() || !editLast.trim()) {
      setEditError('First and last name are required.')
      return
    }
    setSavingEdit(true)
    setEditError(null)
    const result = await updateCaregiverProfile(agencyId, settingsCg.id, {
      first_name: editFirst.trim(),
      last_name: editLast.trim(),
      phone: editPhone.trim() || undefined,
      job_title: editJobTitle.trim() || undefined,
    })
    setSavingEdit(false)
    if (result.error) {
      setEditError(result.error)
      return
    }
    setSettingsCg(null)
    fetchActive()
  }

  return (
    <>
      <div className="flex gap-1 bg-gray-100 p-1 rounded-lg w-fit mb-4">
        {(['active', 'inactive'] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={tab === value}
            onClick={() => handleTabChange(value)}
            disabled={!!togglingId}
            className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${tab === value ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
          >
            {value === 'active'
              ? 'Active'
              : `Inactive${inactiveCount > 0 ? ` (${inactiveCount})` : ''}`}
          </button>
        ))}
      </div>

      {showAdd && (
        <AddPanel
          onSave={handleAdd}
          onCancel={() => {
            setShowAdd(false)
            setAddError(null)
          }}
          submitting={adding}
          error={addError}
        >
          <div className="grid grid-cols-2 gap-3">
            <FieldInput
              label="First Name"
              value={addForm.firstName}
              onChange={(v) => setAddForm((p) => ({ ...p, firstName: v }))}
              required
            />
            <FieldInput
              label="Last Name"
              value={addForm.lastName}
              onChange={(v) => setAddForm((p) => ({ ...p, lastName: v }))}
              required
            />
          </div>
          <FieldInput
            label="Email"
            type="email"
            value={addForm.email}
            onChange={(v) => setAddForm((p) => ({ ...p, email: v }))}
            required
          />
        </AddPanel>
      )}

      <DataTable<CaregiverRecord>
        label="Agency caregivers"
        entityLabel="caregivers"
        rows={rows}
        columns={[
          {
            key: 'name',
            label: 'Name',
            sortable: true,
            render: (cg) => (
              <span className="flex items-center gap-2.5">
                <Avatar
                  name={`${cg.first_name} ${cg.last_name}`}
                  email={cg.email}
                />
                <span className="text-sm font-medium text-gray-900">
                  {cg.first_name} {cg.last_name}
                </span>
              </span>
            ),
          },
          {
            key: 'role',
            label: 'Role',
            sortable: true,
            render: (cg) => cg.job_title || cg.role,
          },
          {
            key: 'phone',
            label: 'Phone',
            sortable: true,
            render: (cg) => cg.phone || '—',
          },
          {
            key: 'email',
            label: 'Email',
            sortable: true,
            render: (cg) => cg.email,
          },
          {
            key: 'status',
            label: 'Status',
            sortable: true,
            retainEmphasis: true,
            render: (cg) => (
              <StatusBadge
                status={cg.status === 'active' ? 'active' : 'inactive'}
              />
            ),
          },
        ]}
        getRowKey={(cg) => cg.id}
        getRowLabel={(cg) => `${cg.first_name} ${cg.last_name}`}
        pagination={{ page, pageSize, totalCount, onPageChange: setPage }}
        search={{
          value: search,
          onChange: setSearch,
          placeholder: 'Search caregivers…',
        }}
        sort={{ value: sort, onChange: setSort }}
        onRefresh={fetchActive}
        addAction={{
          label: 'Add Caregiver',
          onClick: () => {
            setShowAdd((p) => !p)
            setAddError(null)
          },
        }}
        loading={
          loading || search !== debouncedSearch || loadedKey !== requestKey
        }
        error={fetchError}
        disabled={!!togglingId}
        rowNavigation={{
          columnKey: 'name',
          onOpen: openSettings,
          getLabel: (cg) => `Edit ${cg.first_name} ${cg.last_name}`,
        }}
        rowActions={(cg) => [
          { label: 'Edit Caregiver', onClick: () => openSettings(cg) },
          {
            label: 'Personal & Employment Details',
            onClick: () => setPersonnelCg(cg),
            hidden: !cg.user_id,
          },
          {
            label: cg.status === 'active' ? 'Deactivate' : 'Activate',
            onClick: () => handleToggle(cg),
            destructive: cg.status === 'active',
            positive: cg.status !== 'active',
          },
        ]}
        isRowInactive={(cg) => cg.status !== 'active'}
        emptyMessage={
          search
            ? 'No caregivers match your search.'
            : `No ${tab} caregivers found.`
        }
      />

      <UserSettingsModal
        isOpen={!!settingsCg}
        onClose={() => {
          setSettingsCg(null)
          setEditError(null)
        }}
        userId={settingsCg?.user_id ?? null}
        name={
          settingsCg ? `${settingsCg.first_name} ${settingsCg.last_name}` : ''
        }
        email={settingsCg?.email ?? ''}
        agencyId={agencyId}
        onSave={handleSaveEdit}
        saving={savingEdit}
        saveError={editError}
      >
        <div className="grid grid-cols-2 gap-3">
          <FieldInput
            label="First Name"
            value={editFirst}
            onChange={setEditFirst}
            required
          />
          <FieldInput
            label="Last Name"
            value={editLast}
            onChange={setEditLast}
            required
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <FieldInput
            label="Phone (optional)"
            value={editPhone}
            onChange={setEditPhone}
            placeholder="e.g. 555-123-4567"
          />
          <FieldInput
            label="Job Title (optional)"
            value={editJobTitle}
            onChange={setEditJobTitle}
            placeholder="e.g. CNA"
          />
        </div>
      </UserSettingsModal>

      {personnelCg && (
        <PersonnelDetailsModal
          isOpen
          onClose={() => setPersonnelCg(null)}
          target={{ agencyId, caregiverMemberId: personnelCg.id }}
          personName={`${personnelCg.first_name} ${personnelCg.last_name}`}
          onSuccess={fetchActive}
        />
      )}
    </>
  )
}
