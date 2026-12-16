// Installed Postgres.js + the actual contact synchronization repository.
// Synthetic, local PostgreSQL wire bridge only; never reads environment URLs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { createPostgresLoopback } from './postgres-loopback.mjs'
const { db, client, close, faults } = await createPostgresLoopback()
let transaction = null
const sql = new Proxy(client, {
  apply(_target, _this, args) {
    return (transaction ?? client)(...args)
  },
})
const actor = '78000000-0000-4000-8000-000000000001'
const agency = '78000000-0000-4000-8000-000000000002'
const other = '78000000-0000-4000-8000-000000000003'
try {
  await db.exec(`CREATE TABLE user_profiles(id uuid PRIMARY KEY,full_name text,phone text,email text);
    CREATE TABLE agency_admins(id uuid DEFAULT gen_random_uuid(),user_id uuid,agency_id uuid,contact_name text,contact_phone text,contact_email text,updated_at timestamptz);
    CREATE TABLE care_coordinators(id uuid DEFAULT gen_random_uuid(),user_id uuid,agency_id uuid,first_name text,last_name text,email text,updated_at timestamptz);
    CREATE TABLE caregiver_members(id uuid DEFAULT gen_random_uuid(),user_id uuid,agency_id uuid,first_name text,last_name text,phone text,email text,updated_at timestamptz);
    CREATE TABLE licensing_experts(id uuid DEFAULT gen_random_uuid(),user_id uuid,agency_id uuid,first_name text,last_name text,phone text,email text,updated_at timestamptz);
    CREATE TABLE agency_key_staff(id uuid DEFAULT gen_random_uuid(),user_profile_id uuid,agency_id uuid,full_legal_name text,telephone text,email text,updated_at timestamptz);
    CREATE TABLE audit_log(table_name text,record_id uuid,action text,performed_by_user_id uuid,details jsonb);
    INSERT INTO user_profiles VALUES('${actor}','Updated Synthetic','2025550100','synthetic@example.invalid');
    INSERT INTO agency_key_staff(user_profile_id,agency_id,full_legal_name) VALUES('${actor}','${agency}','Old synthetic'),('${actor}','${other}','Foreign preserved');`)
  const compiled = ts.transpileModule(
    readFileSync('src/lib/repositories/person-account-identity.ts', 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }
  ).outputText
  const loaded = { exports: {} }
  const requireModule = (name) => {
    if (name === 'server-only') return {}
    if (name === '@/db') return { __esModule: true, default: sql }
    throw new Error('Unexpected repository dependency')
  }
  vm.runInThisContext('(function(require,module,exports){' + compiled + '\n})')(
    requireModule,
    loaded,
    loaded.exports
  )
  await client.begin(async (tx) => {
    transaction = tx
    try {
      await tx`SELECT set_config('app.current_user_id',${actor},true)`
      await loaded.exports.synchronizeAccountContacts(
        actor,
        ['full_name', 'phone'],
        undefined,
        agency
      )
    } finally {
      transaction = null
    }
  })
  const own =
    await client`SELECT full_legal_name FROM agency_key_staff WHERE agency_id=${agency}::uuid`
  const foreign =
    await client`SELECT full_legal_name FROM agency_key_staff WHERE agency_id=${other}::uuid`
  assert.equal(own[0].full_legal_name, 'Updated Synthetic')
  assert.equal(foreign[0].full_legal_name, 'Foreign preserved')
  const audits =
    await client`SELECT jsonb_typeof(details) AS type,details->>'operation' AS operation FROM audit_log`
  assert.equal(audits.length, 1)
  assert.equal(audits[0].type, 'object')
  assert.equal(audits[0].operation, 'account_contact_sync')
  assert.equal(faults.length, 0)
  console.log(
    'actual-driver contact checks passed: scoped mirrors and native JSON audit recordsets'
  )
} finally {
  await close()
}
