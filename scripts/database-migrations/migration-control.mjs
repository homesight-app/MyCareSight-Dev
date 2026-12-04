import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const moduleDirectory = dirname(fileURLToPath(import.meta.url))
export const repositoryRoot = resolve(moduleDirectory, '..', '..')
export const migrationsDirectory = join(repositoryRoot, 'scripts', 'migrations')
export const manifestPath = join(moduleDirectory, 'manifest.json')

const migrationFilePattern = /^(\d{3}[a-z]?)-([a-z0-9][a-z0-9-]*)\.sql$/
const verifierFilePattern = /^\d{3}[a-z]?-verify-[a-z0-9][a-z0-9-]*\.sql$/
const allowedEnvironments = new Set([
  'development',
  'uat',
  'production-staging',
  'production',
  'environment-base',
])

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

export async function loadManifest() {
  return JSON.parse(await readFile(manifestPath, 'utf8'))
}

export async function calculateLegacyInventory(manifest) {
  const excluded = new Set(manifest.legacyBaseline.excludedFiles)
  const managed = new Set(
    manifest.managedMigrations.map((migration) => migration.file)
  )
  const files = (await readdir(migrationsDirectory))
    .filter((file) => migrationFilePattern.test(file))
    .filter((file) => !verifierFilePattern.test(file))
    .filter((file) => !excluded.has(file) && !managed.has(file))
    .sort((left, right) => left.localeCompare(right))

  const inventory = []
  for (const file of files) {
    const contents = await readFile(join(migrationsDirectory, file))
    inventory.push({ file, checksumSha256: sha256(contents) })
  }
  const digestInput = inventory
    .map(({ file, checksumSha256 }) => `${file}\0${checksumSha256}\n`)
    .join('')
  return { inventory, checksumSha256: sha256(digestInput) }
}

