/** Partition a custom calendar range into at most seven contiguous chart buckets. */
export function customLeadReportBuckets(start: Date, end: Date) {
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start > end) return []
  const calendarDay = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000
  const days = calendarDay(end) - calendarDay(start) + 1
  const step = Math.ceil(days / 7)
  const format = (date: Date) => date.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', ...(start.getFullYear() !== end.getFullYear() ? { year: 'numeric' as const } : {}),
  })
  return Array.from({ length: Math.ceil(days / step) }, (_, index) => {
    const first = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index * step)
    const last = new Date(start.getFullYear(), start.getMonth(), start.getDate() + Math.min((index + 1) * step, days) - 1, 23, 59, 59, 999)
    const bucketStart = new Date(Math.max(first.getTime(), start.getTime()))
    const bucketEnd = new Date(Math.min(last.getTime(), end.getTime()))
    return { start: bucketStart, end: bucketEnd,
      label: calendarDay(bucketStart) === calendarDay(bucketEnd) ? format(bucketStart) : `${format(bucketStart)} – ${format(bucketEnd)}` }
  })
}
