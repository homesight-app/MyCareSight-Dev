/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm'

const root = process.cwd()
const read = (file: string) => readFileSync(path.join(root, file), 'utf8')
const manifest = JSON.parse(read('scripts/database-migrations/manifest.json'))
const migration = manifest.managedMigrations.find((row: { id: string }) => row.id === '047')
const manualSql = read('scripts/manual/agency-lead-outcomes/001-rename-labels.sql')
let db: PGlite, fixtureDatabase: string
let control: any
let forceVerifierFailure = false

beforeAll(async () => {
  const moduleUrl = pathToFileURL(path.join(root, 'scripts/database-migrations/migration-control.mjs')).href
  const context = createContext({ process: { env: {} }, URL, Error })
  const source = new SourceTextModule(read('scripts/database-migrations/migration-control.mjs'), {
    context, initializeImportMeta: meta => { meta.url = moduleUrl },
  })
  const builtins: Record<string, Record<string, unknown>> = {
    'node:crypto': { createHash }, 'node:fs/promises': { readFile, readdir },
    'node:path': { dirname: path.dirname, join: path.join, resolve: path.resolve }, 'node:url': { fileURLToPath },
  }
  await source.link(async name => new SyntheticModule(Object.keys(builtins[name]), function () {
    for (const [key, value] of Object.entries(builtins[name])) this.setExport(key, value)
  }, { context }))
  await source.evaluate()
  control = source.namespace
  db = new PGlite()
  fixtureDatabase = (await db.query<{ name: string }>('SELECT current_database() AS name')).rows[0].name
  await db.exec(`
    CREATE ROLE mycaresight_app LOGIN NOBYPASSRLS;
    CREATE ROLE mycaresight_jobs LOGIN NOBYPASSRLS;
    CREATE ROLE mycaresight_schema_owner NOLOGIN NOBYPASSRLS;
    CREATE ROLE mycaresight_migrator LOGIN NOINHERIT NOBYPASSRLS;
    GRANT mycaresight_schema_owner TO mycaresight_migrator;
    GRANT USAGE, CREATE ON SCHEMA public TO mycaresight_schema_owner;
    SET neon.branch_id = 'br-synthetic-outcomes';
  `)
}, 60000)

beforeEach(async () => {
  forceVerifierFailure = false
  await db.exec(`
    SET ROLE mycaresight_schema_owner;
    CREATE TABLE agency_lead_stages(id integer PRIMARY KEY, agency_id text, key text, label text,
      is_entry boolean DEFAULT false, is_won boolean DEFAULT false, is_lost boolean DEFAULT false,
      sort_order integer DEFAULT 0, UNIQUE(agency_id,key));
    CREATE TABLE leads(id integer PRIMARY KEY, agency_id text, lead_type text, stage text);
    CREATE TABLE audit_log(agency_id text, table_name text, record_id integer, action text, performed_by_user_id uuid, details jsonb);
    INSERT INTO agency_lead_stages(id,agency_id,key,label,is_won,is_lost) VALUES
      (1,'synthetic-agency','closed_won','Closed - Won',true,false),
      (2,'synthetic-agency','closed_lost','Closed - Lost',false,true);
    INSERT INTO leads VALUES (3,'synthetic-agency','patient','closed_won'),(4,'synthetic-agency','patient','closed_lost');
    ALTER TABLE agency_lead_stages ENABLE ROW LEVEL SECURITY;
    ALTER TABLE agency_lead_stages FORCE ROW LEVEL SECURITY;
    ALTER TABLE leads ENABLE ROW LEVEL SECURITY;
    ALTER TABLE leads FORCE ROW LEVEL SECURITY;
    ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
    ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
    BEGIN;
    ${read('scripts/migrations/038-database-migration-ledger.sql')}
    COMMIT;
  `)
  for (const entry of manifest.managedMigrations.filter((row: any) => row.id !== '047' && row.environments.includes('development'))) {
    await db.query(`INSERT INTO schema_migrations(migration_id,file_name,checksum_sha256,target_environment) VALUES ($1,$2,$3,'development')`, [entry.id, entry.file, entry.checksumSha256])
  }
  await db.query(`INSERT INTO schema_migrations(migration_id,file_name,checksum_sha256,target_environment,is_baseline) VALUES ($1,'synthetic-reviewed-baseline',$2,'development',true)`, [manifest.legacyBaseline.recordId, manifest.legacyBaseline.inventoryChecksumSha256])
  await db.exec('RESET ROLE')
})

