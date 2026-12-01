/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const update = readFileSync(path.join(process.cwd(), 'scripts/manual/agency-lead-outcomes/001-rename-labels.sql'), 'utf8')
const verify = readFileSync(path.join(process.cwd(), 'scripts/manual/agency-lead-outcomes/002-verify-labels.sql'), 'utf8')
let db: PGlite
beforeAll(async () => { db = new PGlite() }, 60000)
beforeEach(async () => {
  await db.exec(`
    CREATE TABLE agency_lead_stages(id integer PRIMARY KEY, agency_id text, key text, label text,
      is_entry boolean DEFAULT false, is_won boolean DEFAULT false, is_lost boolean DEFAULT false, sort_order integer,
      UNIQUE(agency_id,key));
    CREATE UNIQUE INDEX synthetic_one_won ON agency_lead_stages(agency_id) WHERE is_won;
    CREATE UNIQUE INDEX synthetic_one_lost ON agency_lead_stages(agency_id) WHERE is_lost;
    CREATE TABLE audit_log(agency_id text, table_name text, record_id integer, action text, performed_by_user_id uuid, details jsonb);
    CREATE TABLE leads(id integer, agency_id text, lead_type text, stage text, status text DEFAULT 'active', updated_at timestamptz DEFAULT '2026-01-01T00:00:00Z');
    INSERT INTO agency_lead_stages(id,agency_id,key,label,is_won,is_lost,sort_order) VALUES
      (1,'synthetic-a','closed_won','Closed - Won',true,false,90),
      (2,'synthetic-a','closed_lost','Closed - Lost',false,true,91),
      (3,'synthetic-b','closed_won','Closed - Won',true,false,90),
      (4,'synthetic-b','closed_lost','Closed - Lost',false,true,91),
      (5,'synthetic-a','quoted','Synthetic custom label',false,false,20);
    INSERT INTO leads(id,agency_id,lead_type,stage,status) VALUES
      (1,'synthetic-a','patient','closed_won','active'),(2,'synthetic-a','patient','closed_won','archived'),
      (3,'synthetic-a','patient','closed_lost','active'),(4,'synthetic-b','patient','closed_lost','active'),
      (5,NULL,'agency','signed','active'),(6,'synthetic-a','patient','quoted','active'),
      (7,NULL,'agency','closed_won','active');
  `)
})
afterEach(async () => { await db.exec('ROLLBACK; RESET ROLE; DROP TABLE leads, audit_log, agency_lead_stages;') })
afterAll(async () => { await db.close() })

test('the exact operator script migrates codes/labels and every affected agency lead atomically; reruns write nothing', async () => {
  const before = (await db.query('SELECT id,agency_id,is_entry,is_won,is_lost,sort_order FROM agency_lead_stages ORDER BY id')).rows
  const leadMetadata = (await db.query('SELECT id,agency_id,lead_type,status,updated_at FROM leads ORDER BY id')).rows
  await db.exec(update)
  expect((await db.query('SELECT id,agency_id,is_entry,is_won,is_lost,sort_order FROM agency_lead_stages ORDER BY id')).rows).toEqual(before)
  expect((await db.query('SELECT id,agency_id,lead_type,status,updated_at FROM leads ORDER BY id')).rows).toEqual(leadMetadata)
  expect((await db.query('SELECT key,label FROM agency_lead_stages ORDER BY id')).rows).toEqual([
    { key: 'closed_signed', label: 'Closed – Signed' }, { key: 'closed_not_signed', label: 'Closed – Not Signed' },
    { key: 'closed_signed', label: 'Closed – Signed' }, { key: 'closed_not_signed', label: 'Closed – Not Signed' },
    { key: 'quoted', label: 'Synthetic custom label' },
  ])
  expect((await db.query<{ stage: string }>('SELECT stage FROM leads ORDER BY id')).rows.map(row => row.stage)).toEqual([
    'closed_signed', 'closed_signed', 'closed_not_signed', 'closed_not_signed', 'signed', 'quoted', 'closed_won',
  ])
  expect((await db.query("SELECT stage,count(*)::int AS count FROM leads WHERE lead_type='patient' GROUP BY stage ORDER BY stage")).rows).toEqual([
    { stage: 'closed_not_signed', count: 2 }, { stage: 'closed_signed', count: 2 }, { stage: 'quoted', count: 1 },
  ])
  await db.exec(update)
  expect((await db.query('SELECT count(*)::int AS count FROM audit_log')).rows[0]).toEqual({ count: 8 })
  expect((await db.query('SELECT DISTINCT details FROM audit_log')).rows).toEqual([{ details: { operation: 'rename_agency_lead_outcome_codes' } }])
  const results = await db.exec(verify)
  expect(results.flatMap(result => result.rows)).toEqual([{ signed_stages_visible: 2, not_signed_stages_visible: 2, stages_needing_update: 0, ambiguous_stages: 0, legacy_lead_codes: 0, unmapped_outcome_leads: 0 }])
})

