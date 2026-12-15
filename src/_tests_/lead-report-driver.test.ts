/** @jest-environment node */
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

test('the installed database driver executes the real lead reports without double-encoding chart or audit JSON', () => {
  const output = execFileSync(process.execPath, [join(process.cwd(), 'src/_tests_/fixtures/lead-report-driver.mjs')], {
    cwd: process.cwd(), encoding: 'utf8', timeout: 45000, windowsHide: true,
  })
  expect(output).toContain('lead report actual-driver checks passed: JSON binding, periods, empty results, audit objects and authorization')
}, 60000)
