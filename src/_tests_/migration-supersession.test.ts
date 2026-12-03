/** @jest-environment node */
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

test('migration supersession preserves receipts, policies and pending data and fails closed', () => {
  const result = execFileSync(
    process.execPath,
    [
      '--test', '--test-reporter=tap',
      join(
        process.cwd(),
        'scripts/database-migrations/migration-supersession.test.mjs'
      ),
    ],
    { cwd: process.cwd(), encoding: 'utf8' }
  )
  expect(result).toMatch(/# fail 0/)
  expect(result).toMatch(/# pass 17/)
}, 30000)
