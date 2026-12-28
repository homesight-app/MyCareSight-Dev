'use client'

import { CalendarDays, Key, MapPin, Pencil } from 'lucide-react'
import { ArrowLeft } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import * as q from '@/app/actions/query-bridge'
import {
  getCaregiverPayRateHistoryAction,
  getCaregiverSchedulesAction,
  type CaregiverPayRateHistoryRow,
  type CaregiverScheduleRow,
} from '@/app/actions/caregiver-profile'
import { getPatientNamesByIdsAction } from '@/app/actions/patients'
import type { PatientDocument } from '@/lib/supabase/query/patients'
import { CaregiverDocumentsPanel } from './CaregiverDocumentsPanel'
import InternalNotesPanel from './InternalNotesPanel'
import { patientFullName } from '@/lib/patient-name'
import Tabs from '@/components/ui/Tabs'
import Badge, { type BadgeColor } from '@/components/ui/Badge'
import Button from '@/components/ui/PrimaryButton'
import { formatVisitTime } from '@/lib/visit-time-display'

interface StaffMember {
  id: string
  first_name: string
  last_name: string
  email: string
  phone?: string | null
  role: string
  status: string
  start_date?: string | null
  pay_rate?: string | number | null
  address?: string | null
  state?: string | null
  zip_code?: string | null
  skills?: string[] | null
  documents?: PatientDocument[] | null
}

interface StaffLicense {
  id: string
  caregiver_member_id: string
  license_type: string
  license_number: string
  state?: string | null
  status: string
  expiry_date?: string | null
  days_until_expiry?: number | null
}

type TabId = 'overview' | 'credentials' | 'schedule' | 'notes'