function requireString(value, label) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${label} must be a non-empty string`)
  }
}

export async function validateMigrationControl() {
  const manifest = await loadManifest()
  if (manifest.manifestVersion !== 1)
    throw new Error('Unsupported migration manifest version')
  requireString(manifest.legacyBaseline?.recordId, 'legacyBaseline.recordId')
  requireString(
    manifest.legacyBaseline?.inventoryChecksumSha256,
    'legacy baseline checksum'
  )
  if (!/^[0-9a-f]{64}$/.test(manifest.legacyBaseline.inventoryChecksumSha256)) {
    throw new Error(
      'Legacy baseline checksum must be a lowercase SHA-256 value'
    )
  }

  const { inventory, checksumSha256 } = await calculateLegacyInventory(manifest)
  if (checksumSha256 !== manifest.legacyBaseline.inventoryChecksumSha256) {
    throw new Error(
      'Legacy migration inventory checksum mismatch; historical SQL is immutable'
    )
  }

  const ids = new Set()
  const files = new Set()
  for (const migration of manifest.managedMigrations) {
    requireString(migration.id, 'migration.id')
    requireString(migration.file, `migration ${migration.id} file`)
    requireString(migration.verifier, `migration ${migration.id} verifier`)
    if (ids.has(migration.id))
      throw new Error(`Duplicate migration id: ${migration.id}`)
    if (files.has(migration.file))
      throw new Error(`Duplicate migration file: ${migration.file}`)
    ids.add(migration.id)
    files.add(migration.file)

    const match = migration.file.match(migrationFilePattern)
    if (!match || match[1] !== migration.id) {
      throw new Error(
        `Migration ${migration.id} filename does not match its id`
      )
    }
    if (!migration.transactional) {
      throw new Error(
        `Migration ${migration.id} requires an explicitly reviewed non-transactional runner`
      )
    }
    if (
      !Array.isArray(migration.environments) ||
      migration.environments.length === 0
    ) {
      throw new Error(
        `Migration ${migration.id} must declare target environments`
      )
    }
    if (migration.verifierExpectations?.allBooleansTrue !== true) {
      throw new Error(
        `Migration ${migration.id} verifier must require all boolean assertions to be true`
      )
    }
    if (!Array.isArray(migration.verifierExpectations?.zeroColumns)) {
      throw new Error(
        `Migration ${migration.id} verifier must declare zeroColumns`
      )
    }
    for (const environment of migration.environments) {
      if (!allowedEnvironments.has(environment)) {
        throw new Error(
          `Migration ${migration.id} has unsupported environment ${environment}`
        )
      }
    }

    const migrationContents = await readFile(
      join(migrationsDirectory, migration.file)
    )
    const verifierContents = await readFile(
      join(migrationsDirectory, migration.verifier)
    )
    const actualChecksum = sha256(migrationContents)
    if (actualChecksum !== migration.checksumSha256) {
      throw new Error(`Migration ${migration.id} checksum mismatch`)
    }
    if (
      /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im.test(
        migrationContents.toString('utf8')
      )
    ) {
      throw new Error(
        `Managed migration ${migration.id} contains transaction control`
      )
    }
    if (verifierContents.length === 0)
      throw new Error(`Migration ${migration.id} verifier is empty`)
  }

  validateSupersessionRules(manifest)
  return {
    manifest,
    legacyFileCount: inventory.length,
    managedMigrationCount: manifest.managedMigrations.length,
  }
}

/** A replacement must cover every original environment and be later in order.
 * SQL and existing ledger receipts remain immutable. This is not an adoption. */
export function validateSupersessionRules(manifest) {
  const migrations = manifest.managedMigrations
  for (const migration of migrations) {
    if (migration.supersededBy === undefined) continue
    const replacement = migrations.find(
      ({ id }) => id === migration.supersededBy
    )
    if (
      !replacement ||
      migrations.indexOf(replacement) <= migrations.indexOf(migration) ||
      !migration.environments.every((environment) =>
        replacement.environments.includes(environment)
      )
    ) {
      throw new Error(
        `Migration ${migration.id} has an invalid supersededBy declaration`
      )
    }
  }
}

/** Candidates still need their replacement's live verifier before use. Never
 * skip solely because policy names, a larger migration ID, or a manual success exist. */
export function assessMigrationState(manifest, applied, migrationEnvironment) {
  validateSupersessionRules(manifest)
  const byId = new Map(applied.map((row) => [row.migration_id, row]))
  const applicable = manifest.managedMigrations.filter((migration) =>
    migration.environments.includes(migrationEnvironment)
  )
  const matches = (migration, row) =>
    row &&
    !row.is_baseline &&
    row.file_name === migration.file &&
    row.checksum_sha256 === migration.checksumSha256
  const pending = [],
    drifted = [],
    superseded = []
  for (const migration of applicable) {
    const row = byId.get(migration.id)
    if (row) {
      if (!matches(migration, row)) drifted.push(migration.id)
      continue
    }
    const replacement = applicable.find(
      ({ id }) => id === migration.supersededBy
    )
    if (
      byId.has('038') &&
      byId.has(manifest.legacyBaseline.recordId) &&
      replacement &&
      matches(replacement, byId.get(replacement.id))
    ) {
      superseded.push({ migration, replacement })
    } else pending.push(migration)
  }
  return { byId, pending, drifted, superseded }
}

export async function verifySupersededMigrations(state, executeVerifier) {
  const verified = new Set()
  for (const { migration, replacement } of state.superseded) {
    if (verified.has(replacement.id)) continue
    let result
    try {
      result = await executeVerifier(replacement)
    } catch {
      throw new Error(
        `Migration ${migration.id} supersession blocked: current verifier ${replacement.id} must pass; no historical receipt was created`
      )
    }
    // Validator errors contain assertion names/shape metadata only; provider
    // errors above are never interpolated into diagnostics.
    try {
      validateVerifierRows(
        extractVerifierRows(result, replacement.id),
        replacement.verifierExpectations,
        replacement.id
      )
    } catch (error) {
      throw new Error(`Migration ${migration.id} supersession blocked: ${error.message}`)
    }
    verified.add(replacement.id)
  }
}

export function readTargetConfiguration(environment = process.env) {
  const migrationEnvironment = environment.MIGRATION_ENVIRONMENT
  const databaseUrl = environment.DATABASE_MIGRATION_URL
  const expectedHost = environment.MIGRATION_EXPECTED_HOST
  const expectedDatabase = environment.MIGRATION_EXPECTED_DATABASE
  const expectedBranchId = environment.MIGRATION_EXPECTED_BRANCH_ID
  const releaseSha = environment.MIGRATION_RELEASE_SHA || null

  if (!allowedEnvironments.has(migrationEnvironment)) {
    throw new Error('MIGRATION_ENVIRONMENT is missing or unsupported')
  }
  requireString(databaseUrl, 'DATABASE_MIGRATION_URL')
  requireString(expectedHost, 'MIGRATION_EXPECTED_HOST')
  requireString(expectedDatabase, 'MIGRATION_EXPECTED_DATABASE')
  requireString(expectedBranchId, 'MIGRATION_EXPECTED_BRANCH_ID')
  if (!/^br-[a-z0-9-]+$/.test(expectedBranchId)) {
    throw new Error('MIGRATION_EXPECTED_BRANCH_ID must be a Neon branch id')
  }
  if (releaseSha !== null && !/^[0-9a-f]{40}$/.test(releaseSha)) {
    throw new Error(
      'MIGRATION_RELEASE_SHA must be a full lowercase Git commit SHA'
    )
  }

  const parsedUrl = new URL(databaseUrl)
  if (
    parsedUrl.protocol !== 'postgres:' &&
    parsedUrl.protocol !== 'postgresql:'
  ) {
    throw new Error('DATABASE_MIGRATION_URL must use the PostgreSQL protocol')
  }
  if (parsedUrl.hostname.toLowerCase() !== expectedHost.toLowerCase()) {
    throw new Error(
      'Migration connection host does not match MIGRATION_EXPECTED_HOST'
    )
  }
  if (
    decodeURIComponent(parsedUrl.pathname.replace(/^\//, '')) !==
    expectedDatabase
  ) {
    throw new Error(
      'Migration connection database does not match MIGRATION_EXPECTED_DATABASE'
    )
  }

  return {
    migrationEnvironment,
    databaseUrl,
    expectedHost,
    expectedDatabase,
    expectedBranchId,
    releaseSha,
  }
}

/** Postgres.js simple-protocol scripts return Result[] when there are multiple
 * statement results. Keep exactly one assertion SELECT, ignoring only commands
 * with neither columns nor rows. Never flatten away an empty/failed assertion. */
export function extractVerifierRows(result, migrationId) {
  if (!Array.isArray(result)) {
    throw new Error(
      `Migration ${migrationId} verifier returned an unsupported result shape`
    )
  }
  if (!result.some(Array.isArray)) return Array.from(result)
  if (!result.every(Array.isArray)) {
    throw new Error(
      `Migration ${migrationId} verifier returned mixed result shapes`
    )
  }
  const assertionSets = result.filter(
    (set) =>
      set.length > 0 || (Array.isArray(set.columns) && set.columns.length > 0)
  )
  if (assertionSets.length !== 1) {
    throw new Error(
      `Migration ${migrationId} verifier must return exactly one assertion result set`
    )
  }
  return Array.from(assertionSets[0])
}

export function validateVerifierRows(rows, expectations, migrationId) {
  if (!Array.isArray(rows) || rows.length !== 1) {
    throw new Error(
      `Migration ${migrationId} verifier must return exactly one row`
    )
  }

  const row = rows[0]
  if (row === null || typeof row !== 'object' || Array.isArray(row)) {
    throw new Error(
      `Migration ${migrationId} verifier returned an unsupported assertion row`
    )
  }
  const booleanEntries = Object.entries(row).filter(
    ([, value]) => typeof value === 'boolean'
  )
  if (expectations.allBooleansTrue) {
    if (booleanEntries.length === 0) {
      throw new Error(
        `Migration ${migrationId} verifier returned no boolean assertions`
      )
    }
    const failed = booleanEntries
      .filter(([, value]) => value !== true)
      .map(([column]) => column)
    if (failed.length > 0) {
      throw new Error(
        `Migration ${migrationId} verifier failed: ${failed.join(', ')}`
      )
    }
  }

  for (const column of expectations.zeroColumns) {
    if (!(column in row)) {
      throw new Error(`Migration ${migrationId} verifier omitted ${column}`)
    }
    const value = row[column]
    const isNumericValue =
      typeof value === 'number' ||
      typeof value === 'bigint' ||
      (typeof value === 'string' && /^\d+$/.test(value))
    if (!isNumericValue || Number(value) !== 0) {
      throw new Error(
        `Migration ${migrationId} verifier expected ${column} to be zero`
      )
    }
  }
}
