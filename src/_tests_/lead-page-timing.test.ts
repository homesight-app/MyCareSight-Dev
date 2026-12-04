/** @jest-environment node */
import { withLeadPageTimings } from '@/lib/observability/lead-page-timing'
jest.mock('server-only', () => ({}), { virtual: true })

beforeEach(() => {
  jest.replaceProperty(process, 'env', { ...process.env, NODE_ENV: 'test', LEAD_PAGE_TIMING_ENABLED: 'true' })
  jest.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

test('one bounded summary contains only stage names, durations and completion states', async () => {
  const result = { privateRecord: 'synthetic-private-value' }
  const operation = jest.fn(async () => result)
  expect(await withLeadPageTimings(timer => timer.measure('rows', operation))).toBe(result)
  expect(operation).toHaveBeenCalledTimes(1)
  expect(console.info).toHaveBeenCalledTimes(1)
  const [label, json] = jest.mocked(console.info).mock.calls[0]
  expect(label).toBe('[lead-page]')
  expect(JSON.parse(json)).toEqual({ outcome: 'completed', totalMs: expect.any(Number), stages: [{ stage: 'rows', elapsedMs: expect.any(Number), outcome: 'completed' }] })
  expect(json).not.toContain('private')
})

test('errors propagate unchanged and are never serialized, even with unexpected stage input', async () => {
  const error = Object.assign(Error('synthetic-private-error'), { query: 'synthetic-private-query' })
  await expect(withLeadPageTimings(timer => timer.measure('private@example.test' as 'rows', async () => { throw error }))).rejects.toBe(error)
  const json = jest.mocked(console.info).mock.calls[0][1]
  expect(JSON.parse(json)).toMatchObject({ outcome: 'threw', stages: [] })
  expect(json).not.toContain('private')
})

test('telemetry failure cannot repeat or fail the read', async () => {
  jest.mocked(console.info).mockImplementation(() => { throw Error('synthetic logger unavailable') })
  const read = jest.fn(async () => 7)
  await expect(withLeadPageTimings(timer => timer.measure('branches', read))).resolves.toBe(7)
  expect(read).toHaveBeenCalledTimes(1)
})

test('production is quiet unless explicitly enabled; development enables timings', async () => {
  jest.replaceProperty(process, 'env', { NODE_ENV: 'production' })
  const read = jest.fn(async () => 7)
  await expect(withLeadPageTimings(timer => timer.measure('rows', read))).resolves.toBe(7)
  expect(console.info).not.toHaveBeenCalled()
  jest.replaceProperty(process, 'env', { NODE_ENV: 'development' })
  await withLeadPageTimings(timer => timer.measure('rows', read))
  expect(console.info).toHaveBeenCalledTimes(1)
  expect(read).toHaveBeenCalledTimes(2)
})