afterEach(async () => {
  if (!db) return
  await db.exec(`ROLLBACK; SET SESSION AUTHORIZATION postgres; SET ROLE postgres;
    DROP TABLE IF EXISTS pg_temp.outcomes_047_verification;
    DROP TABLE schema_migrations, agency_lead_stages, leads, audit_log;
    DROP FUNCTION public.prevent_schema_migration_mutation();`)
})
afterAll(async () => { await db?.close() })

/** Executes the actual CLI/transaction/verifier/ledger path with only the transport replaced. */
async function applyThroughRunner() {
  await db.exec('SET SESSION AUTHORIZATION postgres; SET ROLE postgres; SET SESSION AUTHORIZATION mycaresight_migrator; SET ROLE mycaresight_migrator')
  const messages: string[] = []
  const fixtureProcess = { argv: ['node', 'cli.mjs', 'apply'], exitCode: 0 }
  const context = createContext({ process: fixtureProcess, performance, Error, console: {
    log: (value: unknown) => messages.push(String(value)), error: (value: unknown) => messages.push(String(value)),
  } })
  const tag = Object.assign(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.reduce((sql, part, index) => sql + part + (index < values.length ? '$' + (index + 1) : ''), '')
      return (await db.query(query, values)).rows
    },
    {
      json: (value: unknown) => JSON.stringify(value),
      unsafe: async (sql: string) => {
        const results = (await db.exec(sql)).map(result => Object.assign(result.rows, { columns: result.fields }))
        return results.length === 1 ? results[0] : results
      },
      begin: async (run: (transaction: unknown) => Promise<unknown>) => {
        await db.exec('BEGIN')
        try { const result = await run(tag); await db.exec('COMMIT'); return result }
        catch (error) { await db.exec('ROLLBACK'); throw error }
      },
      end: async () => {},
    }
  )
  const environment = {
    MIGRATION_ENVIRONMENT: 'development',
    DATABASE_MIGRATION_URL: 'postgresql://mycaresight_migrator:synthetic@expected.example/' + fixtureDatabase,
    MIGRATION_EXPECTED_HOST: 'expected.example', MIGRATION_EXPECTED_DATABASE: fixtureDatabase,
    MIGRATION_EXPECTED_BRANCH_ID: 'br-synthetic-outcomes', MIGRATION_RELEASE_SHA: 'c'.repeat(40),
  }
  const modules: Record<string, Record<string, unknown>> = {
    'node:fs/promises': { readFile }, 'node:path': { join: path.join }, postgres: { default: () => tag },
    './migration-control.mjs': {
      // Use the actual module's exports so new runner dependencies remain covered.
      // Only target configuration and the deliberate verifier failure are replaced.
      ...control,
      readTargetConfiguration: () => control.readTargetConfiguration(environment),
      validateVerifierRows: (...args: unknown[]) => {
        control.validateVerifierRows(...args)
        if (forceVerifierFailure) throw new Error('Synthetic verifier failure')
      },
    },
  }
  const cli = new SourceTextModule(read('scripts/database-migrations/cli.mjs'), { context })
  await cli.link(async name => {
    const exports = modules[name]
    if (!exports) throw new Error('Unexpected CLI dependency in synthetic harness')
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value)
    }, { context })
  })
  await cli.evaluate()
  await db.exec('SET SESSION AUTHORIZATION postgres; SET ROLE postgres')
  return { exitCode: fixtureProcess.exitCode, messages }
}

