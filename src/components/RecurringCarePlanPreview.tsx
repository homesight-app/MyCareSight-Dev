'use client'

import { useEffect, useState } from 'react'
import { previewRecurringCarePlanAction } from '@/app/actions/recurring-care-plan'
import type { RecurringTaskPreview } from '@/lib/repositories/recurring-care-plan-tasks'
import PrimaryButton from '@/components/ui/PrimaryButton'
import { extractVisitTaskToken } from '@/lib/visit-task-codes'
import { CheckCircle2, AlertCircle } from 'lucide-react'

export default function RecurringCarePlanPreview({
  patientId, contractId, addressId, dates, startTime, endTime, endOffset, names, selectedTasks,
}: {
  patientId: string; contractId: string; addressId: string; dates: string[];
  startTime: string; endTime: string; endOffset: number; names: ReadonlyMap<string, string>;
  selectedTasks?: readonly string[];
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
  const selected = selectedTasks === undefined ? null : new Set(selectedTasks)
  const visits = result.rows.map(row => {
    const counts = new Map<string,number>()
    for (const token of row.codes) {
      const code = extractVisitTaskToken(token)
      if (!selected || selected.has(code)) counts.set(code,(counts.get(code)??0)+1)
    }
    return {...row,counts,total:Array.from(counts.values()).reduce((sum,count)=>sum+count,0)}
  })
  const tasks = Array.from(new Set(selectedTasks ?? visits.flatMap(visit=>Array.from(visit.counts.keys()))))
  const emptyVisits = visits.filter(visit=>visit.total===0).length
  const dateLabel = (date:string, options:Intl.DateTimeFormatOptions) => new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined,{...options,timeZone:'UTC'})
  return <div className="space-y-2">
    <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">Visit task preview</h3>
      {visits.length>0 && <span className="text-xs text-gray-600">{dateLabel(visits[0].date,{month:'short',day:'numeric'})} – {dateLabel(visits[visits.length-1].date,{month:'short',day:'numeric'})}</span>}
    </div>
    <p className="text-xs text-gray-600">First {visits.length} scheduled {visits.length===1?'visit':'visits'}.</p>
    <div className="overflow-x-auto rounded-lg border border-gray-200" tabIndex={0} role="region" aria-label="Visit task preview table">
      <table className="w-full text-sm border-collapse">
        <thead className="bg-gray-50 text-gray-600"><tr><th scope="col" className="p-2 text-left font-medium min-w-36">Care plan task</th>
          {visits.map(visit=><th key={visit.date} scope="col" className="p-2 text-center font-medium whitespace-nowrap" aria-label={dateLabel(visit.date,{weekday:'long',month:'long',day:'numeric'})}>
            {dateLabel(visit.date,{weekday:'short'})}<br />{dateLabel(visit.date,{day:'numeric'})}</th>)}</tr></thead>
        <tbody className="divide-y divide-gray-200">
          {tasks.map(code=><tr key={code}><th scope="row" className="p-2 text-left font-normal break-words">{names.get(code)??code}</th>
            {visits.map(visit=>{const count=visit.counts.get(code)??0;return <td key={visit.date} className="p-2 text-center">
              {count>0?<span className="inline-flex items-center gap-1 text-green-700"><CheckCircle2 className="h-4 w-4" aria-hidden="true"/><span className="sr-only">Assigned {count} {count===1?'time':'times'}</span>{count>1&&<span aria-hidden="true">{count}</span>}</span>:<span className="text-gray-400" aria-label="Not assigned">—</span>}
            </td>})}</tr>)}
          {!tasks.length && <tr><td colSpan={visits.length+1} className="p-3 text-gray-600">{selectedTasks?.length===0?'Select care plan tasks to preview their assignments.':'No automatic tasks due or remaining.'}</td></tr>}
        </tbody>
        <tfoot className="bg-gray-50 border-t border-gray-200"><tr><th scope="row" className="p-2 text-left">Total tasks</th>{visits.map(visit=><td key={visit.date} className="p-2 text-center tabular-nums">{visit.total}</td>)}</tr></tfoot>
      </table>
    </div>
    <div className="flex items-center gap-3 text-xs text-gray-600"><span className="inline-flex items-center gap-1"><CheckCircle2 className="h-3.5 w-3.5 text-green-700"/> Assigned</span><span>— Not assigned</span></div>
    {visits.some(visit=>visit.total>100) && <p role="alert" className="text-sm text-red-600">At least one visit exceeds the 100-task limit. Choose fewer tasks or review the care plan before saving.</p>}
    {emptyVisits>0 && selectedTasks?.length!==0 && <div className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-800" role="status"><AlertCircle className="h-4 w-4 mt-0.5 shrink-0"/><div>{emptyVisits} upcoming {emptyVisits===1?'visit has':'visits have'} no assigned tasks.<p className="text-xs">Visits can still be scheduled without tasks.</p></div></div>}
  </div>
}
