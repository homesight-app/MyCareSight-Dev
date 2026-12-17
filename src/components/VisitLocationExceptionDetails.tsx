import { visitLocationExceptionLabels, type VisitLocationExceptions } from '@/lib/visit-location-exceptions'

export default function VisitLocationExceptionDetails({
  clockInLocationException, clockOutLocationException, needsReview,
}: VisitLocationExceptions & { needsReview?: boolean }) {
  if (!clockInLocationException && !clockOutLocationException) return null
  return (
    <div className="mt-1 text-xs text-amber-800">
      <p className="font-semibold">{needsReview ? 'Location needs review' : 'Recorded without location'}</p>
      {clockInLocationException && <p>Clock-in · {visitLocationExceptionLabels[clockInLocationException]}</p>}
      {clockOutLocationException && <p>Clock-out · {visitLocationExceptionLabels[clockOutLocationException]}</p>}
    </div>
  )
}
