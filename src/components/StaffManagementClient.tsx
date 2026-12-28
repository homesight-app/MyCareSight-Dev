'use client'

import { useState, useEffect, useCallback, useRef, useTransition } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  Users,
  CheckCircle2,
  Clock,
  Mail,
  Phone,
  Medal,
} from 'lucide-react'
import { updateCaregiverStatus } from '@/app/actions/agency-users'
import AddStaffMemberModal from './AddStaffMemberModal'
import DataTable,{type DataTableColumn} from '@/components/ui/DataTable'
import Button from '@/components/ui/PrimaryButton'
import ViewStaffDetailsModal from './ViewStaffDetailsModal'
import EditCaregiverSkillsModal from './EditCaregiverSkillsModal'
import EditStaffModal from './EditStaffModal'
import ManageLicensesModal from './ManageLicensesModal'
import ManageCaregiverDocumentsModal from './ManageCaregiverDocumentsModal'
import PersonnelDetailsModal from './PersonnelDetailsModal'
import type { PatientDocument } from '@/lib/supabase/query/patients'
import type { CaregiverEditInput } from '@/lib/schemas/caregiver-edit'

interface StaffMember {
  id: string
  first_name: string
  last_name: string
  email: string
  phone?: string | null
  role: string
  job_title?: string | null
  status: string
  employee_id?: string | null
  start_date?: string | null
  agency_id?: string | null
  /** Current hourly pay from `caregiver_pay_rates` (open-ended row), when set. */
  currentPayRate?: number | null
  address?: string | null
  state?: string | null
  zip_code?: string | null
  skills?: string[] | null
  created_at?: string
  expiringLicensesCount?: number
  documents?: PatientDocument[] | null
  pay_rate?: string | number | null
}

interface StaffLicense {
  id: string
  caregiver_member_id: string
  license_type: string
  license_number: string
  state?: string | null
  issue_date?: string | null
  status: string
  expiry_date?: string | null
  issuing_authority?: string | null
  document_url?: string | null
  days_until_expiry?: number | null
}

interface StaffManagementClientProps {
  staffMembers: StaffMember[]
  licensesByStaff: Record<string, StaffLicense[]>
  totalStaff: number
  activeStaff: number
  expiringLicenses: number
  staffWithExpiringLicenses: (StaffMember & { expiringLicensesCount?: number })[]
  staffRoleNames: string[]
  canManageNotes?: boolean
  canEditInformation?: boolean
  agencyId?: string
  totalCount: number
  page: number
  pageSize: number
  initialSearch?: string
  initialRole?: string
  initialSortKey?: string
  initialSortDir?: 'asc'|'desc'
  loadError?: string|null
  initialStatus?: string
}

