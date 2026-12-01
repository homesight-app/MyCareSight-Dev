// Synthetic loopback protocol bridge: exercise the installed Postgres.js parser
// against in-memory PostgreSQL, without any environment URL or cloud access.
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import postgres from 'postgres'
import { extractVerifierRows, validateVerifierRows } from '../../../scripts/database-migrations/migration-control.mjs'

const db = new PGlite()
await db.waitReady
const sockets = new Set()
const faults = []
function message(type, payload) {
  const header = Buffer.alloc(5)
  header.write(type); header.writeInt32BE(payload.length + 4, 1)
  return Buffer.concat([header, payload])
}
function startupReply() {
  const integer = n => { const data = Buffer.alloc(4); data.writeInt32BE(n); return data }
  return Buffer.concat([
    message('R', integer(0)),
    ...[['server_version','17.0'],['client_encoding','UTF8'],['standard_conforming_strings','on']]
      .map(([key,value]) => message('S',Buffer.from(`${key}\0${value}\0`))),
    message('K',Buffer.concat([integer(123),integer(456)])),
    message('Z',Buffer.from('I')),
  ])
}
const server = createServer(socket => {
  sockets.add(socket); socket.on('close',() => sockets.delete(socket))
  socket.on('error',() => {})
  let buffer=Buffer.alloc(0), started=false, queue=Promise.resolve()
  socket.on('data', chunk => {
    buffer=Buffer.concat([buffer,chunk])
    while (buffer.length >= (started ? 5 : 4)) {
      const length=started ? buffer.readInt32BE(1)+1 : buffer.readInt32BE(0)
      if (buffer.length<length) break
      const packet=buffer.subarray(0,length); buffer=buffer.subarray(length)
      if (!started) { started=true; socket.write(startupReply()); continue }
      if (packet[0]===88) { socket.end(); continue }
      queue=queue.then(async () => { socket.write(await db.execProtocolRaw(packet)) })
        .catch(error => { faults.push(error); socket.destroy() })
    }
  })
})
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
const client=postgres({host:'127.0.0.1',port:server.address().port,user:'synthetic',database:'synthetic',
  ssl:false,max:1,prepare:false,fetch_types:false,connect_timeout:5,onnotice:()=>{}})
