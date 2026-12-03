import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import {
  assessMigrationState,
  verifySupersededMigrations,
  validateSupersessionRules,
  loadManifest,
  migrationsDirectory,
} from './migration-control.mjs'
import { join } from 'node:path'

const manifest = await loadManifest()
const migration = (id) => manifest.managedMigrations.find((m) => m.id === id)
const receipt = (id) => ({
  migration_id: id,
  file_name: migration(id).file,
  checksum_sha256: migration(id).checksumSha256,
  is_baseline: false,
})
const ledger = () => [
  receipt('038'),
  { migration_id: manifest.legacyBaseline.recordId, is_baseline: true },
  receipt('041'),
]

test('a matching 041 receipt replaces missing 040 only with live verification, without inventing a receipt', async () => {
  const entries = ledger(),
    before = JSON.stringify(entries),
    calls = []
  const state = assessMigrationState(manifest, entries, 'development')
  assert(!state.pending.some((m) => m.id === '040'))
  assert(
    state.pending.some((m) => m.id === '054') &&
      state.pending.some((m) => m.id === '055')
  )
  assert.deepEqual(
    state.superseded.map((s) => [s.migration.id, s.replacement.id]),
    [['040', '041']]
  )
  await verifySupersededMigrations(state, async (m) => {
    calls.push(m.id)
    return [{ policy_ok: true }]
  })
  assert.deepEqual(calls, ['041'])
  assert.equal(JSON.stringify(entries), before)
  assert(!entries.some((row) => row.migration_id === '040'))
})
for (const reason of [
  'missing-receipt',
  'checksum',
  'filename',
  'baseline-receipt',
  'missing-038',
  'missing-baseline',
])
  test(`${reason} cannot suppress 040`, () => {
    let entries = ledger()
    if (reason === 'missing-receipt')
      entries = entries.filter((r) => r.migration_id !== '041')
    if (reason === 'checksum') entries[2].checksum_sha256 = '0'.repeat(64)
    if (reason === 'filename') entries[2].file_name = 'wrong.sql'
    if (reason === 'baseline-receipt') entries[2].is_baseline = true
    if (reason === 'missing-038')
      entries = entries.filter((r) => r.migration_id !== '038')
    if (reason === 'missing-baseline')
      entries = entries.filter(
        (r) => r.migration_id !== manifest.legacyBaseline.recordId
      )
    const state = assessMigrationState(manifest, entries, 'development')
    assert(state.pending.some((m) => m.id === '040'))
    assert.deepEqual(state.superseded, [])
  })
for (const result of [
  [{ policy_ok: false }],
  [],
  [{ policy_ok: true }, { policy_ok: true }],
])
  test('failed or malformed verifier output blocks supersession', async () => {
    await assert.rejects(
      verifySupersededMigrations(
        assessMigrationState(manifest, ledger(), 'uat'),
        async () => result
      ),
      /040 supersession blocked/
    )
  })
test('provider errors are replaced by non-content failure metadata', async () => {
  await assert.rejects(
    verifySupersededMigrations(
      assessMigrationState(manifest, ledger(), 'development'),
      async () => {
        throw Error('synthetic-private-error')
      }
    ),
    /^Error: Migration 040 supersession blocked: current verifier 041 must pass; no historical receipt was created$/
  )
})
for (const env of ['production', 'production-staging', 'environment-base'])
  test(`040 stays excluded from ${env}`, () => {
    const state = assessMigrationState(manifest, ledger(), env)
    assert.deepEqual(state.superseded, [])
    assert(!state.pending.some((m) => m.id === '040'))
  })
test('an existing 040 receipt still enforces its immutable checksum', () => {
  const entries = [...ledger(), receipt('040')]
  assert.deepEqual(
    assessMigrationState(manifest, entries, 'development').superseded,
    []
  )
  entries[3].checksum_sha256 = '0'.repeat(64)
  assert(
    assessMigrationState(manifest, entries, 'development').drifted.includes(
      '040'
    )
  )
})
test('invalid, backwards and environment-incompatible declarations are rejected', () => {
  for (const id of ['missing', '038', '042']) {
    const copy = structuredClone(manifest)
    copy.managedMigrations.find((m) => m.id === '040').supersededBy = id
    assert.throws(() => validateSupersessionRules(copy), /invalid supersededBy/)
  }
})