test('registered migration uses the real runner to migrate, verify and ledger before commit, then skips reruns', async () => {
  const result = await applyThroughRunner()
  expect(result.messages.join('\n')).toContain('applied 047')
  expect(result.exitCode).toBe(0)
  expect((await db.query('SELECT migration_id,file_name,checksum_sha256,release_sha,target_environment FROM schema_migrations WHERE migration_id=$1', ['047'])).rows).toEqual([{
    migration_id: '047', file_name: migration.file, checksum_sha256: migration.checksumSha256,
    release_sha: 'c'.repeat(40), target_environment: 'development',
  }])
  expect((await db.query('SELECT stage FROM leads ORDER BY id')).rows).toEqual([{ stage: 'closed_signed' }, { stage: 'closed_not_signed' }])
  expect((await db.query("SELECT count(*)::int AS count FROM pg_policies WHERE policyname LIKE 'outcomes_047_%'")).rows[0]).toEqual({ count: 0 })
  expect((await db.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid IN ('public.agency_lead_stages'::regclass,'public.leads'::regclass,'public.audit_log'::regclass)")).rows).toEqual([
    { relrowsecurity: true, relforcerowsecurity: true }, { relrowsecurity: true, relforcerowsecurity: true }, { relrowsecurity: true, relforcerowsecurity: true },
  ])
  expect((await db.query("SELECT to_regclass('pg_temp.outcomes_047_verification') IS NULL AS cleared")).rows[0]).toEqual({ cleared: true })
  expect((await db.query('SELECT count(*)::int AS count FROM audit_log')).rows[0]).toEqual({ count: 4 })
  expect((await applyThroughRunner()).messages.join('\n')).toContain('no pending migrations')
  expect((await db.query('SELECT count(*)::int AS count FROM audit_log')).rows[0]).toEqual({ count: 4 })
})

test('Dev already changed by the exact manual script gains one verified ledger row without duplicate data/audit writes', async () => {
  await db.exec(manualSql)
  const auditBefore = (await db.query('SELECT count(*)::int AS count FROM audit_log')).rows
  expect((await applyThroughRunner()).exitCode).toBe(0)
  expect((await db.query('SELECT count(*)::int AS count FROM audit_log')).rows).toEqual(auditBefore)
  expect((await db.query("SELECT count(*)::int AS count FROM schema_migrations WHERE migration_id='047'")).rows[0]).toEqual({ count: 1 })
})

test('the runner also completes the earlier label-only manual state before recording 047', async () => {
  await db.exec("UPDATE agency_lead_stages SET label=CASE WHEN is_won THEN 'Signed' ELSE 'Not Signed' END")
  expect((await applyThroughRunner()).exitCode).toBe(0)
  expect((await db.query('SELECT stage FROM leads ORDER BY id')).rows).toEqual([{ stage: 'closed_signed' }, { stage: 'closed_not_signed' }])
  expect((await db.query("SELECT count(*)::int AS count FROM schema_migrations WHERE migration_id='047'")).rows[0]).toEqual({ count: 1 })
})

test('an operator-reported manual apply is not accepted blindly when the final data is invalid', async () => {
  await db.exec(manualSql)
  await db.exec('UPDATE agency_lead_stages SET is_entry=true WHERE id=1')
  const result = await applyThroughRunner()
  expect(result.exitCode).toBe(1)
  expect(result.messages.join('\n')).toContain('ambiguous stage flags')
  expect((await db.query("SELECT count(*)::int AS count FROM schema_migrations WHERE migration_id='047'")).rows[0]).toEqual({ count: 0 })
})

test.each(['verifier', 'ledger'])('%s failure rolls back data, temporary policies and migration receipt together', async failure => {
  if (failure === 'verifier') forceVerifierFailure = true
  else await db.exec("ALTER TABLE schema_migrations ADD CONSTRAINT synthetic_ledger_failure CHECK (migration_id <> '047')")
  expect((await applyThroughRunner()).exitCode).toBe(1)
  expect((await db.query('SELECT stage FROM leads WHERE id=3')).rows[0]).toEqual({ stage: 'closed_won' })
  expect((await db.query("SELECT count(*)::int AS count FROM schema_migrations WHERE migration_id='047'")).rows[0]).toEqual({ count: 0 })
  expect((await db.query("SELECT count(*)::int AS count FROM pg_policies WHERE policyname LIKE 'outcomes_047_%'")).rows[0]).toEqual({ count: 0 })
  expect((await db.query('SELECT count(*)::int AS count FROM audit_log')).rows[0]).toEqual({ count: 0 })
})