const expectations={allBooleansTrue:true,zeroColumns:['pending_count']}
function verify(raw, expected=expectations, id='synthetic') {
  validateVerifierRows(extractVerifierRows(raw,id),expected,id)
}
try {
  verify(await client.unsafe('SELECT true assertion_ok, 0 pending_count'))
  const multi=await client.unsafe('DO $$ BEGIN NULL; END $$; SELECT true assertion_ok, 0 pending_count')
  assert.ok(multi.every(Array.isArray))
  assert.throws(()=>validateVerifierRows(Array.from(multi),expectations,'047'),/exactly one row/)
  verify(multi)
  for (const [sql,pattern] of [
    ['DO $$ BEGIN NULL; END $$; SELECT false assertion_ok, 0 pending_count',/assertion_ok/],
    ['DO $$ BEGIN NULL; END $$; SELECT true assertion_ok, 1 pending_count',/pending_count/],
    ['SELECT true assertion_ok, 0 pending_count WHERE false',/exactly one row/],
    ['SELECT true assertion_ok, 0 pending_count FROM generate_series(1,2)',/exactly one row/],
    ['DO $$ BEGIN NULL; END $$',/exactly one row/],
    ['SELECT false assertion_ok; SELECT true assertion_ok',/one assertion result set/],
    ['SELECT false assertion_ok WHERE false; SELECT true assertion_ok',/one assertion result set/],
  ]) {
    const raw=await client.unsafe(sql)
    assert.throws(()=>verify(raw),pattern)
  }
  assert.throws(()=>verify([{assertion_ok:true},[]]),/mixed result shapes/)
  assert.throws(()=>verify([null]),/unsupported assertion row/)

  await db.exec(`CREATE ROLE mycaresight_schema_owner NOLOGIN NOBYPASSRLS;
    CREATE ROLE mycaresight_app NOBYPASSRLS; CREATE ROLE mycaresight_jobs NOBYPASSRLS;
    ALTER SCHEMA public OWNER TO mycaresight_schema_owner;
    SET ROLE mycaresight_schema_owner;
    CREATE TABLE agency_lead_stages(id uuid PRIMARY KEY,agency_id uuid,key text,label text,
      is_entry boolean DEFAULT false,is_won boolean DEFAULT false,is_lost boolean DEFAULT false);
    CREATE TABLE leads(id uuid PRIMARY KEY,agency_id uuid,lead_type text,stage text);
    CREATE TABLE patients(id uuid PRIMARY KEY,agency_id uuid,status text DEFAULT 'active',created_at timestamptz DEFAULT now(),
      CONSTRAINT patients_status_check CHECK(status IN ('active','inactive','pending')));
    CREATE TABLE internal_notes(id uuid PRIMARY KEY,subject_type text);
    CREATE TABLE audit_log(agency_id uuid,table_name text,record_id uuid,action text,performed_by_user_id uuid,details jsonb);
    CREATE TABLE schema_migrations(migration_id text PRIMARY KEY);
    RESET ROLE;
    INSERT INTO agency_lead_stages(id,agency_id,key,label,is_won) VALUES
      ('98000000-0000-4000-8000-000000000001','98000000-0000-4000-8000-000000000002','closed_won','Synthetic outcome',true);
    INSERT INTO patients(id,agency_id,status) VALUES
      ('98000000-0000-4000-8000-000000000003','98000000-0000-4000-8000-000000000002','pending');
    ALTER TABLE agency_lead_stages ENABLE ROW LEVEL SECURITY; ALTER TABLE agency_lead_stages FORCE ROW LEVEL SECURITY;
    ALTER TABLE leads ENABLE ROW LEVEL SECURITY; ALTER TABLE leads FORCE ROW LEVEL SECURITY;
    ALTER TABLE patients ENABLE ROW LEVEL SECURITY; ALTER TABLE patients FORCE ROW LEVEL SECURITY;
    ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY; ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`)
  const read=name=>readFile(new URL('../../../scripts/migrations/'+name,import.meta.url),'utf8')
  const manifest=JSON.parse(await readFile(new URL('../../../scripts/database-migrations/manifest.json',import.meta.url),'utf8'))
  const m047=manifest.managedMigrations.find(m=>m.id==='047')
  const sql047=await read(m047.file), verifier047=await read(m047.verifier)
  await assert.rejects(client.begin(async tx=>{
    await tx.unsafe('SET LOCAL ROLE mycaresight_schema_owner')
    await tx.unsafe(sql047)
    const raw=await tx.unsafe(verifier047.replace("current_user = 'mycaresight_schema_owner' AS execution_role_ok",'false AS execution_role_ok'))
    verify(raw,m047.verifierExpectations,'047')
    await tx.unsafe("INSERT INTO schema_migrations VALUES ('047')")
  }),/execution_role_ok/)
  assert.equal((await db.query('SELECT key FROM agency_lead_stages')).rows[0].key,'closed_won')
  assert.equal((await db.query('SELECT count(*)::int n FROM schema_migrations')).rows[0].n,0)
  assert.equal((await db.query("SELECT count(*)::int n FROM pg_policies WHERE policyname LIKE 'outcomes_047_%'")).rows[0].n,0)

  for(const id of ['047','048']) {
    const migration=manifest.managedMigrations.find(m=>m.id===id)
    await client.begin(async tx=>{
      await tx.unsafe('SET LOCAL ROLE mycaresight_schema_owner')
      await tx.unsafe(await read(migration.file))
      const raw=await tx.unsafe(await read(migration.verifier))
      assert.ok(raw.every(Array.isArray),`${id} must reproduce the installed driver's multiple results`)
      assert.throws(()=>validateVerifierRows(Array.from(raw),migration.verifierExpectations,id),/exactly one row/)
      verify(raw,migration.verifierExpectations,id)
      await tx.unsafe(`INSERT INTO schema_migrations VALUES ('${id}')`)
    })
  }
  assert.deepEqual((await db.query('SELECT migration_id FROM schema_migrations ORDER BY migration_id')).rows,
    [{migration_id:'047'},{migration_id:'048'}])
  assert.equal((await db.query('SELECT status FROM patients')).rows[0].status,'in_progress')
  assert.deepEqual(faults,[])
  process.stdout.write('actual-driver checks passed: single/multiple results, fail-closed assertions, rollback, 047 and 048\n')
} finally {
  await client.end({timeout:1})
  for(const socket of sockets) socket.destroy()
  await new Promise(resolve=>server.close(resolve))
  await db.close()
}
