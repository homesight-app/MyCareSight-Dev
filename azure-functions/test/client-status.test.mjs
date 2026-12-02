import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { clientStatusSchedulerEnabled } from '../dist/config.js'

test('retired client status scheduling cannot be enabled by an old setting', () => {
  const previous = process.env.CLIENT_STATUS_SCHEDULER_ENABLED
  try {
    process.env.CLIENT_STATUS_SCHEDULER_ENABLED='true'
    assert.equal(clientStatusSchedulerEnabled(),false)
    assert.equal(readFileSync(new URL('../src/index.ts',import.meta.url),'utf8').includes("app.timer('applyClientStatusSchedules'"),false)
  } finally {
    if (previous === undefined) delete process.env.CLIENT_STATUS_SCHEDULER_ENABLED
    else process.env.CLIENT_STATUS_SCHEDULER_ENABLED=previous
  }
})
