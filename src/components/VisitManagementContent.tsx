'use client'

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  Bell,
  BellRing,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  Clock,
  MapPin,
  Loader2,
  RefreshCw,
  Search,
  ThumbsDown,
  ThumbsUp,
  User,
  XCircle,
} from 'lucide-react'
import Button from '@/components/ui/PrimaryButton'
import Tabs from '@/components/ui/Tabs'
import TablePagination from '@/components/ui/TablePagination'
import VisitWeeklyCalendar from '@/components/VisitWeeklyCalendar'
import VisitDetailsDrawer from '@/components/VisitDetailsDrawer'
import VisitDetailsPanel, { type VisitDetailsTab } from '@/components/VisitDetailsPanel'
import ManagerVisitScopedEditModal from '@/components/ManagerVisitScopedEditModal'
import Modal from './Modal'
import DeclineAssignmentModal from './DeclineAssignmentModal'
import {
  approveScheduleAssignmentRequestAction,
  approveScheduleUnassignmentRequestAction,
  declineScheduleAssignmentRequestAction,
  declineScheduleUnassignmentRequestAction,
  markScheduleCancelledAction,
} from '@/app/actions/schedule-assignment-requests'
import { getCaregiverCandidatesForVisitAction } from '@/app/actions/visit-candidates'
import { readVisitCalendarPageAction, readVisitListPageAction } from '@/app/actions/visit-list'
import type { CaregiverMatchOption } from '@/lib/caregiver-matching'
import VisitShiftOfferModal from '@/components/VisitShiftOfferModal'
import { readVisitCorrectionHistoryAction } from '@/app/actions/visit-corrections'
import { prepareManagerVisitTimeAction, readManagerVisitEditAction, updateManagerVisitAction } from '@/app/actions/manager-visit-edit'
import type { VisitCorrectionHistoryItem } from '@/lib/repositories/visit-corrections'
import type { ManagerVisitEditScope, ManagerVisitEditSnapshot } from '@/lib/schemas/manager-visit-edit'
import { toast } from 'sonner'
import type {
  AssignmentRequestCardDTO,
  AssignmentVisitCardDTO,
  ResolvedAssignmentRowDTO,
  UnassignmentRequestListItemDTO,
} from '@/lib/visit-assignment-dashboard'
import type { AllVisitCardDTO, VisitListPageDTO } from '@/lib/visit-all-visits-dashboard'
import { CAREGIVER_REQUEST_PAGE_SIZE, VISIT_CALENDAR_PAGE_SIZE, VISIT_LIST_PAGE_SIZE } from '@/lib/schemas/visit-list'
import type { VisitStatus } from '@/lib/visit-status'
import { formatVisitTime, formatVisitTimeRangeLabel } from '@/lib/visit-time-display'
import { addCalendarDays, todayPacificDate } from '@/lib/pct-week-horizon'
import { calendarRangeLabel } from '@/lib/visit-week-calendar'

export type VisitManagementContentProps = {
  visits: AssignmentVisitCardDTO[]
  unassignmentItems: UnassignmentRequestListItemDTO[]
  allVisits: AllVisitCardDTO[]
  allClients: Array<{ id: string; name: string }>
  allCaregivers: Array<{ id: string; name: string }>
  visitListTotal?: number
  calendarClientTotal?: number
  calendarVisitTotal?: number
  resolved: ResolvedAssignmentRowDTO[]
  assignmentApprovedTotal: number
  assignmentDeclinedTotal: number
  unassignmentApprovedTotal: number
  unassignmentDeclinedTotal: number
  pendingRequestCount?: number
  pendingAssignmentTotal?: number
  pendingUnassignmentTotal?: number
  requestPage?: number
  selectedWeek?: string
  selectedView?: 'calendar' | 'list'
  loadError?: string
  agencyId?: string
  canManageNotes?: boolean
  canCorrectVisits?: boolean
}

function formatDistance(miles: number): string {
  if (!Number.isFinite(miles)) return '-'
  if (miles < 10) return `${miles.toFixed(1)} mi`
  return `${Math.round(miles)} mi`
}

/** List-only presentation: assignment is shown separately from visit lifecycle. */
function visitListStatus(status: VisitStatus, label: string) {
  if (status === 'completed') return { label, border: 'border-l-emerald-500', dot: 'bg-emerald-600', text: 'text-emerald-800' }
  if (status === 'missed') return { label, border: 'border-l-rose-400', dot: 'bg-rose-500', text: 'text-rose-800' }
  if (status === 'on_hold') return { label, border: 'border-l-amber-400', dot: 'bg-amber-500', text: 'text-amber-800' }
  if (status === 'in_progress') return { label, border: 'border-l-blue-500', dot: 'bg-blue-600', text: 'text-blue-800' }
  if (status === 'cancelled') return { label, border: 'border-l-slate-400', dot: 'bg-slate-500', text: 'text-slate-700' }
  return { label: status === 'unassigned' ? 'Scheduled' : label, border: 'border-l-slate-400', dot: 'bg-slate-500', text: 'text-slate-700' }
}

function ProgressRow({ label, value, barClass }: { label: string; value: number; barClass: string }) {
  return (
    <div>
      <div className="flex justify-between text-xs font-medium text-gray-600 mb-1">
        <span>{label}</span>
        <span>{value}%</span>
      </div>
      <div className="h-2 rounded-full bg-gray-100 overflow-hidden">
        <div className={`h-full rounded-full transition-all ${barClass}`} style={{ width: `${value}%` }} />
      </div>
    </div>
  )
}

function dateFilterMatch(date: string, dateFilter: string, weekStart: string): boolean {
  if (dateFilter === 'week') return date >= weekStart && date <= addCalendarDays(weekStart, 6)
  if (dateFilter === 'all') return true
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const d = new Date(`${date}T00:00:00`)
  if (dateFilter === 'today') return d.getTime() === today.getTime()
  if (dateFilter === 'past') return d < today
  if (dateFilter === 'upcoming') return d >= today
  if (dateFilter === 'next7') {
    const end = new Date(today)
    end.setDate(end.getDate() + 7)
    return d >= today && d <= end
  }
  return true
}

function isPastVisitDate(date: string): boolean {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const d = new Date(`${date}T00:00:00`)
  return d < today
}

const CARE_VISITS_PATH = '/pages/agency/care-visits'

function visitPageUrl(week: string, view: 'calendar' | 'list', subtab?: 'assignment' | 'unassignment', requestPage = 0): string {
  const params = new URLSearchParams({ week, view })
  if (subtab) {
    params.set('tab', 'requests')
    params.set('subtab', subtab)
    if (requestPage > 0) params.set('requestPage', String(requestPage))
  }
  return `${CARE_VISITS_PATH}?${params}`
}

function tabFromSearchParams(searchParams: { get: (key: string) => string | null }): 'all' | 'requests' {
  return searchParams.get('tab') === 'requests' ? 'requests' : 'all'
}

function requestsSubtabFromSearchParams(searchParams: { get: (key: string) => string | null }): 'assignment' | 'unassignment' {
  return searchParams.get('subtab') === 'unassignment' ? 'unassignment' : 'assignment'
}

function relativeDateHeader(date: string, fallbackLabel: string): string {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const d = new Date(`${date}T00:00:00`)
  const diffDays = Math.round((d.getTime() - today.getTime()) / (1000 * 60 * 60 * 24))
  if (diffDays === 0) return `Today — ${fallbackLabel}`
  if (diffDays === -1) return `Yesterday — ${fallbackLabel}`
  if (diffDays === 1) return `Tomorrow — ${fallbackLabel}`
  return fallbackLabel
}

