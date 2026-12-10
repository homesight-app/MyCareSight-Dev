/** @jest-environment node */
import fs from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const migration = fs.readFileSync('scripts/migrations/059-append-only-audit-history.sql', 'utf8')
const verifier = fs.readFileSync('scripts/migrations/059-verify-append-only-audit-history.sql', 'utf8')
let db: PGlite
beforeEach(async () => {
  db = new PGlite()
  await db.exec(`CREATE ROLE mycaresight_schema_owner NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE mycaresight_app NOSUPERUSER NOBYPASSRLS; CREATE ROLE mycaresight_jobs NOSUPERUSER NOBYPASSRLS;
    ALTER SCHEMA public OWNER TO mycaresight_schema_owner;
    GRANT USAGE ON SCHEMA public TO mycaresight_app,mycaresight_jobs;
    SET ROLE mycaresight_schema_owner;
    CREATE TABLE audit_log(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,patient_id uuid,table_name text NOT NULL,
      record_id uuid,action text NOT NULL,performed_by_user_id uuid,details jsonb,created_at timestamptz NOT NULL DEFAULT now());
    GRANT ALL ON audit_log TO mycaresight_app,mycaresight_jobs;
    INSERT INTO audit_log(table_name,action,details) VALUES('synthetic','READ','{"operation":"synthetic"}');`)
}, 60000)
afterEach(async () => { await db?.close() })
const apply = async () => {
  try { await db.exec(`BEGIN;${migration}COMMIT;`) }
  catch (error) { await db.exec('ROLLBACK'); throw error }
}

test.each([false, true])('migration preserves existing audit RLS flags (%s) and allowed inserts/reads', async rls => {
  if (rls) await db.exec(`ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
    CREATE POLICY owner_access ON audit_log TO mycaresight_schema_owner USING(true) WITH CHECK(true);
    CREATE POLICY runtime_access ON audit_log TO mycaresight_app,mycaresight_jobs USING(true) WITH CHECK(true);`)
  await apply()
  const result = await db.query<Record<string, boolean>>(verifier)
  expect(result.rows).toHaveLength(1)
  expect(Object.values(result.rows[0]).every(value => value === true)).toBe(true)
  expect((await db.query('SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=\'public.audit_log\'::regclass')).rows)
    .toEqual([{ relrowsecurity: rls, relforcerowsecurity: rls }])
  for (const role of ['mycaresight_app', 'mycaresight_jobs']) {
    await db.exec(`SET ROLE ${role};INSERT INTO audit_log(table_name,action) VALUES('synthetic','INSERT')`)
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM audit_log')).rows[0].n).toBeGreaterThan(1)
  }
})

test('runtime mutations are denied and the ALWAYS statement guard also protects owner-originated changes', async () => {
  await apply()
  for (const role of ['mycaresight_app', 'mycaresight_jobs', 'mycaresight_schema_owner']) {
    await db.exec(`SET ROLE ${role}`)
    for (const statement of ["UPDATE audit_log SET action='EDIT'", 'DELETE FROM audit_log', 'TRUNCATE audit_log']) {
      await expect(db.exec(statement)).rejects.toMatchObject({ code: role === 'mycaresight_schema_owner' ? '55000' : '42501' })
    }
  }
  expect((await db.query('SELECT action,details FROM audit_log')).rows).toEqual([{ action: 'READ', details: { operation: 'synthetic' } }])
})

test('table and column-level runtime/PUBLIC update grants are removed without replacing read/insert grants', async () => {
  await db.exec('GRANT UPDATE(details) ON audit_log TO PUBLIC;GRANT UPDATE(action) ON audit_log TO mycaresight_app')
  await apply()
  expect((await db.query("SELECT has_any_column_privilege('mycaresight_app','audit_log','UPDATE') AS updatable, has_table_privilege('mycaresight_app','audit_log','INSERT') AS insertable")).rows)
    .toEqual([{ updatable: false, insertable: true }])
})

test('unexpected inherited mutation privileges fail and roll back the migration rather than weakening the verifier', async () => {
  await db.exec(`RESET ROLE;CREATE ROLE synthetic_audit_writer;GRANT synthetic_audit_writer TO mycaresight_app;
    ALTER ROLE mycaresight_app INHERIT;SET ROLE mycaresight_schema_owner;GRANT DELETE ON audit_log TO synthetic_audit_writer;`)
  await expect(apply()).rejects.toThrow('inspect inherited grants')
  expect((await db.query("SELECT to_regprocedure('public.reject_audit_history_mutation()') IS NULL AS rolled_back")).rows)
    .toEqual([{ rolled_back: true }])
  expect((await db.query("SELECT has_table_privilege('mycaresight_app','audit_log','DELETE') AS original_grant")).rows)
    .toEqual([{ original_grant: true }])
})

test('runtime membership in the schema-owner role blocks migration before changing audit history', async () => {
  await db.exec('RESET ROLE;GRANT mycaresight_schema_owner TO mycaresight_app;SET ROLE mycaresight_schema_owner')
  await expect(apply()).rejects.toThrow('isolated restricted runtime roles')
  expect((await db.query('SELECT count(*)::int AS n FROM audit_log')).rows).toEqual([{ n: 1 }])
})

test('the optional jobs role can be absent without blocking application audit protection', async () => {
  await db.exec('RESET ROLE;DROP OWNED BY mycaresight_jobs;DROP ROLE mycaresight_jobs;SET ROLE mycaresight_schema_owner')
  await apply()
  const result = await db.query<Record<string, boolean>>(verifier)
  expect(result.rows).toHaveLength(1)
  expect(Object.values(result.rows[0]).every(value => value === true)).toBe(true)
})

test('an unexpected audit-table owner blocks migration without changing history', async () => {
  await db.exec('RESET ROLE;ALTER TABLE audit_log OWNER TO postgres;SET ROLE mycaresight_schema_owner')
  await expect(apply()).rejects.toThrow('isolated owner of public.audit_log')
  await db.exec('RESET ROLE')
  expect((await db.query("SELECT to_regprocedure('public.reject_audit_history_mutation()') IS NULL AS unchanged")).rows)
    .toEqual([{ unchanged: true }])
  expect((await db.query('SELECT action FROM audit_log')).rows).toEqual([{ action: 'READ' }])
})
