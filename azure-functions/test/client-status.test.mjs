import test from 'node:test'
import assert from 'node:assert/strict'
import { applyClientStatusSchedules } from '../dist/client-status.js'
import { clientStatusSchedulerEnabled } from '../dist/config.js'

test('scheduled-status processing is independently disabled by default', () => {
  const previous = process.env.CLIENT_STATUS_SCHEDULER_ENABLED
  try {
    delete process.env.CLIENT_STATUS_SCHEDULER_ENABLED
    assert.equal(clientStatusSchedulerEnabled(), false)
    process.env.CLIENT_STATUS_SCHEDULER_ENABLED = 'true'
    assert.equal(clientStatusSchedulerEnabled(), true)
  } finally {
    if (previous === undefined) delete process.env.CLIENT_STATUS_SCHEDULER_ENABLED
    else process.env.CLIENT_STATUS_SCHEDULER_ENABLED = previous
  }
})
test('worker calls only the bounded routine and returns aggregate metadata', async () => {
  let calls = 0
  const db = async (text, ...parameters) => {
    if (text.join(' ').includes('SET LOCAL')) return []
    assert.match(text.join(' '), /apply_due_client_status_schedules\(100\)/)
    assert.deepEqual(parameters, [])
    calls++
    return [{ examined_count: 2, applied_count: 1, skipped_count: 1 }]
  }
  db.begin = run => run(db)
  assert.deepEqual(await applyClientStatusSchedules(db), { examined: 2, applied: 1, skipped: 1, batches: 1, hasMore: false })
  assert.equal(calls, 1)
})
test('a tick is bounded to ten batches and reports backlog without fetching record payloads', async () => {
  let calls = 0
  const db = async text => {
    if (text.join(' ').includes('SET LOCAL')) return []
    calls++; return [{ examined_count: 100, applied_count: 100, skipped_count: 0 }]
  }
  db.begin = run => run(db)
  assert.deepEqual(await applyClientStatusSchedules(db), { examined: 1000, applied: 1000, skipped: 0, batches: 10, hasMore: true })
  assert.equal(calls, 10)
  const missing = async () => []
  missing.begin = run => run(missing)
  await assert.rejects(applyClientStatusSchedules(missing), /Invalid scheduled-status counters/)
})
