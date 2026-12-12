import { createHash } from 'node:crypto'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const sharedBranches = new Set([
  'br-orange-king-ak6x0qwa',
  'br-nameless-thunder-akauizrh',
  'br-cool-math-akloyox0',
  'br-raspy-sound-akbjvszs',
])

function validateTestBranch(branchId) {
  if (
    typeof branchId !== 'string' ||
    !/^br-[a-z0-9-]+$/.test(branchId) ||
    sharedBranches.has(branchId)
  ) {
    throw new Error(
      'Provide the isolated test branch ID; shared environment branches are not accepted.',
    )
  }
}
const targetGuard = (branchId) => `DO $test_target$ BEGIN
  IF current_database()<>'neondb' OR current_setting('neon.branch_id',true) IS DISTINCT FROM '${branchId}' THEN
    RAISE EXCEPTION 'Wrong database: this bundle is bound to the isolated test branch';
  END IF;
END $test_target$;`

export function buildCareFoundationPreflight(branchId) {
  validateTestBranch(branchId)
  return `-- Test branch only; no record contents, identifiers or credentials are returned.
BEGIN READ ONLY;
SET LOCAL statement_timeout='60s';
${targetGuard(branchId)}
DO $visibility$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'Preflight needs an authorized read-all operator in Neon SQL Editor; do not disable RLS or grant bypass to the app';
  END IF;
END $visibility$;
${readFileSync(resolve(root, 'scripts/database-migrations/care-foundation-preflight.sql'), 'utf8')}
COMMIT;\n`
}

/** Offline only: reuse the managed migrations without creating ledger receipts.
 * This deliberately cannot connect to a database, load .env files or apply SQL. */
export function buildCareFoundationTestBundle(branchId) {
  validateTestBranch(branchId)
  const manifest = JSON.parse(
    readFileSync(
      resolve(root, 'scripts/database-migrations/manifest.json'),
      'utf8',
    ),
  )
  const entries = manifest.managedMigrations.filter((m) =>
    ['060', '061', '062', '063'].includes(m.id),
  )
  if (entries.map((m) => m.id).join(',') !== '060,061,062,063')
    throw new Error('Foundation migration inventory is incomplete.')
  let bundle = `-- ISOLATED TEST DATABASE ONLY. Generated from the managed migration files.
-- No ledger entries are inserted. Do not run the normal apply command on this
-- manually migrated clone afterwards; recreate the disposable clone if needed.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';
${targetGuard(branchId)}
SET LOCAL ROLE mycaresight_schema_owner;
DO $baseline$ BEGIN
  IF (SELECT count(*) FROM public.schema_migrations WHERE migration_id IN ('057','058','059'))<>3 THEN
    RAISE EXCEPTION 'Expected a copied migration baseline through 059; inspect before applying';
  END IF;
END $baseline$;
`
  for (const m of entries) {
    const sql = readFileSync(
      resolve(root, 'scripts/migrations', m.file),
      'utf8',
    )
    if (createHash('sha256').update(sql).digest('hex') !== m.checksumSha256)
      throw new Error(`Migration ${m.id} checksum mismatch.`)
    const verifier = readFileSync(
      resolve(root, 'scripts/migrations', m.verifier),
      'utf8',
    )
      .trim()
      .replace(/;\s*$/, '')
    bundle += `\n-- Migration ${m.id}\n${sql}\nDO $verify_${m.id}$ DECLARE evidence jsonb; BEGIN
  SELECT to_jsonb(checks) INTO STRICT evidence FROM (${verifier}) checks;
  IF evidence='{}'::jsonb OR EXISTS(SELECT 1 FROM jsonb_each(evidence) WHERE value IS DISTINCT FROM 'true'::jsonb) THEN
    RAISE EXCEPTION 'Test migration ${m.id} verifier failed; no changes committed';
  END IF;
  RAISE NOTICE 'Test migration ${m.id} verified';
END $verify_${m.id}$;\n`
  }
  return (
    bundle +
    `\nCOMMIT;
SELECT '060-063 verified on the isolated test branch; no ledger receipts created' AS test_result;\n`
  )
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const args = process.argv.slice(2)
    if (args.length !== 2 || args[0] !== '--branch-id')
      throw new Error(
        'Usage: node scripts/database-migrations/create-care-foundation-test-bundle.mjs --branch-id br-...',
      )
    const bundle = buildCareFoundationTestBundle(args[1])
    const output = resolve(root, 'node_modules/.cache/care-foundation-test.sql')
    mkdirSync(dirname(output), { recursive: true })
    writeFileSync(output, bundle, 'utf8')
    writeFileSync(
      resolve(dirname(output), 'care-foundation-preflight.sql'),
      buildCareFoundationPreflight(args[1]),
      'utf8',
    )
    console.log(
      'Created node_modules/.cache/care-foundation-preflight.sql and care-foundation-test.sql. No database connection or migration was executed.',
    )
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
