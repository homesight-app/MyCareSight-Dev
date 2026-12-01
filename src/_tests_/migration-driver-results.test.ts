/** @jest-environment node */
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

test('installed Postgres.js executes exact 047/048 verifiers and rejects ambiguous/failed assertion sets',()=>{
  const output=execFileSync(process.execPath,[join(process.cwd(),'src/_tests_/fixtures/migration-driver-results.mjs')],{
    cwd:process.cwd(),encoding:'utf8',timeout:45000,windowsHide:true,
  })
  expect(output).toContain('actual-driver checks passed: single/multiple results, fail-closed assertions, rollback, 047 and 048')
},60000)
