/** @jest-environment node */
import fs from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
let db:PGlite
const migration=fs.readFileSync(path.resolve('scripts/migrations/058-session-idle-deadlines.sql'),'utf8')
const verifier=fs.readFileSync(path.resolve('scripts/migrations/058-verify-session-idle-deadlines.sql'),'utf8')
beforeAll(async()=>{
  db=new PGlite()
  await db.exec(`CREATE ROLE mycaresight_schema_owner NOSUPERUSER NOBYPASSRLS;CREATE ROLE mycaresight_app NOSUPERUSER NOBYPASSRLS;
    ALTER SCHEMA public OWNER TO mycaresight_schema_owner;GRANT USAGE ON SCHEMA public TO mycaresight_app;
    SET ROLE mycaresight_schema_owner;
    CREATE TABLE auth_sessions(id integer PRIMARY KEY,last_seen_at timestamptz NOT NULL,expires_at timestamptz NOT NULL,revoked_at timestamptz);
    GRANT SELECT,INSERT,UPDATE ON auth_sessions TO mycaresight_app;
    INSERT INTO auth_sessions VALUES(1,now()-interval '60 minutes',now()+interval '7 hours',NULL),(2,now()-interval '10 minutes',now()+interval '7 hours',NULL);
    BEGIN;${migration}COMMIT;`)
},60000)
afterAll(async()=>{await db?.close()})
test('verifier returns one fully true row and migration preserves expired historical sessions',async()=>{
  const result=await db.query<Record<string,boolean>>(verifier)
  expect(result.rows).toHaveLength(1)
  expect(Object.values(result.rows[0]).every(value=>value===true)).toBe(true)
  expect((await db.query('SELECT id,idle_expires_at>now() AS valid FROM auth_sessions ORDER BY id')).rows).toEqual([{id:1,valid:false},{id:2,valid:true}])
})
test('legacy and current runtime activity both work without resurrecting an expired session',async()=>{
  await db.exec('SET ROLE mycaresight_app')
  await expect(db.exec('UPDATE auth_sessions SET last_seen_at=now() WHERE id=1')).rejects.toThrow('ended session')
  await expect(db.exec("UPDATE auth_sessions SET idle_expires_at=now()+interval '2 hours' WHERE id=1")).rejects.toThrow('ended session')
  await db.exec('UPDATE auth_sessions SET last_seen_at=now() WHERE id=2')
  const legacy=await db.query<{minutes:number}>('SELECT extract(epoch FROM idle_expires_at-last_seen_at)/60 AS minutes FROM auth_sessions WHERE id=2')
  expect(Number(legacy.rows[0].minutes)).toBe(45)
  await db.exec("UPDATE auth_sessions SET last_seen_at=now(),idle_expires_at=now()+interval '2 hours' WHERE id=2")
  const current=await db.query<{minutes:number}>('SELECT extract(epoch FROM idle_expires_at-last_seen_at)/60 AS minutes FROM auth_sessions WHERE id=2')
  expect(Number(current.rows[0].minutes)).toBe(120)
  await db.exec("INSERT INTO auth_sessions(id,last_seen_at,expires_at) VALUES(3,now(),now()+interval '1 minute')")
  expect((await db.query('SELECT idle_expires_at<=expires_at AS bounded FROM auth_sessions WHERE id=3')).rows[0]).toEqual({bounded:true})
  await db.exec("INSERT INTO auth_sessions(id,last_seen_at,expires_at,revoked_at) VALUES(4,now()-interval '1 minute',now()+interval '8 hours',now())")
  await expect(db.exec('UPDATE auth_sessions SET last_seen_at=now() WHERE id=4')).rejects.toThrow('ended session')
})
