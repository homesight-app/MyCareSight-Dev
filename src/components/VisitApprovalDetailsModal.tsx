'use client'

import { useEffect, useRef, useState } from 'react'
import Modal from '@/components/Modal'
import Button from '@/components/ui/PrimaryButton'
import { readTimeBillingApprovalDetailsAction } from '@/app/actions/time-billing'
import type { TimeBillingApprovalDetails } from '@/lib/repositories/visit-financial-writes'
import type { TimeBillingRow } from '@/lib/time-billing-dashboard'
import { calcAmount, round2 } from '@/lib/payroll-calculations'

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const serviceLabel = (service: string) => service === 'skilled' ? 'Skilled' : service === 'non_skilled' ? 'Non-skilled' : service
const unitLabel = (unit: string | null) => unit === 'hour' ? 'Per hour' : unit === 'visit' ? 'Per visit' : unit === '15_min_unit' ? 'Per 15-minute unit' : '—'
const money = (value: number | null) => value === null ? '—' : currency.format(value)

export default function VisitApprovalDetailsModal({ row, kind, actualHours, billableHours, selectedServiceType, onClose }: {
  row: TimeBillingRow
  kind: 'caregiver' | 'client'
  actualHours: number
  billableHours: number
  selectedServiceType: string
  onClose: () => void
}) {
  const [result, setResult] = useState<{ data: TimeBillingApprovalDetails | null; error: string | null } | null>(null)
  const [retry, setRetry] = useState(0)
  const closeButton = useRef<HTMLButtonElement>(null)
  const caregiver = kind === 'caregiver'
  const name = caregiver ? row.caregiverName : row.clientName

  useEffect(() => { closeButton.current?.focus() }, [])

  useEffect(() => {
    let cancelled = false
    readTimeBillingApprovalDetailsAction({ scheduledVisitId: row.scheduledVisitId, kind })
      .then(response => { if (!cancelled) setResult(response) })
      .catch(() => { if (!cancelled) setResult({ data: null, error: 'Unable to load approval details. Please try again.' }) })
    return () => { cancelled = true }
  }, [row.scheduledVisitId, kind, retry])

  const details = result?.data
  const pending = details?.status === 'pending'
  const hours = caregiver ? actualHours : billableHours
  const validHours = Number.isFinite(hours) && hours >= 0
  const amount = details && pending && details.rate !== null && validHours
    ? round2(calcAmount(hours, details.rate, details.unit)) : details?.amount ?? null
  const editLink = details && (caregiver
    ? '/pages/agency/user-management?tab=caregivers'
    : `/pages/agency/clients/${details.subjectId}?tab=contracts`)

  return (
    <Modal isOpen onClose={onClose} title={caregiver ? 'Caregiver pay details' : 'Client billing details'} subtitle={name} size="lg">
      {!result && <p role="status" className="text-sm text-gray-600">Loading approval details…</p>}
      {result?.error && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <p role="alert" className="text-red-600">{result.error}</p>
          <Button type="button" size="sm" variant="secondary" onClick={() => { setResult(null); setRetry(value => value + 1) }}>Retry</Button>
        </div>
      )}
      {details && (
        <div className="space-y-5">
          {details.issue && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{details.issue}</p>}
          {pending && selectedServiceType !== details.serviceType && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">Approval requires the recorded visit service type ({serviceLabel(details.serviceType)}). Review the visit if this needs to change.</p>}
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            <div><dt className="text-gray-500">Visit date</dt><dd className="font-medium text-gray-900">{details.visitDate}</dd></div>
            <div><dt className="text-gray-500">Service type</dt><dd className="font-medium text-gray-900">{serviceLabel(details.serviceType)}</dd></div>
            <div><dt className="text-gray-500">{caregiver ? 'Actual hours' : 'Billable hours'}</dt><dd className="font-medium text-gray-900">{validHours ? hours.toFixed(2) : '—'}</dd></div>
            <div><dt className="text-gray-500">Approval status</dt><dd className="font-medium capitalize text-gray-900">{details.status}</dd></div>
          </dl>
          <div className="rounded-lg border border-gray-200 p-4 space-y-3">
            <h3 className="text-sm font-semibold text-gray-900">{pending ? 'Applicable ' : 'Recorded '}{caregiver ? 'pay rate' : 'billing rate'}</h3>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
              {!caregiver && pending && <div className="col-span-2"><dt className="text-gray-500">Service contract</dt><dd className="font-medium text-gray-900">{details.contractName || (details.contractId ? 'Matching contract' : 'No matching contract')}</dd></div>}
              <div><dt className="text-gray-500">Rate</dt><dd className="font-semibold text-gray-900">{money(details.rate)}</dd></div>
              <div><dt className="text-gray-500">Unit</dt><dd className="font-medium text-gray-900">{unitLabel(details.unit)}</dd></div>
              {pending && <>
                <div><dt className="text-gray-500">Rate lookup date</dt><dd className="text-gray-900">{details.effectiveOn}</dd></div>
                {caregiver && details.rate !== null && <div><dt className="text-gray-500">Rate applies to</dt><dd className="text-gray-900">{details.rateServiceType ? serviceLabel(details.rateServiceType) : 'All services'}</dd></div>}
                {details.effectiveStart && <div><dt className="text-gray-500">Effective from</dt><dd className="text-gray-900">{details.effectiveStart}</dd></div>}
                {details.effectiveStart && <div><dt className="text-gray-500">{caregiver ? 'Ends before' : 'Effective through'}</dt><dd className="text-gray-900">{details.effectiveEnd ?? 'Open-ended'}</dd></div>}
              </>}
            </dl>
            <div className="flex items-center justify-between border-t border-gray-200 pt-3">
              <span className="text-sm font-medium text-gray-700">{pending ? 'Estimated' : 'Recorded'} {caregiver ? 'pay' : 'charge'}</span>
              <span className="text-lg font-semibold tabular-nums text-gray-900">{money(amount)}</span>
            </div>
            {pending && <p className="text-xs text-gray-500">Based on the hours in this review. Final payroll and billing may include separate mileage or other adjustments.</p>}
            {!pending && <p className="text-xs text-gray-500">Historical amounts reflect the saved financial decision.</p>}
          </div>
          {pending && caregiver && <p className="text-sm text-gray-600">To correct a rate, open Caregivers in User Management, find the caregiver, and edit the pay rate with an effective date that covers this visit.</p>}
          {pending && !caregiver && details.issue && <p className="text-sm text-gray-600">Review the client’s service contracts and the visit’s assigned contract.</p>}
        </div>
      )}
      <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-gray-200 pt-4">
        {pending && editLink && <a href={editLink} target="_blank" rel="noopener noreferrer" className="mr-auto text-sm font-medium text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">{caregiver ? 'Open caregiver management' : 'Open service contracts'} (new tab)</a>}
        <Button ref={closeButton} type="button" variant="secondary" onClick={onClose}>Close</Button>
      </div>
    </Modal>
  )
}
