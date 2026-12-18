import { useId } from 'react'
import type { WeeklyScheduleLimitReview } from '@/lib/schemas/weekly-scheduling-limits'

export default function WeeklyScheduleOverrideField({ review, reason, onReasonChange }: {
  review: WeeklyScheduleLimitReview
  reason: string
  onReasonChange: (reason: string) => void
}) {
  const id = useId()
  return (
    <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
      <p role="status" className="font-semibold">This schedule exceeds weekly hours</p>
      <ul className="max-h-40 list-disc space-y-1 overflow-auto pl-5">
        {review.overages.map(item => (
          <li key={`${item.weekStart}-${item.contractId ?? 'overall'}`}>
            Week of {item.weekStart} · {item.label} · {item.scheduled.toFixed(2)} of {item.limit} hours
          </li>
        ))}
      </ul>
      <label htmlFor={id} className="block font-medium">Override reason <span className="text-red-600">*</span></label>
      <textarea id={id} value={reason} onChange={event => onReasonChange(event.target.value)}
        maxLength={500} rows={2} required className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-gray-900" />
    </div>
  )
}
