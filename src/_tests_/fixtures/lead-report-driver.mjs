// Actual repository + installed Postgres.js, backed only by synthetic PGlite.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'
import { createPostgresLoopback } from './postgres-loopback.mjs'

const { db, client, faults, close } = await createPostgresLoopback()
const require = createRequire(import.meta.url)
const actorId = '91000000-0000-4000-8000-000000000001'
let transaction = null
const sql = new Proxy(client, {
  apply(_target, _this, args) { return (transaction ?? client)(...args) },
})
const diagnostics = []
const modules = {
  'server-only': {},
  '@/db': {
    __esModule: true, default: sql,
    withActorContext: async (user, run) => client.begin(async tx => {
      transaction = tx
      try {
        await tx`SELECT set_config('app.current_user_id',${user},true)`
        return await run()
      } finally { transaction = null }
    }),
  },
  '@/lib/auth': { getSession: async () => ({ user: { id: actorId }, profile: { role: 'admin' } }) },
  '@/lib/observability/database-diagnostics': {
    reportDatabaseDiagnostic: (_stage, _outcome, error) => diagnostics.push(error.code ?? 'UNCLASSIFIED'),
  },
}
const cache = new Map()
function load(name) {
  if (modules[name]) return modules[name]
  if (!name.startsWith('.') && !name.startsWith('@/')) return require(name)
  const file = name.startsWith('@/')
    ? resolve('src', name.slice(2) + '.ts')
    : resolve('src/lib/repositories', name + '.ts')
  if (cache.has(file)) return cache.get(file).exports
  const loadedModule = { exports: {} }
  cache.set(file, loadedModule)
  const source = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText
  vm.runInThisContext('(function(require,module,exports){' + source + '\n})', { filename: file })(load, loadedModule, loadedModule.exports)
  return loadedModule.exports
}

try {
  await db.exec(`CREATE TABLE user_profiles(id uuid PRIMARY KEY,role text,is_active boolean);
    CREATE TABLE audit_log(table_name text,record_id uuid,action text,performed_by_user_id uuid,details jsonb);
    CREATE TABLE leads(id uuid DEFAULT gen_random_uuid(),lead_type text,stage text,status text,price numeric,
      service_type text,created_at timestamptz,retainer_paid_date date,retainer_amount numeric,
      installments integer,installment_amount numeric,contact_first_name text,contact_last_name text,
      company_name text,signed_date date);
    INSERT INTO leads(lead_type,stage,status,price,service_type,created_at) VALUES
      ('agency','signed','active',100,'other','2026-12-03T12:00:00Z'),
      ('agency','lost','archived',200,'non_skilled','2026-12-16T12:00:00Z'),
      ('agency','signed','active',300,'other','2026-12-31T23:59:59.999Z'),
      ('agency','new','active',0,'other','2026-11-30T23:59:59.999Z'),
      ('agency','new','active',0,'other','2027-01-01T00:00:00Z'),
      ('patient','closed_signed','active',999999,'other','2026-12-03T12:00:00Z');`)
  await db.query("INSERT INTO user_profiles VALUES($1,'admin',true)", [actorId])
  const report = load('@/lib/repositories/lead-report-reads')
  const start = '2026-12-01T00:00:00.000Z', end = '2026-12-31T23:59:59.999Z'
  const buckets = [
    { start, end: '2026-12-15T23:59:59.999Z', label: 'First half' },
    { start: '2026-12-16T00:00:00.000Z', end, label: 'Second half' },
  ]
  // The old binding reproduces the production symptom with the real serializer.
  await assert.rejects(client`SELECT * FROM jsonb_to_recordset(${JSON.stringify(buckets)}::jsonb)
    AS bucket(start timestamptz,"end" timestamptz,label text)`, { code: '22023' })
  const result = await report.readLeadSummary({ start, end, buckets })
  assert.equal(result.total, 3)
  assert.equal(result.won, 2)
  assert.equal(result.lost, 1)
  assert.equal(result.activeLeads, 2)
  assert.equal(result.archivedLeads, 1)
  assert.deepEqual(result.bars.map(row => row.count), [1, 2])
  assert.equal(result.serviceTypeBreakdown.reduce((sum, row) => sum + row.value, 0), 600)
  assert.equal((await report.readPipelineReport()).totalLeads, 5)
  assert.equal((await report.readRevenueReport()).totalDeals, 2)
  for (const [periodStart, periodEnd] of [
    ['2026-12-01T00:00:00.000Z', '2026-12-07T23:59:59.999Z'],
    ['2026-12-14T00:00:00.000Z', '2026-12-20T23:59:59.999Z'],
    ['2026-12-05T00:00:00.000Z', '2026-12-25T23:59:59.999Z'],
    ['2026-10-01T00:00:00.000Z', '2026-10-31T23:59:59.999Z'],
  ]) {
    const period = await report.readLeadSummary({ start: periodStart, end: periodEnd,
      buckets: [{ start: periodStart, end: periodEnd, label: 'Synthetic period' }] })
    assert.equal(period.total, period.bars[0].count)
  }
  assert.deepEqual((await report.readLeadSummary({ start, end, buckets: [] })).bars, [])
  const audits = await client`SELECT details FROM audit_log`
  assert.ok(audits.length > 0)
  assert.ok(audits.every(row => typeof row.details === 'object' && row.details.operation.startsWith('lead_')))
  assert.deepEqual(diagnostics, [])

  await db.exec("UPDATE user_profiles SET role='company_owner'")
  await assert.rejects(report.readLeadSummary({ start, end, buckets }), /Unable to load lead report/)
  await db.exec("UPDATE user_profiles SET role='admin',is_active=false")
  await assert.rejects(report.readLeadSummary({ start, end, buckets }), /Unable to load lead report/)
  await db.exec(`UPDATE user_profiles SET is_active=true;
    CREATE FUNCTION reject_report_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic audit outage'; END $$;
    CREATE TRIGGER reject_report_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION reject_report_audit()`)
  await assert.rejects(report.readLeadSummary({ start, end, buckets }), /Unable to load lead report/)
  assert.equal((await client`SELECT count(*)::integer AS n FROM audit_log`)[0].n, audits.length)
  assert.deepEqual(faults, [])
  process.stdout.write('lead report actual-driver checks passed: JSON binding, periods, empty results, audit objects and authorization\n')
} finally { await close() }