export default function VisitManagementContent({
  visits,
  unassignmentItems,
  allVisits,
  allClients,
  allCaregivers,
  visitListTotal,
  calendarClientTotal,
  calendarVisitTotal,
  resolved,
  assignmentApprovedTotal,
  assignmentDeclinedTotal,
  unassignmentApprovedTotal,
  unassignmentDeclinedTotal,
  pendingRequestCount,
  pendingAssignmentTotal,
  pendingUnassignmentTotal,
  requestPage,
  selectedWeek,
  selectedView,
  loadError,
  agencyId,
  canManageNotes,
  canCorrectVisits,
}: VisitManagementContentProps) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [tabNavPending, startTabNavTransition] = useTransition()
  const [tabLoadingKey, setTabLoadingKey] = useState<'all' | 'requests' | 'assignment' | 'unassignment' | 'window' | null>(null)
  const [tab, setTab] = useState<'all' | 'requests'>(() => tabFromSearchParams(searchParams))
  const [requestsSubtab, setRequestsSubtab] = useState<'assignment' | 'unassignment'>(() =>
    requestsSubtabFromSearchParams(searchParams)
  )

  useEffect(() => {
    setTab(tabFromSearchParams(searchParams))
    setRequestsSubtab(requestsSubtabFromSearchParams(searchParams))
    setTabLoadingKey(null)
  }, [searchParams])

  const goToRequestsSubtab = (sub: 'assignment' | 'unassignment', page = 0) => {
    setRequestsSubtab(sub)
    setTabLoadingKey(sub)
    startTabNavTransition(() => {
      router.replace(visitPageUrl(calendarStartDate, visitView, sub, page), { scroll: false })
    })
  }

  const goToVisitTab = (next: 'all' | 'requests') => {
    if (next === 'requests') {
      const sub = requestsSubtabFromSearchParams(searchParams)
      setTab('requests')
      setRequestsSubtab(sub)
      setTabLoadingKey('requests')
      startTabNavTransition(() => {
        router.replace(visitPageUrl(calendarStartDate, visitView, sub), { scroll: false })
      })
    } else {
      setTab('all')
      setTabLoadingKey('all')
      startTabNavTransition(() => {
        router.replace(visitPageUrl(calendarStartDate, visitView), { scroll: false })
      })
    }
  }
  const [actionError, setActionError] = useState<string | null>(null)
  const pendingRequestClearTimerRef = useRef<number | null>(null)
  const unassignmentVisibilityLogRef = useRef<{
    requestId: string
    action: 'approve' | 'decline'
    refreshChecks: number
  } | null>(null)
  /** Scoped pending key so one request's approve/decline (and per-visit actions) do not disable all controls. */
  const [pendingActionKey, setPendingActionKey] = useState<string | null>(null)
  const [declineModal, setDeclineModal] = useState<{
    requestId: string
    caregiverName: string
    clientName: string
    kind: 'assignment' | 'unassignment'
  } | null>(null)
  const [detailVisit, setDetailVisit] = useState<AllVisitCardDTO | null>(null)
  const [visitEditScope, setVisitEditScope] = useState<ManagerVisitEditScope | null>(null)
  const [visitEditSnapshot, setVisitEditSnapshot] = useState<ManagerVisitEditSnapshot | null>(null)
  const [visitEditLoading, setVisitEditLoading] = useState(false)
  const [correctionHistory, setCorrectionHistory] = useState<VisitCorrectionHistoryItem[]>([])
  const [correctionHistoryLoading, setCorrectionHistoryLoading] = useState(false)
  const [correctionHistoryLoadedFor, setCorrectionHistoryLoadedFor] = useState<string | null>(null)
  const correctionHistoryRequestRef = useRef(0)
  const [advertiseVisit, setAdvertiseVisit] = useState<AllVisitCardDTO | null>(null)
  const [cancelVisit, setCancelVisit] = useState<AllVisitCardDTO | null>(null)
  const [advertiseCandidates, setAdvertiseCandidates] = useState<CaregiverMatchOption[]>([])
  const [loadingAdvertiseCandidates, setLoadingAdvertiseCandidates] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [dateFilter, setDateFilter] = useState('week')
  const [clientFilter, setClientFilter] = useState('all')
  const [caregiverFilter, setCaregiverFilter] = useState('all')
  const [sortOrder, setSortOrder] = useState<'oldest' | 'newest'>('oldest')
  const [visitView, setVisitView] = useState<'calendar' | 'list'>(selectedView ?? 'calendar')
  const [calendarStartDate, setCalendarStartDate] = useState(() => selectedWeek ?? todayPacificDate())
  const [listPage, setListPage] = useState(0)
  const [listRetry, setListRetry] = useState(0)
  const [listResult, setListResult] = useState<{
    view: 'calendar' | 'list'
    query: object
    initialRows: AllVisitCardDTO[]
    retry: number
    data: VisitListPageDTO | null
    error: string | null
  } | null>(null)

  useEffect(() => {
    if (selectedWeek) setCalendarStartDate(selectedWeek)
    if (selectedView) setVisitView(selectedView)
    setListPage(0)
  }, [selectedWeek, selectedView])

  const goToVisitWindow = (week: string, view: 'calendar' | 'list') => {
    if (week === calendarStartDate && view === visitView) return
    setCalendarStartDate(week)
    setVisitView(view)
    setTabLoadingKey('window')
    startTabNavTransition(() => {
      router.replace(visitPageUrl(week, view), { scroll: false })
    })
  }

  const pendingAssignmentCount = pendingAssignmentTotal ?? visits.reduce((sum, v) => sum + v.requests.length, 0)
  const pendingUnassignmentCount = pendingUnassignmentTotal ?? unassignmentItems.length
  const pendingCaregiverRequestTotal = pendingRequestCount ?? (pendingAssignmentCount + pendingUnassignmentCount)
  const loadingMainTab = tabNavPending && (tabLoadingKey === 'all' || tabLoadingKey === 'requests')
  const loadingRequestQueue = tabNavPending && (tabLoadingKey === 'assignment' || tabLoadingKey === 'unassignment')
  const loadingWindow = tabNavPending && tabLoadingKey === 'window'
  const initialVisitTotal = visitView === 'calendar' ? calendarClientTotal : visitListTotal
  const serverPagedVisits = tab === 'all' && selectedView === visitView && initialVisitTotal !== undefined
  const listQuery = useMemo(() => ({
    week: calendarStartDate, dates: dateFilter, status: statusFilter,
    caregiver: caregiverFilter, client: clientFilter, sort: sortOrder, search: search.trim(), page: listPage,
  }), [calendarStartDate, dateFilter, statusFilter, caregiverFilter, clientFilter, sortOrder, search, listPage])
  const useInitialList = listPage === 0 && !listQuery.search && dateFilter === 'week' &&
    statusFilter === 'all' && caregiverFilter === 'all' && clientFilter === 'all' && sortOrder === 'oldest'
  const currentListResult = listResult?.view === visitView && listResult.query === listQuery && listResult.initialRows === allVisits &&
    listResult.retry === listRetry ? listResult : null
  const listLoading = serverPagedVisits && !useInitialList && !currentListResult
  const listError = serverPagedVisits && !useInitialList ? currentListResult?.error : null
  const listRows = serverPagedVisits && !useInitialList ? currentListResult?.data?.allVisits : allVisits
  const listTotal = useInitialList ? initialVisitTotal : currentListResult?.data?.totalCount
  const displayedListPage = useInitialList ? 0 : currentListResult?.data?.page ?? 0

  useEffect(() => {
    if (!serverPagedVisits || useInitialList || tabNavPending || selectedWeek !== calendarStartDate) return
    let cancelled = false
    const readPage = visitView === 'calendar' ? readVisitCalendarPageAction : readVisitListPageAction
    const timer = window.setTimeout(() => {
      void readPage(listQuery).then(result => {
        if (!cancelled) setListResult({ ...result, view: visitView, query: listQuery, initialRows: allVisits, retry: listRetry })
      }).catch(() => {
        if (!cancelled) setListResult({
          view: visitView, query: listQuery, initialRows: allVisits, retry: listRetry, data: null, error: 'Unable to load visits.',
        })
      })
    }, listQuery.search ? 300 : 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [allVisits, calendarStartDate, listQuery, listRetry, selectedWeek, serverPagedVisits, tabNavPending, useInitialList, visitView])

  useEffect(() => {
    setDetailVisit(current => current ? listRows?.find(visit => visit.id === current.id) ?? current : null)
  }, [listRows])

  const requestsSummary = useMemo(() => {
    if (requestsSubtab === 'assignment') {
      return {
        pending: pendingAssignmentCount,
        approved: assignmentApprovedTotal,
        declined: assignmentDeclinedTotal,
        pendingCaption: 'Pending assignment requests',
      }
    }
    return {
      pending: pendingUnassignmentCount,
      approved: unassignmentApprovedTotal,
      declined: unassignmentDeclinedTotal,
      pendingCaption: 'Pending unassignment requests',
    }
  }, [
    requestsSubtab,
    pendingAssignmentCount,
    pendingUnassignmentCount,
    assignmentApprovedTotal,
    assignmentDeclinedTotal,
    unassignmentApprovedTotal,
    unassignmentDeclinedTotal,
  ])

  const isRequestActionKey = (key: string) =>
    key.startsWith('approve:') ||
    key.startsWith('decline:') ||
    key.startsWith('approve-unassign:') ||
    key.startsWith('decline-unassign:')

  const runAction = async (key: string, fn: () => Promise<{ ok?: true; error?: string }>) => {
    setActionError(null)
    setPendingActionKey(key)
    let keepPendingForRefresh = false
    try {
      const result = await fn()
      if (result.error) {
        if (
          unassignmentVisibilityLogRef.current &&
          (key.startsWith('approve-unassign:') || key.startsWith('decline-unassign:'))
        ) {
          console.warn(
            `[UnassignmentRequest][${unassignmentVisibilityLogRef.current.action}] ${unassignmentVisibilityLogRef.current.requestId} failed: ${result.error}`
          )
          unassignmentVisibilityLogRef.current = null
        }
        setActionError(result.error)
        setPendingActionKey(null)
        return
      }
      router.refresh()
      if (isRequestActionKey(key)) {
        keepPendingForRefresh = true
        if (pendingRequestClearTimerRef.current) window.clearTimeout(pendingRequestClearTimerRef.current)
        // Keep loading state until refresh removes the request row (effect below). Fallback timeout avoids stuck UI.
        pendingRequestClearTimerRef.current = window.setTimeout(() => {
          setPendingActionKey((curr) => (curr === key ? null : curr))
          pendingRequestClearTimerRef.current = null
        }, 10000)
        return
      }
    } finally {
      if (!keepPendingForRefresh) setPendingActionKey(null)
    }
  }

  const clientOptions = useMemo(() => allClients, [allClients])
  const caregiverOptions = useMemo(() => allCaregivers, [allCaregivers])

  const filteredAllVisits = useMemo(() => {
    if (serverPagedVisits) return listRows ?? []
    const q = search.trim().toLowerCase()
    const rows = allVisits.filter((v) => {
      if (statusFilter !== 'all' && v.status !== statusFilter) return false
      if (!dateFilterMatch(v.date, dateFilter, calendarStartDate)) return false
      if (clientFilter !== 'all' && v.clientId !== clientFilter) return false
      if (caregiverFilter !== 'all' && (v.caregiverId ?? 'none') !== caregiverFilter) return false
      if (q) {
        // Match list + modal copy: visitTitle often duplicates type; rows emphasize ADL task names (adlTasks).
        const hay = `${v.visitTitle} ${v.typeLabel} ${v.adlTasks.join(' ')} ${v.clientName} ${v.caregiverName ?? ''} ${v.locationLabel} ${v.notes ?? ''}`
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
    return [...rows].sort((a, b) => {
      const av = `${a.date} ${a.timeLabel}`
      const bv = `${b.date} ${b.timeLabel}`
      return sortOrder === 'oldest' ? av.localeCompare(bv) : bv.localeCompare(av)
    })
  }, [serverPagedVisits, listRows, allVisits, search, statusFilter, dateFilter, clientFilter, caregiverFilter, sortOrder, calendarStartDate])

  const groupedVisits = useMemo(() => {
    const map = new Map<string, { label: string; visits: AllVisitCardDTO[] }>()
    for (const v of filteredAllVisits) {
      const item = map.get(v.date)
      if (item) item.visits.push(v)
      else map.set(v.date, { label: relativeDateHeader(v.date, v.dateLabel), visits: [v] })
    }
    return Array.from(map.entries()).map(([date, v]) => ({ date, ...v }))
  }, [filteredAllVisits])

  const calendarVisitCount = useMemo(() => {
    const endDate = addCalendarDays(calendarStartDate, 6)
    return filteredAllVisits.filter(visit => visit.date >= calendarStartDate && visit.date <= endDate).length
  }, [filteredAllVisits, calendarStartDate])
  const calendarMatchingCount = serverPagedVisits
    ? (useInitialList ? calendarVisitTotal : currentListResult?.data?.visitCount) ?? calendarVisitCount
    : calendarVisitCount

  const hasActiveFilters = useMemo(
    () =>
      search.trim() !== '' ||
      statusFilter !== 'all' ||
      dateFilter !== 'week' ||
      clientFilter !== 'all' ||
      caregiverFilter !== 'all' ||
      sortOrder !== 'oldest',
    [search, statusFilter, dateFilter, clientFilter, caregiverFilter, sortOrder]
  )

  const clearAllFilters = () => {
    setListPage(0)
    setSearch('')
    setStatusFilter('all')
    setDateFilter('week')
    setClientFilter('all')
    setCaregiverFilter('all')
    setSortOrder('oldest')
  }

  const handleApprove = (request: AssignmentRequestCardDTO) =>
    void runAction(`approve:${request.id}`, () => approveScheduleAssignmentRequestAction(request.id))
  const startUnassignmentVisibilityLog = (requestId: string, action: 'approve' | 'decline') => {
    unassignmentVisibilityLogRef.current = { requestId, action, refreshChecks: 0 }
    console.info(`[UnassignmentRequest][${action}] ${requestId} clicked. Tracking until removed from UI.`)
  }
  const handleApproveUnassign = (requestId: string) => {
    startUnassignmentVisibilityLog(requestId, 'approve')
    void runAction(`approve-unassign:${requestId}`, () => approveScheduleUnassignmentRequestAction(requestId))
  }
  const confirmDecline = (reason: string) => {
    if (!declineModal) return
    const { requestId, kind } = declineModal
    setDeclineModal(null)
    if (kind === 'unassignment') {
      startUnassignmentVisibilityLog(requestId, 'decline')
      void runAction(`decline-unassign:${requestId}`, () =>
        declineScheduleUnassignmentRequestAction(requestId, reason)
      )
    } else {
      void runAction(`decline:${requestId}`, () => declineScheduleAssignmentRequestAction(requestId, reason))
    }
  }
  const openAdvertiseModal = async (visit: AllVisitCardDTO) => {
    setActionError(null)
    setAdvertiseVisit(visit)
    setAdvertiseCandidates([])
    setLoadingAdvertiseCandidates(true)
    const result = await getCaregiverCandidatesForVisitAction(visit.id)
    if (result.error) setActionError(result.error)
    setAdvertiseCandidates(result.data ?? [])
    setLoadingAdvertiseCandidates(false)
  }
  const handleCancel = () => {
    if (!cancelVisit) return
    const id = cancelVisit.id
    const reason = cancelReason
    setCancelVisit(null)
    setCancelReason('')
    void runAction(`cancel:${id}`, () => markScheduleCancelledAction(id, reason))
  }

  const loadVisitEditor = async (visitId: string, requestId: number, requestedScope: ManagerVisitEditScope) => {
    setVisitEditLoading(true)
    try {
      const initial = await readManagerVisitEditAction(visitId)
      const result = requestedScope === 'time' && initial.data && !initial.data.visitTimezone
        ? await prepareManagerVisitTimeAction(visitId)
        : initial
      if (requestId !== correctionHistoryRequestRef.current) return
      if (result.data) {
        setVisitEditSnapshot(result.data)
      }
      if (result.error) {
        setVisitEditScope(null)
        toast.error(result.error)
      }
    } catch {
      if (requestId === correctionHistoryRequestRef.current) {
        setVisitEditScope(null)
        toast.error('Unable to load the visit editor. Please try again.')
      }
    } finally {
      if (requestId === correctionHistoryRequestRef.current) setVisitEditLoading(false)
    }
  }

  const openVisitDetails = (visit: AllVisitCardDTO) => {
    correctionHistoryRequestRef.current += 1
    setDetailVisit(visit)
    setVisitEditScope(null)
    setVisitEditSnapshot(null)
    setVisitEditLoading(false)
    setCorrectionHistory([])
    setCorrectionHistoryLoadedFor(null)
    setCorrectionHistoryLoading(false)
  }

  const loadCorrectionHistory = (visitId: string, force = false) => {
    if (!canCorrectVisits || correctionHistoryLoading || (!force && correctionHistoryLoadedFor === visitId)) return
    const requestId = correctionHistoryRequestRef.current
    setCorrectionHistoryLoading(true)
    void readVisitCorrectionHistoryAction(visitId).then(result => {
      if (requestId !== correctionHistoryRequestRef.current) return
      if (result.data) {
        setCorrectionHistory(result.data)
        setCorrectionHistoryLoadedFor(visitId)
      }
      if (result.error) toast.error(result.error)
      setCorrectionHistoryLoading(false)
    }).catch(() => {
      if (requestId === correctionHistoryRequestRef.current) setCorrectionHistoryLoading(false)
    })
  }

  const closeVisitDetails = useCallback(() => {
    correctionHistoryRequestRef.current += 1
    setDetailVisit(null)
    setVisitEditScope(null)
    setVisitEditSnapshot(null)
    setVisitEditLoading(false)
    setCorrectionHistory([])
    setCorrectionHistoryLoadedFor(null)
    setCorrectionHistoryLoading(false)
  }, [])

  const openScopedVisitEditor = (scope: ManagerVisitEditScope) => {
    if (!detailVisit || visitEditLoading) return
    setVisitEditScope(scope)
    if (scope === 'time' && visitEditSnapshot && !visitEditSnapshot.visitTimezone) {
      void loadVisitEditor(detailVisit.id, correctionHistoryRequestRef.current, scope)
    } else if (visitEditSnapshot) return
    else void loadVisitEditor(detailVisit.id, correctionHistoryRequestRef.current, scope)
  }

  const handleVisitDetailsTabChange = (tab: VisitDetailsTab) => {
    if (tab === 'history' && detailVisit) loadCorrectionHistory(detailVisit.id)
  }

  const requestActionBusy = (requestId: string, kind: 'assignment' | 'unassignment' = 'assignment') => {
    if (kind === 'unassignment') {
      return (
        pendingActionKey === `approve-unassign:${requestId}` || pendingActionKey === `decline-unassign:${requestId}`
      )
    }
    return pendingActionKey === `approve:${requestId}` || pendingActionKey === `decline:${requestId}`
  }
  const visibleResolved = useMemo(
    () =>
      resolved.filter((row) =>
        requestsSubtab === 'assignment' ? row.requestType === 'assignment' : row.requestType === 'unassignment'
      ),
    [resolved, requestsSubtab]
  )

  useEffect(() => {
    const tracking = unassignmentVisibilityLogRef.current
    if (!tracking) return

    const stillVisible = unassignmentItems.some((item) => item.requestId === tracking.requestId)
    if (!stillVisible) {
      console.info(
        `[UnassignmentRequest][${tracking.action}] ${tracking.requestId} removed from UI after ${tracking.refreshChecks} check(s).`
      )
      unassignmentVisibilityLogRef.current = null
      return
    }

    tracking.refreshChecks += 1
    console.info(
      `[UnassignmentRequest][${tracking.action}] ${tracking.requestId} still visible (check ${tracking.refreshChecks}).`
    )

    if (tracking.refreshChecks >= 6) {
      console.warn(
        `[UnassignmentRequest][${tracking.action}] ${tracking.requestId} still visible after multiple refresh checks.`
      )
      unassignmentVisibilityLogRef.current = null
      return
    }

    const timer = window.setTimeout(() => {
      const latest = unassignmentVisibilityLogRef.current
      if (!latest || latest.requestId !== tracking.requestId) return
      console.info(`[UnassignmentRequest][${latest.action}] requesting another refresh for ${latest.requestId}.`)
      router.refresh()
    }, 700)

    return () => window.clearTimeout(timer)
  }, [unassignmentItems, router])

  useEffect(() => {
    if (!pendingActionKey || !isRequestActionKey(pendingActionKey)) return
    let requestId = ''
    let stillVisible = false

    if (pendingActionKey.startsWith('approve-unassign:') || pendingActionKey.startsWith('decline-unassign:')) {
      requestId = pendingActionKey.split(':')[1] ?? ''
      stillVisible = unassignmentItems.some((item) => item.requestId === requestId)
    } else {
      requestId = pendingActionKey.split(':')[1] ?? ''
      stillVisible = visits.some((v) => v.requests.some((r) => r.id === requestId))
    }

    if (!stillVisible) {
      setPendingActionKey(null)
      if (pendingRequestClearTimerRef.current) {
        window.clearTimeout(pendingRequestClearTimerRef.current)
        pendingRequestClearTimerRef.current = null
      }
    }
  }, [pendingActionKey, unassignmentItems, visits])

  useEffect(() => {
    return () => {
      if (pendingRequestClearTimerRef.current) window.clearTimeout(pendingRequestClearTimerRef.current)
    }
  }, [])

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {actionError ? <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{actionError}</div> : null}

      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Visit Schedule</h1>
          <p className="text-sm text-gray-600 mt-1">View and manage client visits, caregiver assignments, and requests.</p>
        </div>
        <div className="inline-flex rounded-lg border border-gray-200 bg-gray-100/80 p-1 shadow-inner">
          <button
            type="button"
            onClick={() => goToVisitTab('all')}
            className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-md transition-all ${tab === 'all' ? 'bg-white text-gray-900 shadow' : 'text-gray-600 hover:text-gray-900'}`}
          >
            {tabNavPending && tabLoadingKey === 'all' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            All Visits
          </button>
          <button
            type="button"
            onClick={() => goToVisitTab('requests')}
            className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-md transition-all ${tab === 'requests' ? 'bg-white text-gray-900 shadow' : 'text-gray-600 hover:text-gray-900'}`}
          >
            {tabNavPending && tabLoadingKey === 'requests' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            Caregiver Requests
            {pendingCaregiverRequestTotal > 0 ? <span className="rounded-full bg-amber-100 text-amber-800 text-xs font-semibold px-2 py-0.5 min-w-[1.25rem] text-center">{pendingCaregiverRequestTotal}</span> : null}
          </button>
        </div>
      </div>

      {loadingMainTab ? (
        <p role="status" className="text-sm text-gray-600">{tab === 'all' ? 'Loading visits…' : 'Loading caregiver requests…'}</p>
      ) : loadError ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <p role="alert">{loadError}</p>
          <Button variant="secondary" size="sm" type="button" onClick={() => startTabNavTransition(() => router.refresh())} disabled={tabNavPending}>
            {tabNavPending ? 'Retrying…' : 'Retry'}
          </Button>
        </div>
      ) : tab === 'all' ? (
        <>
          {pendingCaregiverRequestTotal > 0 && <div className="rounded-xl border border-amber-100 bg-amber-50 px-4 py-3 text-sm text-amber-800 flex items-center justify-between gap-3">
            <span>
              {pendingCaregiverRequestTotal} caregiver request{pendingCaregiverRequestTotal === 1 ? '' : 's'} awaiting
              your review
            </span>
            <button type="button" onClick={() => goToVisitTab('requests')} className="text-amber-700 font-semibold hover:underline">Click to review</button>
          </div>}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" type="button" icon={ChevronLeft} iconOnly aria-label="Previous week" onClick={() => goToVisitWindow(addCalendarDays(calendarStartDate, -7), visitView)} />
              <span className="min-w-[155px] text-center text-sm font-semibold text-gray-800" aria-live="polite">{calendarRangeLabel(calendarStartDate)}</span>
              <Button variant="secondary" size="sm" type="button" icon={ChevronRight} iconOnly aria-label="Next week" onClick={() => goToVisitWindow(addCalendarDays(calendarStartDate, 7), visitView)} />
              <Button variant="secondary" size="sm" type="button" onClick={() => goToVisitWindow(todayPacificDate(), visitView)}>Today</Button>
            </div>
            <Tabs variant="pill" items={[{ key: 'calendar', label: 'Calendar' }, { key: 'list', label: 'List' }]}
              active={visitView} onChange={key => goToVisitWindow(calendarStartDate, key === 'list' ? 'list' : 'calendar')} />
          </div>

          <div className="bg-white border border-gray-200 rounded-xl p-3 flex flex-wrap gap-2 items-center">
            <div className="relative grow min-w-[220px]">
              <Search className="h-4 w-4 text-gray-400 absolute left-3 top-2.5" />
              <input value={search} maxLength={200} onChange={(e) => { setSearch(e.target.value); setListPage(0) }} aria-label="Search visits" placeholder="Search by client, caregiver, or visit title..." className="w-full rounded-lg border border-gray-200 pl-9 pr-3 py-2 text-sm" />
            </div>
            <select value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setListPage(0) }} aria-label="Visit status" className="rounded-lg border border-gray-200 px-3 py-2 text-sm">
              <option value="all">All Statuses</option>
              <option value="scheduled">Scheduled</option>
              <option value="in_progress">In Progress</option>
              <option value="completed">Completed</option>
              <option value="missed">Missed</option>
              <option value="cancelled">Cancelled</option>
              <option value="on_hold">On Hold</option>
              <option value="unassigned">Unassigned</option>
            </select>
            <select value={dateFilter} onChange={(e) => { setDateFilter(e.target.value); setListPage(0) }} aria-label="Visit dates" className="rounded-lg border border-gray-200 px-3 py-2 text-sm">
              <option value="week">Selected Week</option>
              <option value="all">All Dates</option>
              <option value="today">Today</option>
              <option value="past">Past Visits</option>
              <option value="upcoming">Upcoming</option>
              <option value="next7">Next 7 Days</option>
            </select>
            <select value={clientFilter} onChange={(e) => { setClientFilter(e.target.value); setListPage(0) }} aria-label="Filter by client" className="rounded-lg border border-gray-200 px-3 py-2 text-sm">
              <option value="all">Client</option>
              {clientOptions.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
            <select value={caregiverFilter} onChange={(e) => { setCaregiverFilter(e.target.value); setListPage(0) }} aria-label="Filter by caregiver" className="rounded-lg border border-gray-200 px-3 py-2 text-sm">
              <option value="all">Caregiver</option>
              <option value="none">No caregiver assigned</option>
              {caregiverOptions.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
            <select value={sortOrder} onChange={(e) => { setSortOrder(e.target.value as 'oldest' | 'newest'); setListPage(0) }} aria-label="Visit sort order" className="rounded-lg border border-gray-200 px-3 py-2 text-sm ml-auto">
              <option value="oldest">Oldest first</option>
              <option value="newest">Newest first</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-gray-600" role={loadingWindow || listLoading ? 'status' : undefined}>
              {loadingWindow || listLoading ? 'Loading visits…' : visitView === 'calendar'
                ? `${calendarMatchingCount} visit${calendarMatchingCount === 1 ? '' : 's'} this week`
                : serverPagedVisits ? null : `Showing ${filteredAllVisits.length} of ${allVisits.length} visits`}
            </p>
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={clearAllFilters}
                className="text-sm font-medium text-blue-700 border border-blue-200 bg-blue-50 hover:bg-blue-100 rounded-lg px-3 py-1.5 transition-colors"
              >
                Clear filters
              </button>
            ) : null}
          </div>

          {loadingWindow || listLoading ? null : listError ? (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              <p role="alert">{listError}</p>
              <Button variant="secondary" size="sm" type="button" onClick={() => setListRetry(value => value + 1)}>Retry</Button>
            </div>
          ) : visitView === 'calendar' ? (
            <>
              <VisitWeeklyCalendar key={`${calendarStartDate}:${displayedListPage}`} visits={filteredAllVisits}
                startDate={calendarStartDate} onOpenVisit={openVisitDetails} />
              {serverPagedVisits && listTotal !== undefined && listTotal > VISIT_CALENDAR_PAGE_SIZE && (
                <TablePagination page={displayedListPage} pageSize={VISIT_CALENDAR_PAGE_SIZE} totalCount={listTotal}
                  onPageChange={setListPage} entityLabel="clients" />
              )}
            </>
          ) : (
          <div className="space-y-6">
            {groupedVisits.map((group) => {
              const unassignedCount = group.visits.filter((v) => v.status === 'unassigned').length
              return (
                <div key={group.date} className="space-y-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-gray-800">
                    <span>{group.label}</span>
                    <span className="text-gray-500 font-medium">{group.visits.length} visit{group.visits.length > 1 ? 's' : ''}</span>
                    {unassignedCount > 0 ? <span className="text-xs text-red-700 bg-red-100 border border-red-200 rounded-full px-2 py-0.5">{unassignedCount} unassigned</span> : null}
                  </div>
                  {group.visits.map((visit) => {
                    const presentation = visitListStatus(visit.status, visit.statusLabel)
                    return (
                      <div key={visit.id} className={`flex min-h-20 items-stretch rounded-lg border border-gray-200 border-l-4 bg-white shadow-sm transition-colors hover:bg-slate-50 ${presentation.border}`}>
                        <button type="button" onClick={() => openVisitDetails(visit)}
                          aria-label={`View visit details for ${visit.clientName}, ${visit.dateLabel}, ${formatVisitTimeRangeLabel(visit.timeLabel)}`}
                          className="grid min-w-0 flex-1 cursor-pointer grid-cols-[5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 rounded-l-lg px-3 py-2.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600 lg:grid-cols-[6rem_minmax(11rem,1.6fr)_minmax(8rem,1fr)_minmax(8rem,0.85fr)] lg:gap-x-4">
                          <span className="row-span-3 self-start pt-0.5 leading-tight lg:row-span-1 lg:self-center lg:pt-0">
                            <span className="block text-sm font-semibold text-gray-900">{formatVisitTime(visit.timeLabel.split(' - ')[0]) || 'Time not set'}</span>
                            <span className="block text-xs text-gray-500">{formatVisitTime(visit.timeLabel.split(' - ')[1]) ? `to ${formatVisitTime(visit.timeLabel.split(' - ')[1])}` : ''}</span>
                          </span>
                          <span className="min-w-0 self-end lg:self-center">
                            <span className="block truncate text-sm font-semibold text-gray-950">{visit.clientName}</span>
                            <span className="block truncate text-xs text-gray-600" title={visit.adlTasks.join(', ')}>{visit.adlTasks.length ? visit.adlTasks.join(', ') : 'No care tasks listed'}</span>
                            {visit.shiftOffer ? <span className="block truncate text-xs text-gray-500">Shift offer: {visit.shiftOffer.notifiedCount} notified · {visit.shiftOffer.interestedCount} interested · {visit.shiftOffer.declinedCount} declined</span> : null}
                          </span>
                          <span className="col-start-2 inline-flex min-w-0 items-center gap-1.5 text-xs text-gray-600 lg:col-start-3" title={visit.locationLabel}>
                            <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden /><span className="truncate">{visit.locationLabel}</span>
                          </span>
                          <span className="col-start-2 min-w-0 space-y-0.5 lg:col-start-4">
                            <span className={`flex items-center gap-1.5 text-xs font-medium ${presentation.text}`}><span className={`h-1.5 w-1.5 shrink-0 rounded-full ${presentation.dot}`} aria-hidden />{presentation.label}{visit.correctionCount > 0 ? <span className="font-normal text-gray-500">· Corrected</span> : null}</span>
                            <span className={`flex items-center gap-1.5 truncate text-xs ${visit.caregiverName ? 'text-gray-600' : 'text-amber-700'}`}><User className="h-3.5 w-3.5 shrink-0" aria-hidden />{visit.caregiverName ?? 'Unassigned'}</span>
                          </span>
                        </button>
                      </div>
                    )
                  })}
                </div>
              )
            })}
            {groupedVisits.length === 0 ? <div className="rounded-xl border border-gray-200 bg-white p-10 text-center text-gray-500">No visits found for current filters.</div> : null}
            {serverPagedVisits && listTotal !== undefined && listTotal > 0 && (
              <TablePagination page={displayedListPage} pageSize={VISIT_LIST_PAGE_SIZE} totalCount={listTotal}
                onPageChange={setListPage} entityLabel="visits" />
            )}
          </div>
          )}
        </>
      ) : (
        <>
          <div className="inline-flex rounded-lg border border-gray-200 bg-gray-100/80 p-1 shadow-inner mb-2">
            <button
              type="button"
              onClick={() => goToRequestsSubtab('assignment')}
              aria-pressed={requestsSubtab === 'assignment'}
              className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-md transition-all ${requestsSubtab === 'assignment' ? 'bg-white text-gray-900 shadow' : 'text-gray-600 hover:text-gray-900'}`}
            >
              {tabNavPending && tabLoadingKey === 'assignment' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              Assignment Requests
              {pendingAssignmentCount > 0 ? (
                <span className="rounded-full bg-amber-100 text-amber-800 text-xs font-semibold px-2 py-0.5 min-w-[1.25rem] text-center">
                  {pendingAssignmentCount}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              onClick={() => goToRequestsSubtab('unassignment')}
              aria-pressed={requestsSubtab === 'unassignment'}
              className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-md transition-all ${requestsSubtab === 'unassignment' ? 'bg-white text-gray-900 shadow' : 'text-gray-600 hover:text-gray-900'}`}
            >
              {tabNavPending && tabLoadingKey === 'unassignment' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              Unassignment Requests
              {pendingUnassignmentCount > 0 ? (
                <span className="rounded-full bg-amber-100 text-amber-800 text-xs font-semibold px-2 py-0.5 min-w-[1.25rem] text-center">
                  {pendingUnassignmentCount}
                </span>
              ) : null}
            </button>
          </div>

          {loadingRequestQueue ? <p role="status" className="text-sm text-gray-600">Loading caregiver requests…</p> : <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
            <div className="rounded-xl border border-amber-100 bg-amber-50/80 p-4 flex items-center gap-4 shadow-sm">
              <div className="rounded-full bg-amber-100 p-3 text-amber-700">
                <Bell className="h-6 w-6" aria-hidden />
              </div>
              <div>
                <div className="text-2xl font-bold text-gray-900">{requestsSummary.pending}</div>
                <div className="text-sm text-gray-600">{requestsSummary.pendingCaption}</div>
              </div>
            </div>
            <div className="rounded-xl border border-emerald-100 bg-emerald-50/80 p-4 flex items-center gap-4 shadow-sm">
              <div className="rounded-full bg-emerald-100 p-3 text-emerald-700">
                <CheckCircle2 className="h-6 w-6" aria-hidden />
              </div>
              <div>
                <div className="text-2xl font-bold text-gray-900">{requestsSummary.approved}</div>
                <div className="text-sm text-gray-600">Approved</div>
              </div>
            </div>
            <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 flex items-center gap-4 shadow-sm">
              <div className="rounded-full bg-gray-200 p-3 text-gray-600">
                <ThumbsDown className="h-6 w-6" aria-hidden />
              </div>
              <div>
                <div className="text-2xl font-bold text-gray-900">{requestsSummary.declined}</div>
                <div className="text-sm text-gray-600">Declined</div>
              </div>
            </div>
          </div>

          <div>
            {requestsSubtab === 'unassignment' ? (
              <>
                <div className="flex items-center gap-2 mb-3">
                  <h2 className="text-lg font-semibold text-gray-900">Unassignment Requests</h2>
                  {pendingUnassignmentCount > 0 ? (
                    <span className="text-xs font-medium text-amber-800 bg-amber-100 px-2 py-0.5 rounded-full">
                      {pendingUnassignmentCount} awaiting review
                    </span>
                  ) : null}
                </div>
                {unassignmentItems.length === 0 ? (
                  <div className="rounded-xl border border-gray-200 bg-white p-10 text-center text-gray-500">
                    No pending unassignment requests.
                  </div>
                ) : (
                  <div className="space-y-4">
                    {unassignmentItems.map((item) => (
                      <div
                        key={item.requestId}
                        className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden border-l-4 border-l-amber-300 p-4 sm:p-5"
                      >
                        <div className="flex flex-col lg:flex-row gap-4">
                          <div className="flex-1 min-w-0 space-y-2">
                            <h3 className="text-lg font-bold text-blue-900">{item.visitTitle}</h3>
                            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-gray-700">
                              <span className="inline-flex items-center gap-1.5">
                                <User className="h-4 w-4 text-gray-400 shrink-0" aria-hidden />
                                {item.clientName}
                              </span>
                              <span className="inline-flex items-center gap-1.5">
                                <CalendarDays className="h-4 w-4 text-gray-400 shrink-0" aria-hidden />
                                {item.dateLabel}
                              </span>
                              <span className="inline-flex items-center gap-1.5">
                                <Clock className="h-4 w-4 text-gray-400 shrink-0" aria-hidden />
                                {formatVisitTimeRangeLabel(item.timeLabel)}
                              </span>
                              <span className="inline-flex items-center gap-1.5">
                                <MapPin className="h-4 w-4 text-gray-400 shrink-0" aria-hidden />
                                {item.locationLabel}
                              </span>
                            </div>
                            <div className="pt-1">
                              <span className="font-semibold text-gray-900">{item.caregiverName}</span>
                              <span className="text-sm text-gray-600"> — {item.caregiverTitle}</span>
                            </div>
                            <p className="text-xs text-gray-400">Requested {item.requestedAtLabel}</p>
                          </div>
                          <div className="flex lg:flex-col gap-2 shrink-0 lg:items-stretch">
                            <button
                              type="button"
                              disabled={requestActionBusy(item.requestId, 'unassignment')}
                              onClick={() => handleApproveUnassign(item.requestId)}
                              className="inline-flex flex-1 lg:flex-none items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                            >
                              {pendingActionKey === `approve-unassign:${item.requestId}` ? (
                                <>
                                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                                  Approving...
                                </>
                              ) : (
                                <>
                                  <ThumbsUp className="h-4 w-4" aria-hidden />
                                  Approve Unassign
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={requestActionBusy(item.requestId, 'unassignment')}
                              onClick={() =>
                                setDeclineModal({
                                  requestId: item.requestId,
                                  caregiverName: item.caregiverName,
                                  clientName: item.clientName,
                                  kind: 'unassignment',
                                })
                              }
                              className="inline-flex flex-1 lg:flex-none items-center justify-center gap-2 rounded-lg border-2 border-red-300 bg-white px-4 py-2.5 text-sm font-semibold text-red-600 hover:bg-red-50 disabled:opacity-60"
                            >
                              {pendingActionKey === `decline-unassign:${item.requestId}` ? (
                                <>
                                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                                  Declining...
                                </>
                              ) : (
                                <>
                                  <ThumbsDown className="h-4 w-4" aria-hidden />
                                  Decline
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="flex items-center gap-2 mb-3">
                  <h2 className="text-lg font-semibold text-gray-900">Assignment Requests</h2>
                  {pendingAssignmentCount > 0 ? (
                    <span className="text-xs font-medium text-amber-800 bg-amber-100 px-2 py-0.5 rounded-full">
                      {pendingAssignmentCount} awaiting review
                    </span>
                  ) : null}
                </div>
                {visits.length === 0 ? (
                  <div className="rounded-xl border border-gray-200 bg-white p-10 text-center text-gray-500">
                    No pending assignment requests.
                  </div>
                ) : (
              <div className="space-y-6">
                {visits.map((visit) => (
                  <div key={visit.id} className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden border-l-4 border-l-amber-300">
                    <div className="bg-amber-50/60 px-4 py-4 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 border-b border-amber-100/80">
                      <div>
                        <h3 className="text-lg font-bold text-blue-900">{visit.visitTitle}</h3>
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-gray-700">
                          <span className="inline-flex items-center gap-1.5"><User className="h-4 w-4 text-gray-400 shrink-0" aria-hidden />{visit.clientName}</span>
                          <span className="inline-flex items-center gap-1.5"><CalendarDays className="h-4 w-4 text-gray-400 shrink-0" aria-hidden />{visit.dateLabel}</span>
                          <span className="inline-flex items-center gap-1.5"><Clock className="h-4 w-4 text-gray-400 shrink-0" aria-hidden />{formatVisitTimeRangeLabel(visit.timeLabel)}</span>
                          <span className="inline-flex items-center gap-1.5"><MapPin className="h-4 w-4 text-gray-400 shrink-0" aria-hidden />{visit.locationLabel}</span>
                        </div>
                      </div>
                      <span className="shrink-0 rounded-full bg-orange-100 text-orange-800 text-xs font-semibold px-3 py-1">
                        {visit.requests.length < visit.requestTotal
                          ? `${visit.requests.length} of ${visit.requestTotal} requests on this page`
                          : `${visit.requests.length} caregiver${visit.requests.length === 1 ? '' : 's'} requested`}
                      </span>
                    </div>
                    <div className="divide-y divide-gray-100">
                      {visit.requests.map((req, index) => {
                        const rank = index + 1
                        const completeGroup = visit.requests.length >= visit.requestTotal
                        const isBest = completeGroup && rank === 1 && visit.requests.length > 1
                        return (
                          <div key={req.id} className="p-4 sm:p-5">
                            <div className="flex flex-col lg:flex-row gap-4">
                              <div className="flex gap-3 flex-1 min-w-0">
                                {completeGroup && <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-bold ${rank === 1 ? 'bg-amber-200 text-amber-900' : 'bg-gray-200 text-gray-700'}`}>#{rank}</div>}
                                <div className="min-w-0 flex-1 space-y-3">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-bold text-gray-900">{req.caregiverName}</span>
                                    <span className="text-sm text-gray-600">{req.caregiverTitle}</span>
                                    {isBest ? <span className="text-xs font-semibold text-emerald-700 border border-emerald-300 rounded-full px-2 py-0.5">Best Match</span> : null}
                                  </div>
                                  <div className="grid sm:grid-cols-1 gap-3 max-w-md">
                                    <ProgressRow label="Overall Score" value={req.overallPercent} barClass="bg-blue-500" />
                                    <ProgressRow label="Skill Match" value={req.skillMatchPercent} barClass="bg-violet-500" />
                                    <ProgressRow label="Proximity" value={req.proximityPercent} barClass="bg-emerald-500" />
                                  </div>
                                  {req.matchedSkills.length > 0 ? <div className="flex flex-wrap gap-2">{req.matchedSkills.map((sk) => <span key={sk} className="inline-flex items-center gap-1 text-xs font-medium text-emerald-800 border border-emerald-300 bg-emerald-50 rounded-md px-2 py-0.5"><CheckCircle2 className="h-3 w-3" aria-hidden /> {sk}</span>)}</div> : null}
                                  <p className="text-xs text-gray-600 inline-flex items-center gap-1"><MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden />{formatDistance(req.distanceMiles)} away - {req.cityLabel}</p>
                                  {req.note ? <div className="rounded-lg bg-sky-50 border border-sky-100 px-3 py-2 text-sm text-sky-950"><span className="font-medium text-sky-900">Note: </span>{req.note}</div> : null}
                                  <p className="text-xs text-gray-400">Requested {req.requestedAtLabel}</p>
                                </div>
                              </div>
                              <div className="flex lg:flex-col gap-2 shrink-0 lg:items-stretch">
                                <button
                                  type="button"
                                  disabled={requestActionBusy(req.id)}
                                  onClick={() => handleApprove(req)}
                                  className="inline-flex flex-1 lg:flex-none items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                                >
                                  {pendingActionKey === `approve:${req.id}` ? (
                                    <>
                                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                                      Approving...
                                    </>
                                  ) : (
                                    <>
                                      <ThumbsUp className="h-4 w-4" aria-hidden />
                                      Approve & Assign
                                    </>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  disabled={requestActionBusy(req.id)}
                                  onClick={() =>
                                    setDeclineModal({
                                      requestId: req.id,
                                      caregiverName: req.caregiverName,
                                      clientName: visit.clientName,
                                      kind: 'assignment',
                                    })
                                  }
                                  className="inline-flex flex-1 lg:flex-none items-center justify-center gap-2 rounded-lg border-2 border-red-300 bg-white px-4 py-2.5 text-sm font-semibold text-red-600 hover:bg-red-50 disabled:opacity-60"
                                >
                                  {pendingActionKey === `decline:${req.id}` ? (
                                    <>
                                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                                      Declining...
                                    </>
                                  ) : (
                                    <>
                                      <ThumbsDown className="h-4 w-4" aria-hidden />
                                      Decline
                                    </>
                                  )}
                                </button>
                              </div>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>
                )}
              </>
            )}
          </div>
          {requestPage !== undefined && requestsSummary.pending > CAREGIVER_REQUEST_PAGE_SIZE && (
            <TablePagination page={requestPage} pageSize={CAREGIVER_REQUEST_PAGE_SIZE} totalCount={requestsSummary.pending}
              onPageChange={page => goToRequestsSubtab(requestsSubtab, page)} entityLabel="pending requests" />
          )}
          {visibleResolved.length > 0 ? (
            <div className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden">
              <div className="flex items-center gap-2 px-4 py-3 border-b border-gray-100 bg-gray-50/80"><RefreshCw className="h-4 w-4 text-gray-500" aria-hidden /><h2 className="text-sm font-semibold text-gray-800">Recently Resolved</h2></div>
              <ul className="divide-y divide-gray-100">
                {visibleResolved.map((row) => (
                  <li key={row.id} className="flex flex-col sm:flex-row sm:items-center gap-2 px-4 py-3 text-sm">
                    <div className="flex items-start gap-3 flex-1 min-w-0">{row.kind === 'approved' ? <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" aria-hidden /> : <XCircle className="h-5 w-5 text-gray-400 shrink-0 mt-0.5" aria-hidden />}<div className="min-w-0"><span className="font-medium text-gray-900">{row.caregiverName}</span><span className="text-gray-600"> — {row.visitTitle} — {row.clientName} — {row.visitDateLabel}</span></div></div>
                    <div className="flex items-center gap-2 sm:shrink-0 pl-8 sm:pl-0"><span className={`text-xs font-semibold rounded-full px-2 py-0.5 ${row.kind === 'approved' ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-200 text-gray-700'}`}>{row.kind === 'approved' ? 'Approved' : 'Declined'}</span><span className="text-xs text-gray-500">{row.resolvedAtLabel}</span></div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          </>}
        </>
      )}

      <DeclineAssignmentModal
        isOpen={!!declineModal}
        onClose={() => setDeclineModal(null)}
        caregiverName={declineModal?.caregiverName ?? ''}
        clientName={declineModal?.clientName ?? ''}
        onConfirm={confirmDecline}
        variant={declineModal?.kind === 'unassignment' ? 'unassignment' : 'assignment'}
      />

      <VisitDetailsDrawer isOpen={!!detailVisit} onClose={closeVisitDetails} visit={detailVisit}
        canCancelVisit={!!canCorrectVisits && !!detailVisit && ['scheduled', 'unassigned', 'on_hold'].includes(detailVisit.status)}
        onCancelVisit={() => { if (detailVisit) setCancelVisit(detailVisit) }}
        canAdvertiseVisit={!!canCorrectVisits && !!detailVisit && !detailVisit.caregiverId && ['scheduled', 'unassigned'].includes(detailVisit.status)}
        onAdvertiseVisit={() => { if (detailVisit) void openAdvertiseModal(detailVisit) }}
        actionDialogOpen={!!(advertiseVisit || cancelVisit || (visitEditScope && visitEditSnapshot))}>
        {detailVisit ? <VisitDetailsPanel
          key={detailVisit.id}
          visit={detailVisit}
          canManageNotes={canManageNotes}
          agencyId={agencyId}
          canSeeHistory={canCorrectVisits}
          correctionHistory={correctionHistory}
          correctionHistoryLoading={correctionHistoryLoading}
          operationalSnapshot={visitEditSnapshot}
          canEdit={!!canCorrectVisits}
          editLoadingScope={visitEditLoading ? visitEditScope : null}
          onTabChange={handleVisitDetailsTabChange}
          onEditStatus={() => openScopedVisitEditor('status')}
          onEditCaregiver={() => openScopedVisitEditor('caregiver')}
          onEditSchedule={() => openScopedVisitEditor('schedule')}
          onEditLocation={() => openScopedVisitEditor('location')}
          onEditTime={() => openScopedVisitEditor('time')}
        /> : null}
      </VisitDetailsDrawer>

      {detailVisit && visitEditSnapshot ? <ManagerVisitScopedEditModal
        scope={visitEditScope}
        snapshot={visitEditSnapshot}
        clientId={detailVisit.clientId}
        requiredSkills={detailVisit.clientRequiredSkills}
        preferredSkills={detailVisit.clientPreferredSkills}
        onClose={() => setVisitEditScope(null)}
        onSubmit={updateManagerVisitAction}
        onSaved={() => {
          setVisitEditScope(null)
          router.refresh()
          void readManagerVisitEditAction(detailVisit.id).then(result => {
            if (result.data) setVisitEditSnapshot(result.data)
          })
          if (correctionHistoryLoadedFor === detailVisit.id) {
            setCorrectionHistoryLoadedFor(null)
            loadCorrectionHistory(detailVisit.id, true)
          }
        }}
      /> : null}

      <VisitShiftOfferModal
        visit={advertiseVisit}
        candidates={advertiseCandidates}
        isLoadingCandidates={loadingAdvertiseCandidates}
        onClose={() => {
          if (loadingAdvertiseCandidates) return
          setAdvertiseVisit(null)
          setAdvertiseCandidates([])
        }}
        onPublished={message => {
          setAdvertiseVisit(null)
          setAdvertiseCandidates([])
          toast.success(message)
          router.refresh()
        }}
      />

      <Modal isOpen={!!cancelVisit} onClose={() => { setCancelVisit(null); setCancelReason('') }} title="Cancel Visit" size="md">
        {cancelVisit ? (
          <div className="space-y-4">
            <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              <div className="font-semibold">{cancelVisit.clientName}</div>
              <div>{cancelVisit.visitTitle}</div>
              <div>{cancelVisit.dateLabel}, {formatVisitTimeRangeLabel(cancelVisit.timeLabel)}</div>
              <div>Caregiver: {cancelVisit.caregiverName ?? 'Unassigned'}</div>
            </div>
            <div>
              <label className="text-sm font-medium text-gray-700">Reason <span className="text-red-500">*</span></label>
              <textarea value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="e.g. Client request, scheduling conflict, duplicate booking..." rows={4} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
            </div>
            <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">Cancellation will be logged with your name, timestamp, and reason. The visit will be locked and no further assignments can be made.</div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => { setCancelVisit(null); setCancelReason('') }} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium">Back</button>
              <button
                type="button"
                disabled={cancelReason.trim().length < 10 || pendingActionKey === `cancel:${cancelVisit.id}`}
                onClick={handleCancel}
                className="rounded-lg bg-rose-600 text-white px-4 py-2 text-sm font-medium hover:bg-rose-700 disabled:opacity-60"
              >
                Confirm Cancellation
              </button>
            </div>
          </div>
        ) : null}
      </Modal>

    </div>
  )
}
