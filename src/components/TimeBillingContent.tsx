'use client'

import { useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { CalendarDays, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Pencil, SlidersHorizontal } from 'lucide-react'
import type { TimeBillingFilterOptions, TimeBillingPageData, TimeBillingRow } from '@/lib/time-billing-dashboard'
import { TIME_BILLING_PAGE_SIZE, type TimeBillingStatus } from '@/lib/schemas/time-billing'
import { approveTimeBillingRowAction, readTimeBillingFilterOptionsAction, readTimeBillingPageAction, voidTimeBillingRowAction } from '@/app/actions/time-billing'
import Tabs from '@/components/ui/Tabs'
import StatusBadge from '@/components/ui/StatusBadge'
import SearchInput from '@/components/ui/SearchInput'
import Button from '@/components/ui/PrimaryButton'
import TablePagination from '@/components/ui/TablePagination'
import VisitLocationExceptionDetails from '@/components/VisitLocationExceptionDetails'
import VisitApprovalDetailsModal from '@/components/VisitApprovalDetailsModal'
import { formatVisitTimeRangeLabel } from '@/lib/visit-time-display'

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

type Props = {
  initialPage: TimeBillingPageData | null
  loadError?: string
  selectedMonth: number
  selectedYear: number
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

function toLabel(status: TimeBillingStatus): string {
  if (status === 'approved') return 'Approved'
  if (status === 'voided') return 'Voided'
  return 'Pending'
}

/** Short label for approved/voided table so the column stays narrow. */
function noteCellLabel(note: string | null | undefined): string {
  if (note == null || String(note).trim() === '') return '-'
  const s = String(note)
  if (s.length <= 10) return s
  return `${s.slice(0, 10)}…`
}

export default function TimeBillingContent({ initialPage, loadError, selectedMonth, selectedYear }: Props) {
  const router = useRouter()
  const [activeTab, setActiveTab] = useState<TimeBillingStatus>('pending')
  const [page, setPage] = useState(0)
  const [pageRetry, setPageRetry] = useState(0)
  const [filterRetry, setFilterRetry] = useState(0)
  const [periodPending, startPeriodTransition] = useTransition()

  const navigatePeriod = (direction: -1 | 1) => {
    let m = selectedMonth + direction
    let y = selectedYear
    if (m < 1)  { m = 12; y-- }
    if (m > 12) { m = 1;  y++ }
    setError(null)
    startPeriodTransition(() => router.push(`?month=${m}&year=${y}`))
  }

  const isCurrentMonth = (() => {
    const now = new Date()
    return selectedMonth === now.getMonth() + 1 && selectedYear === now.getFullYear()
  })()
  const [pendingEdits, setPendingEdits] = useState<
    Record<
      string,
      { actualHours: string; billableHours: string; note: string; serviceType: 'non_skilled' | 'skilled'; mileageMiles?: string }
    >
  >({})
  const [actualHoursEditingId, setActualHoursEditingId] = useState<string | null>(null)
  const [billableHoursEditingId, setBillableHoursEditingId] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [approvalDetails, setApprovalDetails] = useState<{row: TimeBillingRow; kind: 'caregiver' | 'client'} | null>(null)
  const detailsTrigger = useRef<HTMLButtonElement | null>(null)
  const closeApprovalDetails = () => {
    setApprovalDetails(null)
    detailsTrigger.current?.focus()
  }
  const [query, setQuery] = useState('')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [filterCaregiverId, setFilterCaregiverId] = useState<string>('all')
  const [filterClientId, setFilterClientId] = useState<string>('all')
  const [filterDateFrom, setFilterDateFrom] = useState('')
  const [filterDateTo, setFilterDateTo] = useState('')

  const hasStructuralFilters =
    filterCaregiverId !== 'all' || filterClientId !== 'all' || filterDateFrom !== '' || filterDateTo !== ''
  const period = useMemo(() => ({ month: selectedMonth, year: selectedYear }), [selectedMonth, selectedYear])
  const request = useMemo(() => ({
    ...period, page, status: activeTab, search: query.trim(), caregiver: filterCaregiverId,
    client: filterClientId, dateFrom: filterDateFrom, dateTo: filterDateTo,
  }), [period, page, activeTab, query, filterCaregiverId, filterClientId, filterDateFrom, filterDateTo])
  const totalsKey = JSON.stringify([period, request.search, request.caregiver, request.client, request.dateFrom, request.dateTo])
  const fromServer = page === 0 && activeTab === 'pending' && !request.search && !hasStructuralFilters
  const [pageResult, setPageResult] = useState<{
    request: typeof request; initialPage: Props['initialPage']; retry: number; totalsKey: string
    data: TimeBillingPageData | null; error: string | null
  } | null>(null)
  const [filterResult, setFilterResult] = useState<{
    period: typeof period; retry: number; data: TimeBillingFilterOptions | null; error: string | null
  } | null>(null)
  const currentResult = pageResult?.request === request && pageResult.initialPage === initialPage &&
    pageResult.retry === pageRetry ? pageResult : null
  const dashboard = fromServer ? initialPage : currentResult?.data
  const totals = !periodPending
    ? dashboard ?? (pageResult?.totalsKey === totalsKey && pageResult.initialPage === initialPage ? pageResult.data : null)
      ?? (!request.search && !hasStructuralFilters ? initialPage : null)
    : null
  const pageLoading = periodPending || (!fromServer && !currentResult)
  const readError = fromServer ? loadError : currentResult?.error
  const currentOptions = filterResult?.period === period && filterResult.retry === filterRetry ? filterResult : null
  const counts = totals?.counts
  const list = !pageLoading ? dashboard?.rows ?? [] : []

  useEffect(() => { setPage(0) }, [period])

  useEffect(() => {
    if (fromServer || periodPending) return
    let cancelled = false
    const timer = window.setTimeout(async () => {
      try {
        const response = await readTimeBillingPageAction(request)
        if (!cancelled) setPageResult({ ...response, request, initialPage, retry: pageRetry, totalsKey })
      } catch {
        if (!cancelled) setPageResult({
          request, initialPage, retry: pageRetry, totalsKey, data: null, error: 'Unable to load time and billing.',
        })
      }
    }, request.search ? 300 : 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [fromServer, initialPage, pageRetry, periodPending, request, totalsKey])

  useEffect(() => {
    if (!filtersOpen || periodPending || currentOptions) return
    let cancelled = false
    void readTimeBillingFilterOptionsAction(period).then(response => {
      if (!cancelled) setFilterResult({ ...response, period, retry: filterRetry })
    }).catch(() => {
      if (!cancelled) setFilterResult({ period, retry: filterRetry, data: null, error: 'Unable to load filters.' })
    })
    return () => { cancelled = true }
  }, [currentOptions, filterRetry, filtersOpen, period, periodPending])

  const clearStructuralFilters = () => {
    setPage(0)
    setFilterCaregiverId('all')
    setFilterClientId('all')
    setFilterDateFrom('')
    setFilterDateTo('')
  }

  const goToPage = (next: number) => {
    setActualHoursEditingId(null)
    setBillableHoursEditingId(null)
    setPage(next)
  }

  const getEdit = (row: TimeBillingRow) =>
    pendingEdits[row.id] ?? {
      actualHours: String(row.actualHours ?? 0),
      billableHours: String(row.billableHours ?? 0),
      note: row.note ?? '',
      serviceType: row.serviceType,
    }

  const pendingPayload = (row: TimeBillingRow) => {
    const edit = getEdit(row)
    return {
      scheduledVisitId: row.scheduledVisitId,
      actualHours: Number(edit.actualHours),
      billableHours: Number(edit.billableHours),
      note: edit.note,
      serviceType: edit.serviceType,
    }
  }

  const hoursEditedForRow = (row: TimeBillingRow): boolean => {
    const edit = getEdit(row)
    const rowActual = round2(Number(row.actualHours ?? 0))
    const rowBillable = round2(Number(row.billableHours ?? 0))
    const editedActual = round2(Number(edit.actualHours))
    const editedBillable = round2(Number(edit.billableHours))
    if (!Number.isFinite(editedActual) || !Number.isFinite(editedBillable)) return false
    return rowActual !== editedActual || rowBillable !== editedBillable
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold text-gray-900">Hours Approval</h1>
          <p className="text-sm text-gray-600 mt-1">
            Review completed visits, confirm hours and service type, then approve for payroll.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => navigatePeriod(-1)}
            disabled={periodPending || selectedYear === 1900 && selectedMonth === 1}
            className="p-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-600 transition-colors"
            aria-label="Previous month"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <div className="text-sm font-medium text-gray-900 min-w-[120px] text-center">
            {MONTH_NAMES[selectedMonth - 1]} {selectedYear}
          </div>
          <button
            type="button"
            onClick={() => navigatePeriod(1)}
            disabled={isCurrentMonth || periodPending || selectedYear === 9999 && selectedMonth === 12}
            className="p-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-600 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            aria-label="Next month"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border bg-white p-4">
          <div className="text-2xl font-bold">{counts?.pending ?? '—'}</div>
          <div className="text-xs text-gray-500">Awaiting Approval</div>
        </div>
        <div className="rounded-xl border bg-white p-4">
          <div className="text-2xl font-bold">{totals ? `${totals.approvedHours.toFixed(1)} hrs` : '—'}</div>
          <div className="text-xs text-gray-500">Approved Hours</div>
        </div>
        <div className="rounded-xl border bg-white p-4">
          <div className="text-2xl font-bold">{totals ? `${totals.totalMileage.toFixed(1)} mi` : '—'}</div>
          <div className="text-xs text-gray-500">Approved Mileage</div>
        </div>
      </div>

      <div className="rounded-xl border border-gray-200 bg-white overflow-hidden shadow-sm">
        <div className="border-b border-gray-100 px-4 py-3">
          <div className="flex flex-col gap-3">
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
              <Tabs
                variant="pill"
                items={[
                  { key: 'pending',  label: 'Pending',  count: counts?.pending },
                  { key: 'approved', label: 'Approved', count: counts?.approved },
                  { key: 'voided',   label: 'Voided',   count: counts?.voided },
                ]}
                active={activeTab}
                onChange={(key) => { setActiveTab(key as TimeBillingStatus); setPage(0); setError(null) }}
              />
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full lg:w-auto lg:min-w-0 lg:flex-1 lg:justify-end">
                <div className="relative flex-1 min-w-0 max-w-md">
                  <SearchInput
                    value={query}
                    onChange={(value) => { setQuery(value.slice(0, 200)); setPage(0) }}
                    placeholder="Search by client or caregiver…"
                    className="w-full"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setFiltersOpen((o) => !o)}
                  className={`inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                    filtersOpen || hasStructuralFilters
                      ? 'border-blue-500 bg-blue-50 text-blue-800'
                      : 'border-blue-200 text-blue-700 hover:bg-blue-50'
                  }`}
                  aria-expanded={filtersOpen}
                  aria-controls="time-billing-filters"
                >
                  <SlidersHorizontal className="h-4 w-4" aria-hidden />
                  Filters
                  {filtersOpen ? <ChevronUp className="h-4 w-4" aria-hidden /> : <ChevronDown className="h-4 w-4" aria-hidden />}
                </button>
              </div>
            </div>

            {filtersOpen ? (
              <div
                id="time-billing-filters"
                className="grid grid-cols-1 gap-4 border-t border-gray-100 pt-4 sm:grid-cols-2 lg:grid-cols-4"
              >
                {!currentOptions ? <p className="col-span-full text-sm text-gray-600" role="status">Loading client and caregiver choices…</p> : null}
                {currentOptions?.error && <div className="col-span-full flex items-center gap-2 text-sm text-red-600">
                  <span role="alert">{currentOptions.error}</span>
                  <Button type="button" size="sm" variant="secondary" onClick={() => setFilterRetry(value => value + 1)}>Retry choices</Button>
                </div>}
                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-gray-500" htmlFor="tb-filter-caregiver">
                    Caregiver
                  </label>
                  <select
                    id="tb-filter-caregiver"
                    value={filterCaregiverId}
                    onChange={(e) => { setFilterCaregiverId(e.target.value); setPage(0) }}
                    disabled={!currentOptions?.data}
                    className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 focus:border-blue-400 focus:outline-none focus:ring-1 focus:ring-blue-400"
                  >
                    <option value="all">All Caregivers</option>
                    {filterCaregiverId !== 'all' && !currentOptions?.data?.caregivers.some(option => option.id === filterCaregiverId) &&
                      <option value={filterCaregiverId}>{filterCaregiverId ? 'Selected caregiver' : 'Unassigned'}</option>}
                    {currentOptions?.data?.caregivers.map((o) => (
                      <option key={o.id === '' ? '__none__' : o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-gray-500" htmlFor="tb-filter-client">
                    Client
                  </label>
                  <select
                    id="tb-filter-client"
                    value={filterClientId}
                    onChange={(e) => { setFilterClientId(e.target.value); setPage(0) }}
                    disabled={!currentOptions?.data}
                    className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 focus:border-blue-400 focus:outline-none focus:ring-1 focus:ring-blue-400"
                  >
                    <option value="all">All Clients</option>
                    {filterClientId !== 'all' && !currentOptions?.data?.clients.some(option => option.id === filterClientId) &&
                      <option value={filterClientId}>Selected client</option>}
                    {currentOptions?.data?.clients.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-gray-500" htmlFor="tb-filter-from">
                    Date from
                  </label>
                  <div className="relative">
                    <input
                      id="tb-filter-from"
                      type="date"
                      value={filterDateFrom}
                      onChange={(e) => { setFilterDateFrom(e.target.value); setPage(0) }}
                      className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 pr-10 text-sm text-gray-900 focus:border-blue-400 focus:outline-none focus:ring-1 focus:ring-blue-400"
                    />
                    <CalendarDays className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" aria-hidden />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-gray-500" htmlFor="tb-filter-to">
                    Date to
                  </label>
                  <div className="relative">
                    <input
                      id="tb-filter-to"
                      type="date"
                      value={filterDateTo}
                      onChange={(e) => { setFilterDateTo(e.target.value); setPage(0) }}
                      className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 pr-10 text-sm text-gray-900 focus:border-blue-400 focus:outline-none focus:ring-1 focus:ring-blue-400"
                    />
                    <CalendarDays className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" aria-hidden />
                  </div>
                </div>
                {hasStructuralFilters ? (
                  <div className="col-span-full flex justify-end pt-1">
                    <button
                      type="button"
                      onClick={clearStructuralFilters}
                      className="text-sm font-semibold text-blue-700 hover:text-blue-900 hover:underline"
                    >
                      Clear filters
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        {error && <div className="px-4 py-2 text-sm text-red-600" role="alert">{error}</div>}
        {pageLoading ? <p className="px-4 py-4 text-sm text-gray-600" role="status">Loading time and billing…</p>
          : readError ? (
            <div className="flex items-center gap-3 px-4 py-3 text-sm text-red-600">
              <span role="alert">{readError}</span>
              <Button type="button" variant="secondary" size="sm"
                onClick={() => fromServer ? startPeriodTransition(() => router.refresh()) : setPageRetry(value => value + 1)}>Retry</Button>
            </div>
          ) : <>

        <div className="overflow-x-auto">
          <table className="min-w-[1200px] w-full text-sm text-gray-900">
            <thead className="bg-gray-50 text-gray-600">
              <tr>
                <th className="text-left px-3 py-2">Date</th>
                {activeTab !== 'voided' ? <th className="text-left px-3 py-2">Client</th> : null}
                <th className="text-left px-3 py-2">Caregiver</th>
                <th className="text-left px-3 py-2">Time</th>
                <th className="text-left px-3 py-2">Actual Hours</th>
                <th className="text-left px-3 py-2">Billable Hours</th>
                <th className="text-left px-3 py-2">Service Type</th>
                <th className="text-left px-3 py-2">Miles</th>
                <th className="text-left px-3 py-2">Note * if edited</th>
                <th className="text-left px-3 py-2">{activeTab === 'pending' ? 'Actions' : 'Status'}</th>
              </tr>
            </thead>
            <tbody>
              {list.map((row) => {
                const edit = getEdit(row)
                const actualHoursNum = Number(edit.actualHours)
                const billableHoursNum = Number(edit.billableHours)
                const isHoursEdited = hoursEditedForRow(row)
                const requiresNoteForApprove = isHoursEdited && edit.note.trim() === ''
                const editedMiles = edit.mileageMiles ?? String(row.mileageMiles ?? 0)

                return (
                  <tr key={row.id} className="border-t">
                    <td className="px-3 py-2">{row.date}</td>
                    {activeTab !== 'voided' ? <td className="px-3 py-2">{row.clientId ? <button type="button" aria-label={`View billing details for ${row.clientName}`} aria-haspopup="dialog"
                      className="text-left font-medium text-blue-700 hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                      onClick={event => { detailsTrigger.current = event.currentTarget; setApprovalDetails({row,kind:'client'}) }}>{row.clientName}</button> : row.clientName}</td> : null}
                    <td className="px-3 py-2">{row.caregiverId ? <button type="button" aria-label={`View pay details for ${row.caregiverName}`} aria-haspopup="dialog"
                      className="text-left font-medium text-blue-700 hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                      onClick={event => { detailsTrigger.current = event.currentTarget; setApprovalDetails({row,kind:'caregiver'}) }}>{row.caregiverName}</button> : row.caregiverName}</td>
                    <td className="px-3 py-2">
                      {formatVisitTimeRangeLabel(row.timeLabel)}
                      <VisitLocationExceptionDetails
                        clockInLocationException={row.clockInLocationException}
                        clockOutLocationException={row.clockOutLocationException}
                        needsReview={row.status === 'pending'}
                      />
                    </td>
                    <td className="px-3 py-2 group">
                      {activeTab === 'pending' ? (
                        actualHoursEditingId === row.id ? (
                          <input
                            autoFocus
                            aria-label="Actual hours"
                            value={edit.actualHours}
                            onChange={(e) =>
                              setPendingEdits((prev) => ({
                                ...prev,
                                [row.id]: { ...edit, actualHours: e.target.value },
                              }))
                            }
                            onBlur={() => setActualHoursEditingId(null)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === 'Escape') setActualHoursEditingId(null)
                            }}
                            className="w-20 rounded border border-blue-300 px-2 py-1"
                            inputMode="decimal"
                          />
                        ) : (
                          <div className="flex items-center gap-1.5 min-h-[36px]">
                            <span className="tabular-nums">
                              {Number.isFinite(Number(edit.actualHours))
                                ? Number(edit.actualHours).toFixed(2)
                                : edit.actualHours}
                            </span>
                            <button
                              type="button"
                              className="inline-flex p-1 rounded text-gray-400 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-blue-600 hover:bg-blue-50 transition-opacity"
                              aria-label="Edit actual hours"
                              onClick={() => setActualHoursEditingId(row.id)}
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )
                      ) : (
                        row.actualHours.toFixed(2)
                      )}
                    </td>
                    <td className="px-3 py-2 group">
                      {activeTab === 'pending' ? (
                        billableHoursEditingId === row.id ? (
                          <input
                            autoFocus
                            aria-label="Billable hours"
                            value={edit.billableHours}
                            onChange={(e) =>
                              setPendingEdits((prev) => ({
                                ...prev,
                                [row.id]: { ...edit, billableHours: e.target.value },
                              }))
                            }
                            onBlur={() => setBillableHoursEditingId(null)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === 'Escape') setBillableHoursEditingId(null)
                            }}
                            className="w-20 rounded border border-blue-300 px-2 py-1"
                            inputMode="decimal"
                          />
                        ) : (
                          <div className="flex items-center gap-1.5 min-h-[36px]">
                            <span className="tabular-nums">
                              {Number.isFinite(Number(edit.billableHours))
                                ? Number(edit.billableHours).toFixed(2)
                                : edit.billableHours}
                            </span>
                            <button
                              type="button"
                              className="inline-flex p-1 rounded text-gray-400 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-blue-600 hover:bg-blue-50 transition-opacity"
                              aria-label="Edit billable hours"
                              onClick={() => setBillableHoursEditingId(row.id)}
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )
                      ) : (
                        row.billableHours.toFixed(2)
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {activeTab === 'pending' ? (
                        <div className="inline-flex rounded-lg border border-gray-200 bg-gray-100/80 p-0.5 gap-0.5">
                          <button
                            type="button"
                            className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                              edit.serviceType === 'non_skilled'
                                ? 'bg-amber-400 text-amber-950 shadow-sm ring-1 ring-amber-500/40'
                                : 'text-gray-500 hover:bg-amber-100/60 hover:text-amber-900'
                            }`}
                            onClick={() =>
                              setPendingEdits((prev) => ({
                                ...prev,
                                [row.id]: { ...edit, serviceType: 'non_skilled' },
                              }))
                            }
                          >
                            Non-skilled
                          </button>
                          <button
                            type="button"
                            className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                              edit.serviceType === 'skilled'
                                ? 'bg-blue-600 text-white shadow-sm ring-1 ring-blue-700/30'
                                : 'text-gray-500 hover:bg-blue-50 hover:text-blue-700'
                            }`}
                            onClick={() =>
                              setPendingEdits((prev) => ({
                                ...prev,
                                [row.id]: { ...edit, serviceType: 'skilled' },
                              }))
                            }
                          >
                            Skilled
                          </button>
                        </div>
                      ) : (
                        <span className="inline-block rounded-full bg-blue-100 px-2 py-0.5 text-xs text-blue-700">
                          {row.serviceType === 'skilled' ? 'Skilled' : 'Non-skilled'}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 group">
                      {activeTab === 'pending' ? (
                        <div className="flex items-center gap-1.5 min-h-[36px]">
                          <input
                            value={editedMiles}
                            onChange={(e) =>
                              setPendingEdits((prev) => ({
                                ...prev,
                                [row.id]: { ...edit, mileageMiles: e.target.value },
                              }))
                            }
                            onBlur={async () => {
                              const miles = parseFloat(editedMiles)
                              const newMiles = Number.isFinite(miles) && miles >= 0 ? miles : null
                              if (newMiles !== row.mileageMiles) {
                                const { updateVisitMileageAction } = await import('@/app/actions/time-billing')
                                await updateVisitMileageAction(row.scheduledVisitId, newMiles)
                              }
                            }}
                            className="w-20 rounded border border-gray-200 px-2 py-1 text-sm"
                            inputMode="decimal"
                            placeholder="0"
                          />
                          <span className="text-xs text-gray-400">mi</span>
                        </div>
                      ) : (
                        <span className="tabular-nums">{row.mileageMiles > 0 ? `${row.mileageMiles} mi` : '—'}</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {activeTab === 'pending' ? (
                        <input
                          value={edit.note}
                          onChange={(e) =>
                            setPendingEdits((prev) => ({ ...prev, [row.id]: { ...edit, note: e.target.value } }))
                          }
                          className="w-full min-w-[10rem] max-w-[14rem] rounded border border-gray-200 px-2 py-1.5 text-sm"
                          placeholder={isHoursEdited ? 'Required when hours edited' : 'Optional note...'}
                        />
                      ) : (
                        <span className="inline-block" title={row.note ?? undefined}>
                          {noteCellLabel(row.note)}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {activeTab === 'pending' ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isPending || requiresNoteForApprove}
                            className="rounded-full bg-emerald-600 text-white px-3 py-1 text-xs font-semibold disabled:opacity-60"
                            title={requiresNoteForApprove ? 'Add a note after editing hours before approving.' : undefined}
                            onClick={() => {
                              setError(null)
                              startTransition(async () => {
                                const res = await approveTimeBillingRowAction(pendingPayload(row))
                                if (res && 'error' in res && res.error) setError(res.error)
                              })
                            }}
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={isPending}
                            className="rounded-full border px-3 py-1 text-xs font-semibold text-gray-700 disabled:opacity-60"
                            onClick={() => {
                              setError(null)
                              startTransition(async () => {
                                const res = await voidTimeBillingRowAction(pendingPayload(row))
                                if (res && 'error' in res && res.error) setError(res.error)
                              })
                            }}
                          >
                            Void
                          </button>
                        </div>
                      ) : (
                        <StatusBadge
                          status={row.status === 'approved' ? 'approved' : 'inactive'}
                          label={toLabel(row.status)}
                          size="sm"
                        />
                      )}
                    </td>
                  </tr>
                )
              })}
              {list.length === 0 ? (
                <tr>
                  <td className="px-3 py-8 text-center text-gray-500" colSpan={activeTab === 'voided' ? 9 : 10}>
                    No records found.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        {dashboard && dashboard.counts[activeTab] > 0 && (
          <div className="px-4 pb-3">
            <TablePagination page={dashboard.page} pageSize={TIME_BILLING_PAGE_SIZE} totalCount={dashboard.counts[activeTab]}
              onPageChange={goToPage} entityLabel="visits" disabled={isPending} />
          </div>
        )}
        </>}
      </div>
      {approvalDetails && <VisitApprovalDetailsModal key={`${approvalDetails.row.id}:${approvalDetails.kind}`} row={approvalDetails.row} kind={approvalDetails.kind}
        actualHours={approvalDetails.row.status === 'pending' ? Number(getEdit(approvalDetails.row).actualHours) : approvalDetails.row.actualHours}
        billableHours={approvalDetails.row.status === 'pending' ? Number(getEdit(approvalDetails.row).billableHours) : approvalDetails.row.billableHours}
        selectedServiceType={getEdit(approvalDetails.row).serviceType} onClose={closeApprovalDetails} />}
    </div>
  )
}
