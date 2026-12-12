import { customLeadReportBuckets } from '@/lib/lead-report-periods'
import { leadSummaryRequestSchema } from '@/lib/schemas/lead-report'

test.each([
  [new Date(2026,11,1),new Date(2026,11,31,23,59,59,999)],
  [new Date(2026,11,5),new Date(2026,11,5,23,59,59,999)],
  [new Date(2026,2,7),new Date(2026,2,15,23,59,59,999)],
  [new Date(2026,9,28),new Date(2026,10,4,23,59,59,999)],
  [new Date(2026,11,20),new Date(2027,0,20,23,59,59,999)],
  [new Date(2026,0,1),new Date(2026,11,31,23,59,59,999)],
])('custom range %s to %s has full coverage without overlapping buckets', (start,end) => {
  const buckets=customLeadReportBuckets(start,end)
  expect(buckets.length).toBeGreaterThan(0)
  expect(buckets.length).toBeLessThanOrEqual(7)
  expect(buckets[0].start).toEqual(start)
  expect(buckets.at(-1)!.end).toEqual(end)
  for(let index=1;index<buckets.length;index++)expect(buckets[index].start.getTime()).toBe(buckets[index-1].end.getTime()+1)
  expect(leadSummaryRequestSchema.safeParse({start:start.toISOString(),end:end.toISOString(),
    buckets:buckets.map(bucket=>({...bucket,start:bucket.start.toISOString(),end:bucket.end.toISOString()}))}).success).toBe(true)
})

test('invalid or reversed dates cannot produce chart requests', () => {
  expect(customLeadReportBuckets(new Date(NaN),new Date())).toEqual([])
  expect(customLeadReportBuckets(new Date(2026,11,2),new Date(2026,11,1))).toEqual([])
})
