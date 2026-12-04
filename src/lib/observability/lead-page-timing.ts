import 'server-only'

const STAGES = ['session', 'capability', 'authorized-read', 'rows', 'counts', 'sources', 'owners', 'stages', 'tasks', 'branches'] as const
type Stage = typeof STAGES[number]
type Measurement = { stage: Stage; elapsedMs: number; outcome: 'completed' | 'threw' }
type Timer = { measure: <T>(stage: Stage, run: () => Promise<T>) => Promise<T> }

function elapsed(start: number) {
  return Math.max(0, Math.round(performance.now() - start))
}

/** Request-local wall times, including waiting; not SQL execution or pool-queue measurements. */
export async function withLeadPageTimings<T>(run: (timer: Timer) => Promise<T>): Promise<T> {
  if (process.env.NODE_ENV !== 'development' && process.env.LEAD_PAGE_TIMING_ENABLED !== 'true') {
    return run({ measure: (_stage, operation) => operation() })
  }
  const started = performance.now()
  const measurements = new Map<Stage, Measurement>()
  const timer: Timer = {
    async measure(stage, operation) {
      const start = performance.now()
      let outcome: Measurement['outcome'] = 'threw'
      try {
        const result = await operation()
        outcome = 'completed'
        return result
      } finally {
        // Only fixed labels and durations. Never capture arguments, results, errors or identifiers.
        if (STAGES.includes(stage)) measurements.set(stage, { stage, elapsedMs: elapsed(start), outcome })
      }
    },
  }
  let outcome: Measurement['outcome'] = 'threw'
  try {
    const result = await run(timer)
    outcome = 'completed'
    return result
  } finally {
    try {
      console.info('[lead-page]', JSON.stringify({ outcome, totalMs: elapsed(started), stages: [...measurements.values()] }))
    } catch { /* Diagnostics must not fail or repeat the authorized work. */ }
  }
}
