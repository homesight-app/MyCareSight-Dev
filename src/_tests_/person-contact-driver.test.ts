/** @jest-environment node */
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
test('installed driver executes agency-scoped contact synchronization and audit JSON without double encoding', () => {
  const output = execFileSync(
    process.execPath,
    [join(process.cwd(), 'src/_tests_/fixtures/person-contact-driver.mjs')],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 45000,
      windowsHide: true,
    }
  )
  expect(output).toContain(
    'actual-driver contact checks passed: scoped mirrors and native JSON audit recordsets'
  )
}, 60000)
