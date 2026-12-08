/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { readClientDocumentPage,commitClientDocument,removeClientDocument,discardUnattachedIncident,registeredClientDocumentUpload } from '@/lib/repositories/client-documents'
import { getManageableLead } from '@/lib/repositories/lead-documents'
import { getSession } from '@/lib/auth'
import { getFileMetadata } from '@/lib/storage/client'
import { readStorageCleanupToken } from '@/lib/storage/cleanup-token'
import { authorizeClientDocument,authorizeStoredObject } from '@/lib/storage/authorization'

jest.mock('server-only',()=>({}),{virtual:true})
jest.mock('@/lib/auth',()=>({getSession:jest.fn()}))
jest.mock('@/lib/feature-access',()=>({assertAgencyCapability:jest.fn()}))
jest.mock('@/lib/storage/client',()=>({getFileMetadata:jest.fn()}))
jest.mock('@/lib/storage/cleanup-token',()=>({readStorageCleanupToken:jest.fn()}))
let db:PGlite,executor:Pick<PGlite,'query'>
let statementTrace:string[]=[]
jest.mock('@/db',()=>{
  const tag=(strings:TemplateStringsArray,...values:unknown[]):unknown=>{
    const fragment={strings,values,then(resolve:(rows:unknown[])=>unknown,reject:(e:unknown)=>unknown){
      const params:unknown[]=[]
      const compile=(p:{strings:readonly string[];values:unknown[]}):string=>p.strings.reduce((text,chunk,i)=>{
        if(i===p.values.length)return text+chunk
        const value=p.values[i]
        if(value&&typeof value==='object'&&'strings' in value)return text+chunk+compile(value as typeof p)
        params.push(value);return text+chunk+'$'+params.length
      },'')
      const query=compile(fragment)
      statementTrace.push(query)
      return executor.query(query,params).then(r=>r.rows).then(resolve,reject)
    }}
    return fragment
  }
  const context=async(userId:string,run:()=>Promise<unknown>)=>db.transaction(async tx=>{
    executor=tx
    try{await tx.exec('SET LOCAL ROLE mycaresight_app');await tx.query("SELECT set_config('app.current_user_id',$1,true)",[userId]);return await run()}finally{executor=db}
  })
  return {__esModule:true,default:tag,withActorContext:context,withUserContext:async(userId:string,_role:string,_agency:string,run:()=>Promise<unknown>)=>context(userId,run)}
})
const id=(n:number)=>'57000000-0000-4000-8000-'+String(n).padStart(12,'0')
const USER=id(1),OTHER=id(2),AGENCY=id(3),FOREIGN_AGENCY=id(4),PATIENT=id(5),OTHER_PATIENT=id(6),INCIDENT=id(7),LEAD=id(8),UNCONVERTED=id(9),CONTRACT=id(10)
const migration=readFileSync('scripts/migrations/057-client-document-library.sql','utf8')
const verifier=readFileSync('scripts/migrations/057-verify-client-document-library.sql','utf8')
async function actorRun<T>(run:()=>Promise<T>):Promise<T>{
  return db.transaction(async tx=>{executor=tx;try{await tx.exec('SET LOCAL ROLE mycaresight_app');await tx.query("SELECT set_config('app.current_user_id',$1,true)",[USER]);return await run()}finally{executor=db}})
}
beforeAll(async()=>{db=new PGlite();executor=db;await db.exec('CREATE ROLE mycaresight_schema_owner NOLOGIN NOBYPASSRLS; CREATE ROLE mycaresight_app NOLOGIN NOBYPASSRLS; CREATE ROLE mycaresight_jobs NOLOGIN NOBYPASSRLS')},60000)
afterAll(async()=>{await db.close()})
beforeEach(async()=>{
  await db.exec(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;GRANT USAGE,CREATE ON SCHEMA public TO mycaresight_schema_owner;GRANT USAGE ON SCHEMA public TO mycaresight_app;
    CREATE TABLE agencies(id uuid PRIMARY KEY);
    CREATE TABLE user_profiles(id uuid PRIMARY KEY,role text,agency_id uuid,is_active boolean);
    CREATE TABLE user_agency_roles(user_id uuid,agency_id uuid,role text,status text);
    CREATE TABLE patients(id uuid PRIMARY KEY,agency_id uuid,documents jsonb DEFAULT '[]');
    CREATE TABLE patient_incidents(id uuid PRIMARY KEY,patient_id uuid,file_path text,file_name text,created_at timestamptz DEFAULT now());
    CREATE TABLE leads(id uuid PRIMARY KEY,agency_id uuid,converted_client_id uuid,lead_type text DEFAULT 'patient',lead_owner_id uuid,converted_agency_id uuid,converted_at timestamptz);
    CREATE TABLE lead_documents(id uuid PRIMARY KEY,lead_id uuid,file_url text,file_name text,document_name text,document_type text,created_at timestamptz DEFAULT now());
    CREATE TABLE patient_service_contracts(id uuid PRIMARY KEY,patient_id uuid,agency_id uuid,contract_type text,contract_name text);
    CREATE TABLE audit_log(id uuid DEFAULT gen_random_uuid(),agency_id uuid,table_name text,record_id uuid,action text,performed_by_user_id uuid,details jsonb);
    CREATE FUNCTION skill_actor_can_manage_agency(target uuid) RETURNS boolean LANGUAGE sql AS $f$ SELECT EXISTS(SELECT 1 FROM public.user_profiles p JOIN public.user_agency_roles m ON m.user_id=p.id AND m.role=p.role AND m.agency_id=p.agency_id WHERE p.id=nullif(current_setting('app.current_user_id',true),'')::uuid AND p.is_active AND p.role IN ('company_owner','care_coordinator') AND m.status='active' AND m.agency_id=target) $f$;
    CREATE FUNCTION plan_actor_is_platform_staff() RETURNS boolean LANGUAGE sql AS $f$ SELECT EXISTS(SELECT 1 FROM public.user_profiles WHERE id=nullif(current_setting('app.current_user_id',true),'')::uuid AND is_active AND role IN ('admin','expert')) $f$;
    INSERT INTO agencies VALUES('${AGENCY}'),('${FOREIGN_AGENCY}');
    INSERT INTO user_profiles VALUES('${USER}','company_owner','${AGENCY}',true),('${OTHER}','company_owner','${FOREIGN_AGENCY}',true);
    INSERT INTO user_agency_roles VALUES('${USER}','${AGENCY}','company_owner','active'),('${OTHER}','${FOREIGN_AGENCY}','company_owner','active');
    INSERT INTO patients VALUES('${PATIENT}','${AGENCY}','[{"id":"legacy-client","path":"synthetic/client.pdf","name":"Synthetic client.pdf","uploaded_at":"2026-12-01T00:00:00Z"}]'),('${OTHER_PATIENT}','${FOREIGN_AGENCY}','[]');
    INSERT INTO patient_incidents(id,patient_id,file_path,file_name) VALUES('${INCIDENT}','${PATIENT}','synthetic/incident.pdf','Synthetic incident.pdf');
    INSERT INTO patient_incidents(id,patient_id,file_path,file_name) VALUES('${id(81)}','${OTHER_PATIENT}','synthetic/foreign.pdf','Synthetic foreign.pdf');
    INSERT INTO leads(id,agency_id,converted_client_id) VALUES('${LEAD}','${AGENCY}','${PATIENT}'),('${UNCONVERTED}','${AGENCY}',NULL);
    INSERT INTO lead_documents(id,lead_id,file_url,file_name,document_name,document_type) VALUES('${id(20)}','${LEAD}','synthetic/lead.pdf','Synthetic lead.pdf','Synthetic lead','Other'),('${id(21)}','${UNCONVERTED}','synthetic/unconverted.pdf','Synthetic unconverted.pdf','Synthetic unconverted','Other');
    INSERT INTO patient_service_contracts VALUES('${CONTRACT}','${PATIENT}','${AGENCY}','Private Pay','Synthetic agreement');
    ALTER TABLE agencies OWNER TO mycaresight_schema_owner;ALTER TABLE user_profiles OWNER TO mycaresight_schema_owner;ALTER TABLE user_agency_roles OWNER TO mycaresight_schema_owner;
    ALTER TABLE patients OWNER TO mycaresight_schema_owner;ALTER TABLE patient_incidents OWNER TO mycaresight_schema_owner;ALTER TABLE leads OWNER TO mycaresight_schema_owner;ALTER TABLE lead_documents OWNER TO mycaresight_schema_owner;ALTER TABLE patient_service_contracts OWNER TO mycaresight_schema_owner;ALTER TABLE audit_log OWNER TO mycaresight_schema_owner;
    GRANT SELECT ON user_profiles,user_agency_roles,agencies TO mycaresight_app;
    GRANT SELECT,INSERT,UPDATE,DELETE ON patients,patient_incidents,leads,lead_documents,patient_service_contracts,audit_log TO mycaresight_app;
    ALTER TABLE patients ENABLE ROW LEVEL SECURITY;ALTER TABLE patients FORCE ROW LEVEL SECURITY;
    CREATE POLICY patients_scope ON patients TO mycaresight_app USING(skill_actor_can_manage_agency(agency_id));
    ALTER TABLE lead_documents ENABLE ROW LEVEL SECURITY;ALTER TABLE lead_documents FORCE ROW LEVEL SECURITY;
    CREATE POLICY lead_docs_scope ON lead_documents TO mycaresight_app USING(plan_actor_is_platform_staff() OR EXISTS(SELECT 1 FROM leads l WHERE l.id=lead_id AND skill_actor_can_manage_agency(l.agency_id)));
    CREATE FUNCTION fail_synthetic_document_audit() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN IF NEW.table_name='client_document_files' AND current_setting('app.synthetic_fail_audit',true)='true' THEN RAISE EXCEPTION 'Synthetic audit unavailable';END IF;RETURN NEW;END $f$;
    CREATE TRIGGER synthetic_audit_failure BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION fail_synthetic_document_audit();`)
  await db.exec('BEGIN;SET LOCAL ROLE mycaresight_schema_owner;'+migration+'COMMIT;')
  jest.mocked(getSession).mockResolvedValue({user:{id:USER},profile:{role:'company_owner',agency_id:AGENCY}} as never)
  jest.mocked(getFileMetadata).mockResolvedValue({contentLength:100,contentType:'application/pdf'})
  jest.mocked(readStorageCleanupToken).mockReturnValue({actorId:USER,agencyId:AGENCY,bucket:'patient-documents',path:PATIENT+'/contracts/'+CONTRACT+'/new.pdf',recordId:CONTRACT,tableName:'patient_service_contracts',expiresAt:Date.now()+60000})
  statementTrace=[]
})

test('backfill includes all existing sources without moving keys and the verifier passes under its execution role',async()=>{
  expect((await db.query('SELECT source_type,storage_path FROM client_document_files WHERE agency_id=$1 ORDER BY storage_path',[AGENCY])).rows).toHaveLength(4)
  const page=await readClientDocumentPage({patientId:PATIENT})
  expect(page.totalCount).toBe(3);expect(new Set(page.rows.map(r=>r.source_type))).toEqual(new Set(['client','incident','lead']))
  expect(JSON.stringify(page)).not.toContain('storage_path')
  await db.exec('BEGIN;SET LOCAL ROLE mycaresight_schema_owner;');const row=(await db.query<Record<string,boolean>>(verifier)).rows[0];await db.exec('ROLLBACK')
  expect(Object.values(row).every(v=>v===true)).toBe(true)
})

test('server filtering, stable sorting and bounded pagination retain every result once',async()=>{
  await actorRun(async()=>{for(let i=0;i<31;i++)await executor.query(`INSERT INTO client_document_files(agency_id,patient_id,source_type,source_record_id,source_document_id,storage_bucket,storage_path,file_name,document_type,uploaded_by) VALUES($1,$2,'contract',$3,$4,'patient-documents',$5,$6,'Service contract',$7)`,[AGENCY,PATIENT,CONTRACT,'doc-'+i,'synthetic/contract-'+i+'.pdf','Synthetic agreement '+String(i).padStart(2,'0'),USER])})
  const first=await readClientDocumentPage({patientId:PATIENT,source:'contract',sort:'name',dir:'asc'}),second=await readClientDocumentPage({patientId:PATIENT,source:'contract',sort:'name',dir:'asc',page:1})
  expect(first.rows).toHaveLength(25);expect(second.rows).toHaveLength(6);expect(new Set([...first.rows,...second.rows].map(r=>r.id)).size).toBe(31)
  expect((await readClientDocumentPage({patientId:PATIENT,search:'agreement 03'})).totalCount).toBe(1)
})

test('lead conversion adds the client association while preserving the original file and origin',async()=>{
  await actorRun(()=>executor.query('UPDATE leads SET converted_client_id=$1 WHERE id=$2',[PATIENT,UNCONVERTED]))
  expect((await readClientDocumentPage({patientId:PATIENT,source:'lead'})).totalCount).toBe(2)
  expect((await db.query('SELECT storage_path FROM client_document_files WHERE source_record_id=$1',[UNCONVERTED])).rows[0]).toEqual({storage_path:'synthetic/unconverted.pdf'})
})

test('contract uploads are scoped, verified, audited, shared with the client and denied after removal',async()=>{
  const input={patientId:PATIENT,contractId:CONTRACT,upload:{path:PATIENT+'/contracts/'+CONTRACT+'/new.pdf',cleanupToken:'synthetic'},name:'Synthetic contract.pdf',size:100}
  const documentId=await commitClientDocument(input)
  expect((await readClientDocumentPage({patientId:PATIENT,contractId:CONTRACT})).rows[0].id).toBe(documentId)
  expect(await actorRun(()=>authorizeClientDocument(documentId))).toMatchObject({recordId:documentId,tableName:'client_document_files'})
  await expect(commitClientDocument(input)).rejects.toThrow('already attached')
  await removeClientDocument(documentId,PATIENT)
  expect(await actorRun(()=>authorizeClientDocument(documentId))).toBeNull()
  expect(await actorRun(()=>authorizeStoredObject('patient-documents',input.upload.path))).toBeNull()
  expect((await db.query("SELECT details FROM audit_log WHERE table_name='client_document_files'")).rows.length).toBeGreaterThanOrEqual(2)
})

test('legacy removal updates the old collection without hiding new registry-only client uploads',async()=>{
  const [legacy]=(await db.query<{id:string}>("SELECT id FROM client_document_files WHERE source_type='client'")).rows
  jest.mocked(readStorageCleanupToken).mockReturnValue({actorId:USER,agencyId:AGENCY,bucket:'patient-documents',path:PATIENT+'/new-client.pdf',recordId:PATIENT,tableName:'patients',expiresAt:Date.now()+60000})
  const newer=await commitClientDocument({patientId:PATIENT,upload:{path:PATIENT+'/new-client.pdf',cleanupToken:'synthetic'},name:'Synthetic new client.pdf',size:100})
  await removeClientDocument(legacy.id,PATIENT)
  expect((await readClientDocumentPage({patientId:PATIENT})).rows.some(r=>r.id===newer)).toBe(true)
  expect((await db.query('SELECT documents FROM patients WHERE id=$1',[PATIENT])).rows[0]).toEqual({documents:[]})
  expect((await readClientDocumentPage({patientId:PATIENT})).rows.some(r=>r.id===legacy.id)).toBe(false)
})

test('document removal locks the client before attachment metadata and avoids loading legacy JSON for normalized files',async()=>{
  const documentId=await commitClientDocument({patientId:PATIENT,contractId:CONTRACT,upload:{path:PATIENT+'/contracts/'+CONTRACT+'/new.pdf',cleanupToken:'synthetic'},name:'Synthetic contract.pdf',size:100})
  statementTrace=[]
  await removeClientDocument(documentId,PATIENT)
  const parentLock=statementTrace.findIndex(q=>/FROM public\.patients[\s\S]*FOR UPDATE/.test(q))
  const fileLock=statementTrace.findIndex(q=>q.includes('FOR UPDATE OF f'))
  expect(parentLock).toBeGreaterThanOrEqual(0)
  expect(fileLock).toBeGreaterThan(parentLock)
  expect(statementTrace.some(q=>q.includes('SELECT documents'))).toBe(false)
})

test('failed-upload recovery discards only unattached reports and cannot erase a committed or foreign report',async()=>{
  expect(await discardUnattachedIncident(PATIENT,INCIDENT)).toBe(false)
  expect(await discardUnattachedIncident(OTHER_PATIENT,id(81))).toBe(false)
  await actorRun(()=>executor.query('INSERT INTO patient_incidents(id,patient_id) VALUES($1,$2)',[id(84),PATIENT]))
  expect(await discardUnattachedIncident(PATIENT,id(84))).toBe(true)
  expect((await db.query('SELECT id FROM patient_incidents WHERE id=$1',[INCIDENT])).rows).toHaveLength(1)
  expect((await readClientDocumentPage({patientId:PATIENT,source:'incident'})).totalCount).toBe(1)
})

test('lead mutation reads lock the parent shared with conversion and cleanup protects both agency and platform files',async()=>{
  expect(await actorRun(()=>getManageableLead(UNCONVERTED,USER,true))).toMatchObject({id:UNCONVERTED,converted_client_id:null})
  expect(statementTrace.some(q=>q.includes('FOR UPDATE OF lead'))).toBe(true)
  expect(await actorRun(()=>registeredClientDocumentUpload('synthetic/lead.pdf','lead-documents'))).toBe(true)
  await db.query('INSERT INTO leads(id) VALUES($1)',[id(85)])
  await db.query('INSERT INTO lead_documents(id,lead_id,file_url) VALUES($1,$2,$3)',[id(86),id(85),'synthetic/platform.pdf'])
  await db.query("UPDATE user_profiles SET role='admin' WHERE id=$1",[USER])
  expect(await actorRun(()=>registeredClientDocumentUpload('synthetic/platform.pdf','lead-documents'))).toBe(true)
  expect(await actorRun(()=>registeredClientDocumentUpload('synthetic/not-saved.pdf','lead-documents'))).toBe(false)
})

test('foreign clients, forged contract associations and revoked membership fail closed',async()=>{
  await expect(readClientDocumentPage({patientId:OTHER_PATIENT})).rejects.toThrow()
  await expect(readClientDocumentPage({patientId:PATIENT,contractId:id(99)})).rejects.toThrow()
  await db.query("UPDATE user_agency_roles SET status='inactive' WHERE user_id=$1",[USER])
  await expect(readClientDocumentPage({patientId:PATIENT})).rejects.toThrow()
})

test('an audit failure rolls back the uploaded document metadata',async()=>{
  // Set a session value inherited by the next actor transaction.
  await db.query("SELECT set_config('app.synthetic_fail_audit','true',false)")
  await expect(commitClientDocument({patientId:PATIENT,contractId:CONTRACT,upload:{path:PATIENT+'/contracts/'+CONTRACT+'/new.pdf',cleanupToken:'synthetic'},name:'Synthetic contract.pdf',size:100})).rejects.toThrow()
  await db.query("SELECT set_config('app.synthetic_fail_audit','false',false)")
  expect((await db.query("SELECT count(*)::int AS count FROM client_document_files WHERE source_type='contract'")).rows[0]).toEqual({count:0})
})


test('verified incident attachments register atomically and remain available after the source report is deleted',async()=>{
  await actorRun(()=>executor.query('INSERT INTO patient_incidents(id,patient_id) VALUES($1,$2)',[id(80),PATIENT]))
  const path=PATIENT+'/incidents/'+id(80)+'_synthetic.pdf'
  jest.mocked(readStorageCleanupToken).mockReturnValue({actorId:USER,agencyId:AGENCY,bucket:'patient-documents',path,recordId:id(80),tableName:'patient_incidents',expiresAt:Date.now()+60000})
  const registered=await commitClientDocument({patientId:PATIENT,incidentId:id(80),upload:{path,cleanupToken:'synthetic'},name:'Synthetic incident proof.pdf',size:100})
  const row=(await readClientDocumentPage({patientId:PATIENT,source:'incident'})).rows.find(r=>r.id===registered)
  expect(row?.source_available).toBe(true)
  await actorRun(()=>executor.query('DELETE FROM patient_incidents WHERE id=$1',[id(80)]))
  expect((await readClientDocumentPage({patientId:PATIENT,source:'incident'})).rows.find(r=>r.id===registered)?.source_available).toBe(false)
  expect(await actorRun(()=>authorizeClientDocument(registered))).not.toBeNull()
})

test('forced incident RLS prevents direct cross-agency creation and deletion',async()=>{
  await expect(actorRun(()=>executor.query('INSERT INTO patient_incidents(id,patient_id) VALUES($1,$2)',[id(82),OTHER_PATIENT]))).rejects.toThrow()
  // Metadata for a foreign report cannot be disclosed or deleted by this actor.
  const seen=await actorRun(()=>executor.query('SELECT id FROM patient_incidents WHERE patient_id=$1',[OTHER_PATIENT]))
  expect(seen.rows).toHaveLength(0)
  const deleted=await actorRun(()=>executor.query('DELETE FROM patient_incidents WHERE id=$1 RETURNING id',[id(81)]))
  expect(deleted.rows).toHaveLength(0)
  expect((await db.query('SELECT id FROM patient_incidents WHERE id=$1',[id(81)])).rows).toHaveLength(1)
})

test('malformed legacy JSON is rejected atomically rather than silently losing registered files',async()=>{
  await expect(actorRun(()=>executor.query('UPDATE patients SET documents=$1::jsonb WHERE id=$2',[JSON.stringify({unexpected:'synthetic'}),PATIENT]))).rejects.toThrow('Invalid legacy client document metadata')
  expect((await readClientDocumentPage({patientId:PATIENT})).totalCount).toBe(3)
})

test('runtime cannot edit immutable metadata, invoke private sync functions, or forge a foreign contract upload',async()=>{
  await expect(actorRun(()=>executor.query("UPDATE client_document_files SET storage_path='synthetic/forged.pdf' WHERE patient_id=$1",[PATIENT]))).rejects.toThrow()
  await expect(actorRun(()=>executor.query('SELECT sync_client_document_files()'))).rejects.toThrow()
  jest.mocked(readStorageCleanupToken).mockReturnValue({actorId:USER,agencyId:FOREIGN_AGENCY,bucket:'patient-documents',path:PATIENT+'/contracts/'+CONTRACT+'/new.pdf',recordId:CONTRACT,tableName:'patient_service_contracts',expiresAt:Date.now()+60000})
  await expect(commitClientDocument({patientId:PATIENT,contractId:CONTRACT,upload:{path:PATIENT+'/contracts/'+CONTRACT+'/new.pdf',cleanupToken:'synthetic'},name:'Synthetic forged.pdf',size:100})).rejects.toThrow('Invalid upload')
})