export default function CaregiverProfileContent({
  staff,
  licenses,
  currentPayRate: currentPayRateProp,
  backHref,
  documentsPanelActive = true,
  onDocumentsBusyChange,
  canManageNotes = false,
  agencyId,
  onEditInformation,
  editInformationDisabled = false,
}: {
  staff: StaffMember
  licenses: StaffLicense[]
  /** From `caregiver_pay_rates` when provided by the caregivers list page. */
  currentPayRate?: number | null
  backHref?: string
  /** When false, document panel does not sync (e.g. parent view hidden). */
  documentsPanelActive?: boolean
  /** e.g. block closing a modal while upload/delete is in progress. */
  onDocumentsBusyChange?: (busy: boolean) => void
  canManageNotes?: boolean
  agencyId?: string
  onEditInformation?: (currentPayRate: number | null) => void
  editInformationDisabled?: boolean
}) {
  const todayYmd = new Date().toISOString().slice(0, 10)
  const [activeTab, setActiveTab] = useState<TabId>('overview')

  const formatDate = (date: string | Date | null) => {
    if (!date) return 'N/A'
    const d = typeof date === 'string' ? (/^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date + 'T00:00:00') : new Date(date)) : date
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  }

  const activeLicenses = licenses.filter((l) => l.status === 'active')
  const stateZip = [staff.state, staff.zip_code].filter(Boolean).join(' ')
  const homeAddressLine = [staff.address, stateZip].filter(Boolean).join(', ')

  const skills = staff.skills ?? []
  const [payRateHistory, setPayRateHistory] = useState<CaregiverPayRateHistoryRow[]>([])
  const [payRateHistoryLoadedFor, setPayRateHistoryLoadedFor] = useState<string | null>(null)
  const [isPayRateHistoryLoading, setIsPayRateHistoryLoading] = useState(false)
  // The profile may return after editing a rate even if the caregiver no longer
  // appears on the current directory page. Use its authorized history response.
  const effectiveRates = payRateHistoryLoadedFor === staff.id
    ? payRateHistory.filter(rate => rate.effective_start <= todayYmd && (!rate.effective_end || rate.effective_end > todayYmd))
    : []
  const currentRate = effectiveRates.find(rate => rate.service_type == null) ?? effectiveRates[0]
  const editableHourlyRate = effectiveRates.find(rate => rate.service_type == null && (rate.unit_type === 'hour' || rate.unit_type == null))
  const displayPayRate: number | null = (() => {
    if (payRateHistoryLoadedFor === staff.id) {
      return currentRate?.pay_rate != null && Number.isFinite(Number(currentRate.pay_rate)) ? Number(currentRate.pay_rate) : null
    }
    if (currentPayRateProp !== undefined) {
      return currentPayRateProp !== null && Number.isFinite(currentPayRateProp) ? currentPayRateProp : null
    }
    if (staff.pay_rate !== null && staff.pay_rate !== undefined && staff.pay_rate !== '') {
      const n = typeof staff.pay_rate === 'number' ? staff.pay_rate : Number(staff.pay_rate)
      return Number.isFinite(n) ? n : null
    }
    return null
  })()
  const editPayRate = payRateHistoryLoadedFor === staff.id
    ? editableHourlyRate?.pay_rate != null && Number.isFinite(Number(editableHourlyRate.pay_rate)) ? Number(editableHourlyRate.pay_rate) : null
    : displayPayRate

  const [skillCatalog, setSkillCatalog] = useState<{ type: string; name: string }[]>([])
  const [caregiverSchedules, setCaregiverSchedules] = useState<CaregiverScheduleRow[]>([])
  const [patientNameById, setPatientNameById] = useState<Record<string, string>>({})
  const [isSchedulesLoading, setIsSchedulesLoading] = useState(false)
  const [schedulesError, setSchedulesError] = useState<string | null>(null)

  const skillTypeByName = useMemo(() => {
    const map = new Map<string, string>()
    for (const s of skillCatalog) map.set(s.name, s.type)
    return map
  }, [skillCatalog])

  const SKILL_TYPE_COLOR: Record<string, BadgeColor> = {
    'Clinical Care': 'red',
    'Specialty Conditions': 'blue',
    'Physical Support': 'amber',
    'Daily Living': 'green',
    Certifications: 'blue',
    Language: 'teal',
  }

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      const { data } = await q.getCaregiverSkillCatalogFromTaskRequirements()
      if (!cancelled) setSkillCatalog(data ?? [])
    }
    run()
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      setIsPayRateHistoryLoading(true)
      try {
        const { data, error } = await getCaregiverPayRateHistoryAction(staff.id)
        if (cancelled) return
        setPayRateHistory(data ?? [])
        setPayRateHistoryLoadedFor(error ? null : staff.id)
      } catch {
        if (!cancelled) {
          setPayRateHistory([])
          setPayRateHistoryLoadedFor(null)
        }
      } finally {
        if (!cancelled) setIsPayRateHistoryLoading(false)
      }
    }
    run()
    return () => { cancelled = true }
  }, [staff.id])

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      setIsSchedulesLoading(true)
      setSchedulesError(null)
      const { data, error } = await getCaregiverSchedulesAction(staff.id, todayYmd)
      if (cancelled) return
      if (error) {
        setSchedulesError(error)
        setIsSchedulesLoading(false)
        return
      }

      const rows = data ?? []

      setCaregiverSchedules(rows)

      const patientIds = Array.from(new Set(rows.flatMap((r) => (r.patient_id ? [r.patient_id] : []))))
      if (patientIds.length > 0) {
        const patientsData = await getPatientNamesByIdsAction(patientIds)
        if (!cancelled) {
          const map: Record<string, string> = {}
          for (const row of patientsData) {
            map[String(row.id)] = patientFullName(row as { first_name: string; last_name: string })
          }
          setPatientNameById(map)
        }
      } else {
        setPatientNameById({})
      }

      if (!cancelled) setIsSchedulesLoading(false)
    }
    run()
    return () => { cancelled = true }
  }, [staff.id, todayYmd])

  const formatServiceTypeLabel = (serviceType: string | null | undefined) => {
    if (!serviceType) return 'All Services'
    return serviceType === 'skilled' ? 'Skilled' : 'Non-skilled'
  }

  const formatUnitTypeLabel = (unitType: string | null | undefined) => {
    if (unitType === 'visit') return '/visit'
    if (unitType === '15_min_unit') return '/15m unit'
    return '/hr'
  }

  const formatTime = (raw: string | null | undefined) => {
    return formatVisitTime(raw) || '--:--'
  }

  const formatVisitStatus = (status: string | null | undefined) => {
    const s = String(status ?? '').toLowerCase()
    if (s === 'completed') return { label: 'Completed', className: 'bg-emerald-100 text-emerald-700' }
    if (s === 'cancelled') return { label: 'Cancelled', className: 'bg-gray-200 text-gray-700' }
    if (s === 'in_progress') return { label: 'In Progress', className: 'bg-blue-100 text-blue-700' }
    if (s === 'missed') return { label: 'Missed', className: 'bg-red-100 text-red-700' }
    return { label: s ? s.replace('_', ' ') : 'Scheduled', className: 'bg-amber-100 text-amber-800' }
  }

  const formatServiceType = (serviceType: string | null | undefined) =>
    serviceType === 'skilled' ? 'Skilled' : 'Non-skilled'

  const showNotesTab = !!(canManageNotes && agencyId)

  const tabs: { id: TabId; label: string }[] = [
    { id: 'overview', label: 'Overview' },
    { id: 'credentials', label: 'Credentials' },
    { id: 'schedule', label: 'Schedule' },
    ...(showNotesTab ? [{ id: 'notes' as TabId, label: 'Notes' }] : []),
  ]

  return (
    <div className="space-y-4">
      {/* Back button */}
      {backHref ? (
        <Link
          href={`${backHref}?tab=schedule`}
          className="inline-flex items-center gap-2 text-sm text-gray-600 hover:text-gray-900 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </Link>
      ) : null}

      {/* Caregiver name header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-gray-900">{`${staff.first_name} ${staff.last_name}`}</h2>
          <p className="text-sm text-gray-500 mt-0.5">{staff.role}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {onEditInformation && <Button type="button" variant="secondary" size="sm" icon={Pencil}
            disabled={editInformationDisabled} onClick={() => onEditInformation(editPayRate)}>Edit Information</Button>}
          <span
            className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ${
              staff.status === 'active' ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-100 text-gray-600'
            }`}
          >
            {staff.status}
          </span>
        </div>
      </div>

      {/* Tab navigation */}
      <Tabs
        variant="underline"
        items={tabs.map((tab) => ({ key: tab.id, label: tab.label }))}
        active={activeTab}
        onChange={(k) => setActiveTab(k as typeof activeTab)}
      />

      {/* ── Overview tab ── */}
      {activeTab === 'overview' && (
        <div className="space-y-5 pt-1">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <div className="text-sm font-semibold text-gray-700 mb-1">Email</div>
              <div className="bg-gray-50 rounded-lg px-4 py-2 text-sm font-medium text-gray-900">{staff.email}</div>
            </div>
            <div>
              <div className="text-sm font-semibold text-gray-700 mb-1">Phone</div>
              <div className="bg-gray-50 rounded-lg px-4 py-2 text-sm font-medium text-gray-900">{staff.phone ?? '-'}</div>
            </div>
            <div>
              <div className="text-sm font-semibold text-gray-700 mb-1">Pay Rate</div>
              <div className="bg-gray-50 rounded-lg px-4 py-2 text-sm font-medium text-gray-900">
                {displayPayRate !== null && Number.isFinite(displayPayRate) ? `$${displayPayRate.toFixed(2)}${formatUnitTypeLabel(currentRate?.unit_type)}` : '$--'}
              </div>
            </div>
            <div>
              <div className="text-sm font-semibold text-gray-700 mb-1 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-green-600" />
                Home Address
              </div>
              <div className="bg-gray-50 rounded-lg px-4 py-2 text-sm font-medium text-gray-900">{homeAddressLine || '-'}</div>
            </div>
          </div>
        </div>
      )}

      {/* ── Credentials tab ── */}
      {activeTab === 'credentials' && (
        <div className="space-y-6 pt-1">
          {/* Certifications & Licenses */}
          <div>
            <h4 className="text-sm font-semibold text-gray-700 mb-3 flex items-center gap-1.5">
              <Key className="w-4 h-4 text-blue-600" />
              Certifications & Licenses
            </h4>
            {activeLicenses.length > 0 ? (
              <div className="space-y-3">
                {activeLicenses.map((license) => {
                  const daysRemaining =
                    license.days_until_expiry !== null && license.days_until_expiry !== undefined
                      ? license.days_until_expiry
                      : null
                  return (
                    <div key={license.id} className="bg-gray-50 rounded-xl px-4 py-3 flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-3 flex-wrap">
                          <span className="text-sm font-semibold text-gray-900">{license.license_type}</span>
                          <span className="px-2 py-0.5 bg-green-100 text-green-700 rounded-full text-xs font-semibold">Active</span>
                        </div>
                        <div className="text-xs text-gray-500 mt-1">
                          {license.license_number}
                          {license.state ? ` • ${license.state}` : ''}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-xs text-gray-500 mb-1">Expires</div>
                        <div className="text-sm font-semibold text-gray-900">
                          {license.expiry_date ? formatDate(license.expiry_date) : 'N/A'}
                        </div>
                        {daysRemaining !== null && daysRemaining > 0 && daysRemaining <= 60 ? (
                          <div className="text-sm text-orange-600 font-medium mt-1">
                            {daysRemaining} {daysRemaining === 1 ? 'day' : 'days'} remaining
                          </div>
                        ) : null}
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="text-sm text-gray-500">No active licenses or certifications</div>
            )}
          </div>

          {/* Skills */}
          <div>
            <h4 className="text-sm font-semibold text-gray-700 mb-3">Skills</h4>
            <div className="flex flex-wrap gap-2">
              {skills.length > 0 ? (
                skills.map((s) => {
                  const type = skillTypeByName.get(s)
                  return (
                    <Badge key={s} label={s} color={SKILL_TYPE_COLOR[type ?? ''] ?? 'gray'} />
                  )
                })
              ) : (
                <span className="text-sm text-gray-400">No skills added yet.</span>
              )}
            </div>
          </div>

          {/* Documents */}
          <CaregiverDocumentsPanel
            active={documentsPanelActive}
            staffMemberId={staff.id}
            caregiverName={`${staff.first_name} ${staff.last_name}`.trim()}
            initialDocuments={staff.documents}
            readOnly
            onBusyChange={onDocumentsBusyChange}
          />
        </div>
      )}

      {/* ── Schedule tab ── */}
      {activeTab === 'schedule' && (
        <div className="space-y-6 pt-1">
          {/* Caregiver Schedules */}
          <div>
            <h4 className="text-sm font-semibold text-gray-700 mb-3 flex items-center gap-1.5">
              <CalendarDays className="w-4 h-4 text-indigo-600" />
              Caregiver Schedules
            </h4>
            <div className="rounded-xl border border-gray-200 overflow-hidden bg-white">
              <div className="overflow-x-auto">
                <table className="min-w-[760px] w-full text-sm">
                  <thead className="bg-gray-50 text-gray-600">
                    <tr>
                      <th className="text-left px-3 py-2 font-semibold">Date</th>
                      <th className="text-left px-3 py-2 font-semibold">Time</th>
                      <th className="text-left px-3 py-2 font-semibold">Client</th>
                      <th className="text-left px-3 py-2 font-semibold">Service</th>
                      <th className="text-left px-3 py-2 font-semibold">Type</th>
                      <th className="text-left px-3 py-2 font-semibold">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {isSchedulesLoading ? (
                      <tr><td className="px-3 py-6 text-gray-500" colSpan={6}>Loading caregiver schedules...</td></tr>
                    ) : schedulesError ? (
                      <tr><td className="px-3 py-6 text-red-600" colSpan={6}>{schedulesError}</td></tr>
                    ) : caregiverSchedules.length === 0 ? (
                      <tr><td className="px-3 py-6 text-gray-500" colSpan={6}>No schedules found for this caregiver.</td></tr>
                    ) : (
                      caregiverSchedules.map((row) => {
                        const statusInfo = formatVisitStatus(row.status)
                        return (
                          <tr key={row.id} className="border-t border-gray-100">
                            <td className="px-3 py-2 text-gray-700">{row.visit_date ?? '-'}</td>
                            <td className="px-3 py-2 text-gray-700">
                              {formatTime(row.scheduled_start_time)} - {formatTime(row.scheduled_end_time)}
                            </td>
                            <td className="px-3 py-2 text-gray-900 font-medium">
                              {row.patient_id ? patientNameById[row.patient_id] ?? 'Client' : '—'}
                            </td>
                            <td className="px-3 py-2 text-gray-700">{formatServiceType(row.service_type)}</td>
                            <td className="px-3 py-2 text-gray-700">{row.is_recurring ? 'Recurring' : 'One-time'}</td>
                            <td className="px-3 py-2">
                              <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${statusInfo.className}`}>
                                {statusInfo.label}
                              </span>
                            </td>
                          </tr>
                        )
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            <p className="text-xs text-gray-500 mt-2">
              Shows upcoming visits first (up to 20). If no upcoming visits exist, recent visits are shown.
            </p>
          </div>

          {/* Pay Rate History */}
          <div>
            <h4 className="text-sm font-semibold text-gray-700 mb-3">Pay Rate History</h4>
            <div className="rounded-xl border border-gray-200 overflow-hidden bg-white">
              <div className="overflow-x-auto">
                <table className="min-w-[760px] w-full text-sm">
                  <thead className="bg-gray-50 text-gray-600">
                    <tr>
                      <th className="text-left px-3 py-2 font-semibold">Rate</th>
                      <th className="text-left px-3 py-2 font-semibold">Service Type</th>
                      <th className="text-left px-3 py-2 font-semibold">Effective Start</th>
                      <th className="text-left px-3 py-2 font-semibold">Effective End</th>
                      <th className="text-left px-3 py-2 font-semibold">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {isPayRateHistoryLoading ? (
                      <tr><td className="px-3 py-6 text-gray-500" colSpan={5}>Loading pay rate history...</td></tr>
                    ) : payRateHistory.length === 0 ? (
                      <tr><td className="px-3 py-6 text-gray-500" colSpan={5}>No pay rate history found.</td></tr>
                    ) : (
                      payRateHistory.map((row) => {
                        const start = String(row.effective_start ?? '')
                        const end = row.effective_end ? String(row.effective_end) : null
                        const isActive = start <= todayYmd && (end == null || end > todayYmd)
                        const rateNum = row.pay_rate != null ? Number(row.pay_rate) : NaN
                        return (
                          <tr key={row.id} className="border-t border-gray-100">
                            <td className="px-3 py-2 font-medium text-gray-900">
                              {Number.isFinite(rateNum)
                                ? `$${rateNum.toFixed(2)}${formatUnitTypeLabel(row.unit_type)}`
                                : '$--'}
                            </td>
                            <td className="px-3 py-2 text-gray-700">{formatServiceTypeLabel(row.service_type)}</td>
                            <td className="px-3 py-2 text-gray-700">{row.effective_start ?? '-'}</td>
                            <td className="px-3 py-2 text-gray-700">{row.effective_end ?? 'Open'}</td>
                            <td className="px-3 py-2">
                              <span
                                className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${
                                  isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-100 text-gray-600'
                                }`}
                              >
                                {isActive ? 'Active' : 'Closed'}
                              </span>
                            </td>
                          </tr>
                        )
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Notes tab — agency admins and care coordinators only ── */}
      {activeTab === 'notes' && showNotesTab && (
        <div className="pt-1">
          <InternalNotesPanel
            subjectType="caregiver"
            subjectId={staff.id}
            agencyId={agencyId!}
            canManage={canManageNotes}
          />
        </div>
      )}
    </div>
  )
}
