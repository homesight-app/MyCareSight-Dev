'use client'

import { useEffect, useState } from 'react'
import { previewRecurringCarePlanAction } from '@/app/actions/recurring-care-plan'
import type { RecurringTaskPreview } from '@/lib/repositories/recurring-care-plan-tasks'
import PrimaryButton from '@/components/ui/PrimaryButton'
import { decodeVisitTaskCodes, visitTaskSlotKey } from '@/lib/visit-task-codes'

export default function RecurringCarePlanPreview({
  patientId, contractId, addressId, dates, startTime, endTime, endOffset, names,
}: {
  patientId: string; contractId: string; addressId: string; dates: string[];
  startTime: string; endTime: string; endOffset: number; names: ReadonlyMap<string, string>;
}) {
  const datesKey = dates.join(',')
  const [result, setResult] = useState<{ key: string; rows: RecurringTaskPreview[]; error?: string } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const key = [patientId, contractId, addressId, datesKey, startTime, endTime, endOffset, attempt].join('|')
  const ready = Boolean(contractId && addressId && datesKey && startTime && endTime && (startTime !== endTime || endOffset > 0))

  useEffect(() => {
    if (!ready) return
    let current = true
    previewRecurringCarePlanAction({ patientId, contractId, addressId, dates: datesKey.split(','), startTime, endTime, endOffset })
      .then(response => {
        if (!current) return
        setResult('data' in response ? { key, rows: response.data } : { key, rows: [], error: response.error })
      }).catch(() => {
        if (current) setResult({ key, rows: [], error: 'Unable to preview the care plan.' })
      })
    return () => { current = false }
  }, [patientId, contractId, addressId, datesKey, startTime, endTime, endOffset, ready, key])

  if (!ready) return <p className="text-sm text-gray-600">Complete the visit details to preview tasks.</p>
  if (!result || result.key !== key) return <p role="status" className="text-sm text-gray-600">Loading task preview…</p>
  if (result.error) return <div className="flex items-center gap-2">
    <p role="alert" className="text-sm text-danger">{result.error}</p>
    <PrimaryButton type="button" variant="secondary" size="sm" onClick={() => setAttempt(value => value + 1)}>Retry</PrimaryButton>
  </div>
  const labels = { morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening', night: 'Night' } as Record<string,string>
  return <div className="space-y-2">
    <p className="text-sm font-medium">Upcoming visit checklists</p>
    <ul className="divide-y divide-gray-200 rounded-lg border border-gray-200">
      {result.rows.map(row => <li key={row.date} className="px-3 py-2 text-sm">
        <p className="font-medium">{new Date(`${row.date}T12:00:00Z`).toLocaleDateString(undefined, {
          weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC',
        })}</p>
        <p className="mt-1 break-words text-gray-600">{row.codes.map(code => {
          const name = decodeVisitTaskCodes([code],names)[0] ?? code
          const slot = labels[visitTaskSlotKey(code)]
          return slot ? `${name} (${slot})` : name
        }).join(', ') || 'No automatic tasks due or remaining.'}</p>
      </li>)}
    </ul>
    <p className="text-xs text-gray-600">Includes required tasks due in the visit time window and available anytime tasks. As-needed tasks can be added to individual visits.</p>
  </div>
}
