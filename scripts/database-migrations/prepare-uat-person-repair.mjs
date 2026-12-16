// Offline UAT entry point. The shared repair keeps distinct fixed target guards.
import { preparePersonRepairFiles } from './prepare-development-person-repair.mjs'

try {
  const args = process.argv.slice(2)
  if (args.length !== 2 || args[0] !== '--backup-branch-id') throw new Error('Supply the new UAT recovery branch ID.')
  preparePersonRepairFiles('uat', args[1])
} catch {
  console.error('UAT person repair preparation failed. Supply the reviewed UAT eight-record diagnostic and a new UAT recovery branch ID; retain/move any existing generated files. No database connection occurred.')
  process.exitCode = 1
}