test('a database which already received the earlier label-only script also migrates cleanly', async () => {
  await db.exec("UPDATE agency_lead_stages SET label=CASE WHEN is_won THEN 'Signed' ELSE 'Not Signed' END WHERE is_won OR is_lost")
  await db.exec(update)
  expect((await db.query('SELECT key,label FROM agency_lead_stages WHERE id=1')).rows[0]).toEqual({ key: 'closed_signed', label: 'Closed – Signed' })
})

test('audit failure rolls back stage and lead code updates together', async () => {
  await db.exec('ALTER TABLE audit_log ADD CONSTRAINT synthetic_audit_unavailable CHECK (false)')
  await expect(db.exec(update)).rejects.toThrow()
  await db.exec('ROLLBACK')
  expect((await db.query('SELECT key,label FROM agency_lead_stages WHERE id=1')).rows[0]).toEqual({ key: 'closed_won', label: 'Closed - Won' })
  expect((await db.query('SELECT stage FROM leads WHERE id=1')).rows[0]).toEqual({ stage: 'closed_won' })
})

test('ambiguous flags stop the transaction without exposing row contents', async () => {
  await db.exec('UPDATE agency_lead_stages SET is_entry=true WHERE id=1')
  await expect(db.exec(update)).rejects.toThrow('Outcome migration stopped: ambiguous stage flags require review.')
  await db.exec('ROLLBACK')
})

test('conflicting target keys stop before any lead is rewritten', async () => {
  await db.exec("INSERT INTO agency_lead_stages(id,agency_id,key,label) VALUES (8,'synthetic-a','closed_signed','Synthetic conflicting custom stage')")
  await expect(db.exec(update)).rejects.toThrow('Outcome migration stopped: reserved stage codes have conflicting outcome flags.')
  await db.exec('ROLLBACK')
  expect((await db.query('SELECT stage FROM leads WHERE id=1')).rows[0]).toEqual({ stage: 'closed_won' })
})

test('orphaned legacy outcome leads require an explicit mapping instead of guessed reassignment', async () => {
  await db.exec('DELETE FROM agency_lead_stages WHERE id=1')
  await expect(db.exec(update)).rejects.toThrow('Outcome migration stopped: lead outcome mappings require review.')
  await db.exec('ROLLBACK')
})

test('nonstandard terminal codes stop for reviewed mapping rather than silently discarding their meaning', async () => {
  await db.exec("UPDATE agency_lead_stages SET key='synthetic_unreviewed_outcome' WHERE id=1")
  await expect(db.exec(update)).rejects.toThrow('Outcome migration stopped: nonstandard outcome codes require reviewed mapping.')
  await db.exec('ROLLBACK')
})

test.each(['agency_lead_stages', 'leads'])('limited RLS visibility of %s fails rather than partially migrating another agency', async table => {
  const role = 'synthetic_operator_' + table
  await db.exec(`CREATE ROLE ${role};
    ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY; ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
    CREATE POLICY synthetic_scope ON ${table} TO ${role} USING (agency_id='synthetic-a');
    GRANT SELECT, UPDATE ON agency_lead_stages, leads TO ${role};
    GRANT INSERT, SELECT ON audit_log TO ${role}; SET ROLE ${role};`)
  await expect(db.exec(update)).rejects.toThrow('row-level security')
  await db.exec('ROLLBACK; RESET ROLE')
  expect((await db.query('SELECT key FROM agency_lead_stages WHERE id=1')).rows[0]).toEqual({ key: 'closed_won' })
  expect((await db.query('SELECT stage FROM leads WHERE id=1')).rows[0]).toEqual({ stage: 'closed_won' })
})
