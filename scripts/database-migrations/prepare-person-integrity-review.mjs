// Offline, read-only diagnostic preparation. No environment URLs or connections.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const targets = {
  development: { label: 'Development', branch: 'br-orange-king-ak6x0qwa' },
  uat: { label: 'UAT', branch: 'br-nameless-thunder-akauizrh' },
  'production-staging': { label: 'production-staging', branch: 'br-cool-math-akloyox0' },
  production: { label: 'Production', branch: 'br-raspy-sound-akbjvszs' },
}

export function buildPersonIntegrityReview(environment) {
  if (!Object.hasOwn(targets, environment)) throw new Error('Choose development, uat, production-staging or production.')
  const target = targets[environment]
  const source = readFileSync(resolve(root, 'scripts/database-migrations/person-integrity-development-review.sql'), 'utf8')
  if ((source.match(/br-orange-king-ak6x0qwa/g) ?? []).length !== 1
    || !source.includes('BEGIN READ ONLY;') || !source.includes('LIMIT 200;')) {
    throw new Error('Shared review query changed; inspect target and read-only boundaries before generating.')
  }
  return source.replaceAll('br-orange-king-ak6x0qwa', target.branch)
    .replaceAll('Development', target.label)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2)
    if (args.length !== 2 || args[0] !== '--environment') throw new Error('Usage: node scripts/database-migrations/prepare-person-integrity-review.mjs --environment <environment>')
    const sql = buildPersonIntegrityReview(args[1])
    const directory = resolve(root, 'node_modules/.cache')
    const output = resolve(directory, `person-integrity-${args[1]}-review.sql`)
    mkdirSync(directory, { recursive: true })
    if (existsSync(output)) {
      if (readFileSync(output, 'utf8') !== sql) throw new Error('A different prepared diagnostic exists; retain/move it before generating again.')
    } else writeFileSync(output, sql, { encoding: 'utf8', flag: 'wx' })
    console.log(`Prepared person-integrity-${args[1]}-review.sql in node_modules/.cache. Read-only diagnostic only; no database connection, repair or ledger write.`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