export default function StaffManagementClient({
  staffMembers,
  licensesByStaff,
  totalStaff,
  activeStaff,
  expiringLicenses,
  staffWithExpiringLicenses,
  staffRoleNames,
  canManageNotes,
  canEditInformation = false,
  agencyId,
  totalCount,
  page,
  pageSize,
  initialSearch = '',
  initialRole = 'all',
  initialStatus = 'all',
  initialSortKey = 'created_at',
  initialSortDir = 'desc',
  loadError = null,
}: StaffManagementClientProps) {
  const router = useRouter()
  const [isNavigating, startTransition] = useTransition()
  const skipTablePageReset = useRef(false)
  const currentSearchParams = useSearchParams()
  const [isAddModalOpen, setIsAddModalOpen] = useState(false)
  const [selectedStaff, setSelectedStaff] = useState<StaffMember | null>(null)
  const [isViewProfileOpen, setIsViewProfileOpen] = useState(false)
  const [isEditSkillsOpen, setIsEditSkillsOpen] = useState(false)
  const [isEditInformationOpen, setIsEditInformationOpen] = useState(false)
  const [isManageLicensesOpen, setIsManageLicensesOpen] = useState(false)
  const [isManageDocumentsOpen, setIsManageDocumentsOpen] = useState(false)
  const [isPersonnelDetailsOpen, setIsPersonnelDetailsOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState(initialSearch)
  const [selectedRole, setSelectedRole] = useState(initialRole)
  const [selectedStatus, setSelectedStatus] = useState(initialStatus)
  const [staffTab, setStaffTab] = useState<'active' | 'inactive'>(
    initialStatus === 'inactive' ? 'inactive' : 'active'
  )
  /** Local copy so status toggles update UI immediately; resets when server props change. */
  const [localStaffList, setLocalStaffList] = useState<
    (StaffMember & { expiringLicensesCount?: number })[]
  >(staffWithExpiringLicenses)
  const [statusUpdatingId, setStatusUpdatingId] = useState<string | null>(null)
  useEffect(() => {
    setSelectedStaff(null)
    setIsViewProfileOpen(false)
    setIsEditSkillsOpen(false)
    setIsEditInformationOpen(false)
    setIsManageLicensesOpen(false)
    setIsManageDocumentsOpen(false)
    setIsPersonnelDetailsOpen(false)
    setIsAddModalOpen(false)
  }, [agencyId])

  useEffect(() => {
    setLocalStaffList(staffWithExpiringLicenses)
  }, [staffWithExpiringLicenses])

  useEffect(() => {
    setSelectedRole(initialRole)
    setSelectedStatus(initialStatus)
    setStaffTab(initialStatus === 'inactive' ? 'inactive' : 'active')
  }, [initialRole, initialStatus])
  useEffect(() => setSearchQuery(initialSearch), [initialSearch])

  const pushParams = useCallback(
    (overrides: {
      page?: number
      q?: string
      role?: string
      status?: string
      sort?: string
      dir?: string
    }) => {
      const p = new URLSearchParams(currentSearchParams.toString())
      for (const key of ['page', 'q', 'role', 'status', 'sort', 'dir'])
        p.delete(key)
      const newPage = overrides.page ?? 0
      const newSearch = overrides.q !== undefined ? overrides.q : searchQuery
      const newRole =
        overrides.role !== undefined ? overrides.role : selectedRole
      const newStatus =
        overrides.status !== undefined ? overrides.status : selectedStatus
      if (newPage > 0) p.set('page', String(newPage))
      if (newSearch.trim()) p.set('q', newSearch.trim())
      if (newRole !== 'all') p.set('role', newRole)
      if (newStatus !== 'all') p.set('status', newStatus)
      const sortKey = overrides.sort ?? initialSortKey,
        sortDir = overrides.dir ?? initialSortDir
      if (sortKey !== 'created_at' || sortDir !== 'desc') {
        p.set('sort', sortKey)
        p.set('dir', sortDir)
      }
      startTransition(() => router.push(`?${p.toString()}`, { scroll: false }))
    },
    [
      router,
      currentSearchParams,
      searchQuery,
      selectedRole,
      selectedStatus,
      initialSortKey,
      initialSortDir,
    ]
  )

  const lastValidPage = Math.max(0, Math.ceil(totalCount / pageSize) - 1)
  useEffect(() => {
    if (page > lastValidPage && !loadError) pushParams({ page: lastValidPage })
  }, [page, lastValidPage, loadError, pushParams])

  // Debounced search
  useEffect(() => {
    const id = setTimeout(() => {
      if (searchQuery !== initialSearch) {
        pushParams({ q: searchQuery, page: 0 })
      }
    }, 400)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery])

  const getInitials = (firstName: string, lastName: string) => {
    return `${firstName[0]}${lastName[0]}`.toUpperCase()
  }

  /** Shown under caregiver name (mock: "ID: gsfda-453"). Prefer employee_id; else compact uuid. */
  const formatStaffDisplayId = (staff: StaffMember) => {
    const eid = staff.employee_id?.trim()
    if (eid) return eid
    const compact = staff.id.replace(/-/g, '')
    if (compact.length >= 8)
      return `${compact.slice(0, 5)}-${compact.slice(5, 8)}`
    return staff.id.slice(0, 8)
  }

  const handleStaffTabChange = (newTab: 'active' | 'inactive') => {
    if (newTab === staffTab) return
    setStaffTab(newTab)
    setSelectedStatus(newTab)
    pushParams({ status: newTab, page: 0 })
  }

  const inactiveCount = totalStaff - activeStaff

  const handleStatusToggle = async (
    staff: StaffMember,
    makeActive: boolean
  ) => {
    const nextStatus = makeActive ? 'active' : 'inactive'
    const current = staff.status.toLowerCase()
    if (current === nextStatus) return
    setStatusUpdatingId(staff.id)
    try {
      if (!agencyId) throw new Error('Agency scope is required')
      const { error } = await updateCaregiverStatus(
        agencyId,
        staff.id,
        nextStatus
      )
      if (error) {
        alert(`Could not update status: ${error}`)
        return
      }
      setLocalStaffList((prev) => prev.filter((s) => s.id !== staff.id))
      setSelectedStaff((cur) =>
        cur?.id === staff.id ? { ...cur, status: nextStatus } : cur
      )
      startTransition(() => router.refresh())
    } catch (e) {
      alert(
        `Could not update status: ${e instanceof Error ? e.message : 'Unknown error'}`
      )
    } finally {
      setStatusUpdatingId(null)
    }
  }

  // Filter staff members based on search query and filters
  // Server-side filtered; localStaffList is the current page from the server.
  const filteredStaffMembers = localStaffList

  const handleViewProfile = (staff: StaffMember) => {
    setSelectedStaff(staff)
    setIsViewProfileOpen(true)
  }

  const handleEditInformation = (staff: StaffMember) => {
    if (!canEditInformation) return
    setSelectedStaff(staff)
    setIsEditInformationOpen(true)
  }

  const profileStaff = selectedStaff && (localStaffList.find(staff => staff.id === selectedStaff.id) ?? selectedStaff)

  const handleInformationSaved = (saved: CaregiverEditInput) => {
    setIsEditInformationOpen(false)
    if (!selectedStaff || !isViewProfileOpen) {
      setSelectedStaff(null)
      return
    }
    const updated = {
      first_name: saved.first_name, last_name: saved.last_name, email: saved.email,
      phone: saved.phone || null, role: saved.role, job_title: saved.job_title || null,
      status: saved.status, employee_id: saved.employee_id || null, start_date: saved.start_date || null,
    }
    // Preserve the committed profile even when its name, role or status moves it
    // off the filtered directory page. The editor already refreshes the route.
    setSelectedStaff(previous => previous ? { ...previous, ...updated } : previous)
    setLocalStaffList(previous => previous.map(staff => staff.id === selectedStaff.id ? { ...staff, ...updated } : staff))
  }

  const handleEditSkills = (staff: StaffMember) => {
    setSelectedStaff(staff)
    setIsEditSkillsOpen(true)
  }

  const handleManageLicenses = (staff: StaffMember) => {
    setSelectedStaff(staff)
    setIsManageLicensesOpen(true)
  }

  const handleManageDocuments = (staff: StaffMember) => {
    setSelectedStaff(staff)
    setIsManageDocumentsOpen(true)
  }

  const handlePersonnelDetails = (staff: StaffMember) => {
    setSelectedStaff(staff)
    setIsPersonnelDetailsOpen(true)
  }

  const columns: DataTableColumn<StaffMember>[] = [
    {
      key: 'name',
      label: 'Caregiver',
      sortable: true,
      render: (staff) => (
        <span className="flex items-center gap-3 min-w-0 max-w-[280px]">
          <span
            className={`w-9 h-9 rounded-full flex items-center justify-center text-white font-bold text-xs shrink-0 ${staff.status === 'inactive' ? 'bg-gray-400' : 'bg-blue-500'}`}
          >
            {getInitials(staff.first_name, staff.last_name)}
          </span>
          <span className="min-w-0">
            <span className="block font-medium text-sm text-gray-900 truncate">
              {staff.first_name} {staff.last_name}
            </span>
            <span className="block text-xs text-gray-400 truncate mt-0.5">
              ID: {formatStaffDisplayId(staff)}
            </span>
          </span>
        </span>
      ),
    },
    {
      key: 'role',
      label: 'Role',
      sortable: true,
      render: (staff) => (
        <>
          <span className="block text-sm font-medium text-gray-900 truncate">
            {staff.job_title?.trim() || staff.role}
          </span>
          {staff.job_title?.trim() && staff.job_title !== staff.role && (
            <span className="block text-xs text-gray-500 truncate mt-0.5">
              {staff.role}
            </span>
          )}
        </>
      ),
    },
    {
      key: 'email',
      label: 'Email',
      sortable: true,
      className: 'min-w-[200px]',
      render: (staff) => (
        <span className="flex items-center gap-2 text-gray-600">
          <Mail className="w-4 h-4 text-gray-400 shrink-0" />
          <span className="truncate">{staff.email || '—'}</span>
        </span>
      ),
    },
    {
      key: 'phone',
      label: 'Phone',
      sortable: true,
      render: (staff) => (
        <span className="flex items-center gap-2 text-gray-600">
          <Phone className="w-4 h-4 text-gray-400 shrink-0" />
          {staff.phone?.trim() || '—'}
        </span>
      ),
    },
    {
      key: 'certifications',
      label: 'Certifications',
      render: (staff) => (
        <span className="flex items-center gap-2 text-gray-600">
          <Medal className="w-4 h-4 text-gray-400 shrink-0" />
          {(licensesByStaff[staff.id] ?? []).length}
        </span>
      ),
    },
    {
      key: 'expiring',
      label: 'Expiring',
      render: (staff) =>
        (staff.expiringLicensesCount ?? 0) > 0 ? (
          <span className="font-medium text-amber-700">
            {staff.expiringLicensesCount}
          </span>
        ) : (
          <span className="text-gray-400">—</span>
        ),
    },
    {
      key: 'status',
      label: 'Status',
      sortable: true,
      retainEmphasis: true,
      render: (staff) => (
        <span
          className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${staff.status === 'active' ? 'bg-green-100 text-green-700' : staff.status === 'pending' ? 'bg-amber-100 text-amber-700' : 'bg-gray-100 text-gray-500'}`}
        >
          {staff.status === 'active'
            ? 'Active'
            : staff.status === 'pending'
              ? 'Pending'
              : 'Inactive'}
        </span>
      ),
    },
  ]

  return (
    <>
      <div className="space-y-6">
        {/* Summary Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="bg-white rounded-xl p-6 shadow-md border border-gray-100">
            <div className="flex items-center gap-3 mb-2">
              <Users className="w-6 h-6 text-blue-600" />
              <span className="text-sm font-semibold text-gray-600">
                Total Caregivers
              </span>
            </div>
            <div className="text-xl font-bold text-gray-900">{totalStaff}</div>
          </div>

          <div className="bg-white rounded-xl p-6 shadow-md border border-gray-100">
            <div className="flex items-center gap-3 mb-2">
              <CheckCircle2 className="w-6 h-6 text-green-600" />
              <span className="text-sm font-semibold text-gray-600">
                Active Caregivers
              </span>
            </div>
            <div className="text-xl font-bold text-gray-900">{activeStaff}</div>
          </div>

          <div className="bg-white rounded-xl p-6 shadow-md border border-gray-100">
            <div className="flex items-center gap-3 mb-2">
              <Clock className="w-6 h-6 text-yellow-600" />
              <span className="text-sm font-semibold text-gray-600">
                Licenses Expiring Soon
              </span>
            </div>
            <div className="text-xl font-bold text-gray-900">
              {expiringLicenses}
            </div>
          </div>
        </div>
        {/* Active/Inactive tabs + Search + Filter */}
        <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center">
          <div className="flex gap-1 bg-gray-100 p-1 rounded-lg">
            <button
              type="button"
              onClick={() => handleStaffTabChange('active')}
              aria-pressed={staffTab === 'active'}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${staffTab === 'active' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
            >
              Active
            </button>
            <button
              type="button"
              onClick={() => handleStaffTabChange('inactive')}
              aria-pressed={staffTab === 'inactive'}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${staffTab === 'inactive' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
            >
              Inactive{inactiveCount > 0 ? ` (${inactiveCount})` : ''}
            </button>
          </div>
        </div>

        <DataTable
          label="Caregivers"
          entityLabel="caregivers"
          rows={filteredStaffMembers}
          columns={columns}
          getRowKey={(staff) => staff.id}
          getRowLabel={(staff) => `${staff.first_name} ${staff.last_name}`}
          pagination={{
            page,
            pageSize,
            totalCount,
            onPageChange: (n) => {
              if (skipTablePageReset.current) {
                skipTablePageReset.current = false
                return
              }
              pushParams({ page: n })
            },
          }}
          search={{
            value: searchQuery,
            onChange: (value) => {
              skipTablePageReset.current = true
              setSearchQuery(value)
            },
            placeholder: 'Search by name, email, or role…',
          }}
          filters={[
            {
              key: 'role',
              label: 'Filter caregivers by role',
              value: selectedRole,
              onChange: (value) => {
                skipTablePageReset.current = true
                setSelectedRole(value)
                pushParams({ role: value, page: 0 })
              },
              options: [
                { value: 'all', label: 'All Roles' },
                ...staffRoleNames.map((role) => ({ value: role, label: role })),
              ],
            },
          ]}
          sort={{
            value:
              initialSortKey === 'created_at'
                ? null
                : { key: initialSortKey, dir: initialSortDir },
            onChange: (key) => {
              skipTablePageReset.current = true
              pushParams({
                sort: key,
                dir:
                  initialSortKey === key && initialSortDir === 'asc'
                    ? 'desc'
                    : 'asc',
                page: 0,
              })
            },
          }}
          addAction={{
            label: 'Add Caregiver',
            onClick: () => setIsAddModalOpen(true),
          }}
          onRefresh={() => startTransition(() => router.refresh())}
          loading={isNavigating || (!loadError && page > lastValidPage)}
          error={loadError}
          disabled={isNavigating || !!statusUpdatingId}
          rowNavigation={{
            columnKey: 'name',
            onOpen: handleViewProfile,
            getLabel: (staff) => `View ${staff.first_name} ${staff.last_name}`,
          }}
          rowActions={(staff) => [
            { label: 'View Profile', onClick: () => handleViewProfile(staff) },
            {
              label: 'Edit Information',
              onClick: () => handleEditInformation(staff),
              hidden: !canEditInformation,
            },
            {
              label: 'Personal & Employment Details',
              onClick: () => handlePersonnelDetails(staff),
              hidden: !agencyId,
            },
            { label: 'Edit Skills', onClick: () => handleEditSkills(staff) },
            {
              label: 'Manage Documents',
              onClick: () => handleManageDocuments(staff),
            },
            {
              label: 'Manage Certifications',
              onClick: () => handleManageLicenses(staff),
            },
            {
              label: staff.status === 'active' ? 'Deactivate' : 'Activate',
              onClick: () =>
                handleStatusToggle(staff, staff.status !== 'active'),
              destructive: staff.status === 'active',
              positive: staff.status !== 'active',
            },
          ]}
          isRowInactive={(staff) => staff.status === 'inactive'}
          emptyMessage={
            searchQuery || selectedRole !== 'all'
              ? 'No caregivers match your search or filters.'
              : `No ${staffTab} caregivers found.`
          }
          toolbarActions={
            searchQuery || selectedRole !== 'all' ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setSearchQuery('')
                  setSelectedRole('all')
                  setSelectedStatus('all')
                  pushParams({ q: '', role: 'all', status: 'all', page: 0 })
                }}
              >
                Clear Filters
              </Button>
            ) : undefined
          }
        />
      </div>

      {/* Modals */}
      <AddStaffMemberModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        onSuccess={() => {
          setIsAddModalOpen(false)
        }}
        staffRoleNames={staffRoleNames}
      />

      {selectedStaff && (
        <>
          {isViewProfileOpen && !isEditInformationOpen && <ViewStaffDetailsModal
            isOpen
            onClose={() => {
              setIsViewProfileOpen(false)
              setSelectedStaff(null)
            }}
            staff={profileStaff ?? selectedStaff}
            licenses={licensesByStaff[selectedStaff.id] || []}
            canManageNotes={canManageNotes}
            agencyId={agencyId}
            onEditInformation={canEditInformation ? currentPayRate => handleEditInformation({ ...(profileStaff ?? selectedStaff), currentPayRate }) : undefined}
          />}

          {canEditInformation && isEditInformationOpen && <EditStaffModal
            isOpen
            onClose={() => setIsEditInformationOpen(false)}
            staff={selectedStaff}
            staffRoleNames={staffRoleNames}
            onSuccess={handleInformationSaved}
          />}

          {agencyId && (
            <PersonnelDetailsModal
              isOpen={isPersonnelDetailsOpen}
              onClose={() => setIsPersonnelDetailsOpen(false)}
              target={{ agencyId, caregiverMemberId: selectedStaff.id }}
              personName={`${selectedStaff.first_name} ${selectedStaff.last_name}`.trim()}
              onSuccess={() => router.refresh()}
            />
          )}

          <EditCaregiverSkillsModal
            isOpen={isEditSkillsOpen}
            onClose={() => {
              setIsEditSkillsOpen(false)
            }}
            caregiver={selectedStaff}
            onSuccess={() => {
              setIsEditSkillsOpen(false)
              setSelectedStaff(null)
              router.refresh()
            }}
          />

          <ManageCaregiverDocumentsModal
            isOpen={isManageDocumentsOpen}
            onClose={() => {
              setIsManageDocumentsOpen(false)
              setSelectedStaff(null)
            }}
            staffId={selectedStaff.id}
            staffName={`${selectedStaff.first_name} ${selectedStaff.last_name}`.trim()}
            initialDocuments={
              (
                localStaffList.find((s) => s.id === selectedStaff.id) as
                  | StaffMember
                  | undefined
              )?.documents ?? selectedStaff.documents
            }
          />

          <ManageLicensesModal
            isOpen={isManageLicensesOpen}
            onClose={() => {
              setIsManageLicensesOpen(false)
              setSelectedStaff(null)
            }}
            staffId={selectedStaff.id}
            staffName={`${selectedStaff.first_name} ${selectedStaff.last_name}`.trim()}
            existingLicenses={(licensesByStaff[selectedStaff.id] || []).map(
              (l) => ({
                id: l.id,
                license_type: l.license_type,
                license_number: l.license_number,
                state: l.state,
                issue_date: l.issue_date,
                status: l.status,
                expiry_date: l.expiry_date,
                issuing_authority: l.issuing_authority,
                document_url: l.document_url,
                days_until_expiry: l.days_until_expiry,
              })
            )}
            onSuccess={() => {
              router.refresh()
            }}
          />
        </>
      )}
    </>
  )
}
