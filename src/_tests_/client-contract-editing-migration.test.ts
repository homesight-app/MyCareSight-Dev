/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

test('049 extends only editable grants, retains forced RLS and creates the navigation index',async()=>{
  const db=new PGlite()
  try{
    await db.exec(`CREATE ROLE mycaresight_schema_owner;CREATE ROLE mycaresight_app LOGIN;CREATE ROLE mycaresight_jobs LOGIN;
      GRANT ALL ON SCHEMA public TO mycaresight_schema_owner;SET ROLE mycaresight_schema_owner;
      CREATE TABLE patients(id uuid PRIMARY KEY,agency_id uuid,first_name text,last_name text);
      CREATE TABLE patient_service_contracts(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,billing_code_id uuid,
        created_at timestamptz,contract_name text,bill_rate numeric,end_date date,status text,note text,bill_mileage boolean,
        mileage_bill_rate_per_mile numeric,updated_at timestamptz,contract_type text,service_type text,bill_unit_type text,
        weekly_hours_limit numeric,effective_date date);
      ALTER TABLE patient_service_contracts ENABLE ROW LEVEL SECURITY;ALTER TABLE patient_service_contracts FORCE ROW LEVEL SECURITY;
      CREATE POLICY patient_service_contracts_manager_select ON patient_service_contracts FOR SELECT TO mycaresight_app USING(agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid);
      CREATE POLICY patient_service_contracts_manager_insert ON patient_service_contracts FOR INSERT TO mycaresight_app WITH CHECK(agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid);
      CREATE POLICY patient_service_contracts_manager_update ON patient_service_contracts FOR UPDATE TO mycaresight_app USING(agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid) WITH CHECK(agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid);
      CREATE POLICY patient_service_contracts_manager_delete ON patient_service_contracts FOR DELETE TO mycaresight_app USING(agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid);
      GRANT USAGE ON SCHEMA public TO mycaresight_app;
      GRANT SELECT,INSERT,DELETE ON patient_service_contracts TO mycaresight_app;
      GRANT UPDATE(contract_name,bill_rate,end_date,status,note,bill_mileage,mileage_bill_rate_per_mile,updated_at) ON patient_service_contracts TO mycaresight_app;
      BEGIN;`)
    await db.exec(readFileSync(join(process.cwd(),'scripts/migrations/049-client-contract-editing.sql'),'utf8'))
    const checks=(await db.exec(readFileSync(join(process.cwd(),'scripts/migrations/049-verify-client-contract-editing.sql'),'utf8'))).flatMap(result=>result.rows)
    expect(checks).toHaveLength(1)
    expect(Object.values(checks[0]).every(v=>v===true)).toBe(true)
    await db.exec(`COMMIT;SET ROLE mycaresight_app;
      SELECT set_config('app.current_agency_id','97000000-0000-4000-8000-000000000001',false);
      INSERT INTO patient_service_contracts(id,agency_id) VALUES('97000000-0000-4000-8000-000000000002','97000000-0000-4000-8000-000000000001');
      UPDATE patient_service_contracts SET contract_type='Insurance',service_type='skilled',bill_unit_type='visit',weekly_hours_limit=20,effective_date='2026-11-30';`)
    expect((await db.query('SELECT contract_type FROM patient_service_contracts')).rows).toEqual([{contract_type:'Insurance'}])
    await expect(db.exec("UPDATE patient_service_contracts SET agency_id='97000000-0000-4000-8000-000000000003'")).rejects.toThrow()
    await expect(db.exec('UPDATE patient_service_contracts SET billing_code_id=gen_random_uuid()')).rejects.toThrow()
    await db.exec("SELECT set_config('app.current_agency_id','97000000-0000-4000-8000-000000000003',false)")
    expect((await db.query('UPDATE patient_service_contracts SET weekly_hours_limit=50 RETURNING id')).rows).toEqual([])
  }finally{await db.close()}
},60000)