test('actual duplicate-policy replay rolls back and verified supersession preserves skills and ledger metadata', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
   CREATE ROLE mycaresight_app LOGIN NOSUPERUSER NOBYPASSRLS;
   CREATE ROLE mycaresight_jobs LOGIN NOSUPERUSER NOBYPASSRLS;
   CREATE TABLE caregiver_members(id uuid PRIMARY KEY,agency_id uuid NOT NULL,skills text[] DEFAULT '{}',updated_at timestamptz DEFAULT now());
   CREATE TABLE credential_catalog(id uuid PRIMARY KEY,agency_id uuid,credential_type text,scope text,is_active boolean,name text);
   CREATE TABLE caregiver_skill_assignments(id uuid PRIMARY KEY,agency_id uuid,caregiver_member_id uuid,credential_id uuid,verification_status text,verified_at timestamptz,updated_at timestamptz DEFAULT now());
   CREATE TABLE caregiver_credentials(id uuid PRIMARY KEY,agency_id uuid,caregiver_member_id uuid);
   CREATE TABLE audit_log(agency_id uuid,table_name text,record_id uuid,action text,details jsonb);
   CREATE FUNCTION skill_actor_is_platform_admin() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
   CREATE FUNCTION skill_actor_can_manage_agency(uuid) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
   CREATE FUNCTION skill_actor_is_caregiver(uuid,uuid) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
   INSERT INTO caregiver_members(id,agency_id) VALUES('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001');
   INSERT INTO credential_catalog VALUES('30000000-0000-4000-8000-000000000001',NULL,'skill','system',true,'Synthetic skill');
   INSERT INTO caregiver_skill_assignments(id,agency_id,caregiver_member_id,credential_id,verification_status) VALUES('40000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','self_reported');
  `)
    await db.transaction(async (tx) => {
      await tx.exec(
        await readFile(join(migrationsDirectory, migration('038').file), 'utf8')
      )
      await tx.exec(
        await readFile(join(migrationsDirectory, migration('041').file), 'utf8')
      )
      // Synthetic fixture receipts only; no live or adopted ledger is modified.
      for (const entry of ledger())
        await tx.query(
          'INSERT INTO schema_migrations(migration_id,file_name,checksum_sha256,target_environment,is_baseline) VALUES($1,$2,$3,$4,$5)',
          [
            entry.migration_id,
            entry.file_name ?? 'synthetic-baseline.sql',
            entry.checksum_sha256 ?? 'a'.repeat(64),
            'development',
            entry.is_baseline,
          ]
        )
    })
    const before = (
      await db.query('SELECT * FROM schema_migrations ORDER BY migration_id')
    ).rows
    await assert.rejects(
      db.transaction(async (tx) =>
        tx.exec(
          await readFile(
            join(migrationsDirectory, migration('040').file),
            'utf8'
          )
        )
      ),
      { code: '42710' }
    )
    const state = assessMigrationState(manifest, before, 'development')
    await db.transaction(async (tx) => {
      await tx.exec('SET TRANSACTION READ ONLY')
      await verifySupersededMigrations(
        state,
        async (m) =>
          (
            await tx.query(
              await readFile(join(migrationsDirectory, m.verifier), 'utf8')
            )
          ).rows
      )
    })
    assert.deepEqual(
      (await db.query('SELECT * FROM schema_migrations ORDER BY migration_id'))
        .rows,
      before
    )
    assert.deepEqual(
      (
        await db.query(
          'SELECT verification_status,verified_at FROM caregiver_skill_assignments'
        )
      ).rows,
      [{ verification_status: 'self_reported', verified_at: null }]
    )
    assert.deepEqual((await db.query('SELECT * FROM audit_log')).rows, [])
    await db.exec(
      'CREATE POLICY synthetic_drift ON caregiver_skill_assignments FOR SELECT TO mycaresight_app USING (true)'
    )
    await assert.rejects(
      verifySupersededMigrations(
        state,
        async (m) =>
          (
            await db.query(
              await readFile(join(migrationsDirectory, m.verifier), 'utf8')
            )
          ).rows
      ),
      /040 supersession blocked/
    )
  } finally {
    await db.close()
  }
})
