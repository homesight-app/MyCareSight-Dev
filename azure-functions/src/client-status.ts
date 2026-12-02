import type { Db } from './db.js'

/** Database owns due checks, locks, authorization, dates, notes and audits atomically.
 * Only aggregate counters cross this worker boundary; no patient IDs or contents.
 */
export async function applyClientStatusSchedules(db: Db) {
  let examined = 0, applied = 0, skipped = 0, batches = 0, hasMore = false
  for (; batches < 10;) {
    const row = await db.begin(async tx => {
      await tx`SET LOCAL lock_timeout='2s'`
      await tx`SET LOCAL statement_timeout='20s'`
      const [result] = await tx<{ examined_count: number; applied_count: number; skipped_count: number }[]>`
        SELECT * FROM public.apply_due_client_status_schedules(100)`
      return result
    })
    if (!row || [row.examined_count,row.applied_count,row.skipped_count].some(value => !Number.isSafeInteger(value) || value < 0 || value > 100)
      || row.applied_count + row.skipped_count !== row.examined_count) throw new Error('Invalid scheduled-status counters')
    batches++; examined += row.examined_count; applied += row.applied_count; skipped += row.skipped_count
    hasMore = row.examined_count === 100
    if (!hasMore) break
  }
  return { examined, applied, skipped, batches, hasMore }
}
