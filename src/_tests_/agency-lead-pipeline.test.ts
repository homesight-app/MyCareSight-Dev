/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { getSession } from '@/lib/auth'
import { getAgencyLeadStagesAction, createAgencyLeadStageAction, updateAgencyLeadStageAction, deleteAgencyLeadStageAction, reorderAgencyLeadStagesAction } from '@/app/actions/agency-lead-stages'
import { validateLeadStage } from '@/lib/repositories/lead-edit-details'
import { ensureAgencyLeadPipeline } from '@/lib/repositories/agency-lead-pipeline'
import { withUserContext } from '@/db'

jest.mock('server-only',()=>({}),{virtual:true})
jest.mock('next/cache',()=>({revalidateTag:jest.fn(),revalidatePath:jest.fn()}))
jest.mock('@/lib/auth',()=>({getSession:jest.fn()}))
let db:PGlite, executor:Pick<PGlite,'query'>
let failRead=false, failAudit=false, onLock:(()=>Promise<void>)|null=null
const queries: string[] = []
jest.mock('@/db',()=>{
  type Fragment={strings:readonly string[];values:unknown[]}
  const sql=(input:TemplateStringsArray|Record<string,unknown>,...values:unknown[]):unknown=>{
    if(!Array.isArray(input)){
      const keys=values as string[]
      return {strings:[`(${keys.join(',')}) VALUES (`,...keys.slice(1).map(()=>', '),')'],values:keys.map(key=>(input as Record<string,unknown>)[key])}
    }
    const fragment={strings:input,values,then:(resolve:(v:unknown)=>unknown,reject:(e:unknown)=>unknown)=>{
      const params:unknown[]=[]
      const compile=(part:Fragment):string=>part.strings.reduce((text,chunk,index)=>{
        if(index===part.values.length)return text+chunk
        const value=part.values[index]
        if(value&&typeof value==='object'&&'strings' in value)return text+chunk+compile(value as Fragment)
        params.push(value);return text+chunk+'$'+params.length
      },'')
      const query=compile(fragment)
      queries.push(query)
      if(failRead&&query.includes('FROM agency_lead_stages'))return Promise.reject(new Error('synthetic private failure')).then(resolve,reject)
      if(failAudit&&query.includes('INSERT INTO public.audit_log'))return Promise.reject(new Error('synthetic audit outage')).then(resolve,reject)
      return Promise.resolve().then(async()=>{
        if(onLock&&query.includes('FOR UPDATE')){const run=onLock;onLock=null;await run()}
        return executor.query(query,params)
      }).then(result=>result.rows).then(resolve,reject)
    }}
    return fragment
  }
  return {__esModule:true,default:sql,withUserContext:async(user:string,role:string,agency:string,run:()=>Promise<unknown>)=>db.transaction(async tx=>{
    executor=tx
    await tx.exec('SET LOCAL ROLE mycaresight_app')
    await tx.query("SELECT set_config('app.current_user_id',$1,true),set_config('app.current_user_role',$2,true),set_config('app.current_agency_id',$3,true)",[user,role,agency])
    return run()
  })}
})
const id=(n:number)=>`81000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const actor=id(1), agency=id(2), foreign=id(3)
beforeAll(async()=>{db=new PGlite();await db.exec('CREATE ROLE mycaresight_app NOSUPERUSER NOBYPASSRLS')},60000)
beforeEach(async()=>{
  failRead=false;failAudit=false;onLock=null;queries.length=0
  await db.exec(`RESET ROLE;DROP SCHEMA public CASCADE;CREATE SCHEMA public;
    GRANT USAGE ON SCHEMA public TO mycaresight_app;
    CREATE TABLE agencies(id uuid PRIMARY KEY);
    CREATE TABLE agency_lead_stages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid NOT NULL REFERENCES agencies(id),
      key text,label text,color text,sort_order integer,is_entry boolean DEFAULT false,is_won boolean DEFAULT false,is_lost boolean DEFAULT false,created_at timestamptz DEFAULT now(),UNIQUE(agency_id,key));
    CREATE TABLE audit_log(agency_id uuid,table_name text,record_id uuid,action text,performed_by_user_id uuid,details jsonb);
    CREATE TABLE user_profiles(id uuid PRIMARY KEY,agency_id uuid,role text,is_active boolean);
    CREATE TABLE user_agency_roles(user_id uuid,agency_id uuid,role text,status text);
    CREATE TABLE leads(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,stage text,status text,converted_at timestamptz);
    GRANT ALL ON ALL TABLES IN SCHEMA public TO mycaresight_app;
    ALTER TABLE agency_lead_stages ENABLE ROW LEVEL SECURITY;ALTER TABLE agency_lead_stages FORCE ROW LEVEL SECURITY;
    CREATE POLICY scoped ON agency_lead_stages TO mycaresight_app USING(agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid)
      WITH CHECK(agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid);
    INSERT INTO agencies VALUES('${agency}'),('${foreign}');
    INSERT INTO user_profiles VALUES('${actor}','${agency}','company_owner',true);
    INSERT INTO user_agency_roles VALUES('${actor}','${agency}','company_owner','active');`)
  jest.mocked(getSession).mockResolvedValue({user:{id:actor},profile:{role:'company_owner',agency_id:agency,is_active:true},agencyRoles:[{agency_id:agency,role:'company_owner',status:'active'}]} as never)
})
afterAll(async()=>{await db?.close()})
const read=()=>withUserContext(actor,'company_owner',agency,()=>ensureAgencyLeadPipeline(agency,actor))

test('an agency with no pipeline gets its five defaults once with an atomic audit',async()=>{
  const first=await read(), second=await read()
  expect(first.data.map(stage=>stage.key)).toEqual(['new','contacted','quoted','closed_signed','closed_not_signed'])
  expect(second.data).toEqual(first.data)
  expect((await db.query('SELECT count(*)::int AS n FROM audit_log')).rows).toEqual([{n:1}])
  expect((await db.query('SELECT count(*)::int AS n FROM agency_lead_stages WHERE agency_id=$1',[foreign])).rows).toEqual([{n:0}])
})
test('custom stage labels, flags, keys and ordering remain unchanged without extra writes',async()=>{
  await db.query("INSERT INTO agency_lead_stages(agency_id,key,label,sort_order) VALUES($1,'custom','Synthetic custom stage',7)",[agency])
  const before=await db.query('SELECT * FROM agency_lead_stages')
  expect((await read()).data[0]).toMatchObject({key:'custom',label:'Synthetic custom stage',sort_order:7})
  expect(await db.query('SELECT * FROM agency_lead_stages')).toEqual(before)
  expect((await db.query('SELECT count(*)::int AS n FROM audit_log')).rows).toEqual([{n:0}])
})
test('a competing initialization completed while waiting for the lock is reused',async()=>{
  onLock=async()=>{await executor.query("INSERT INTO agency_lead_stages(agency_id,key,label,sort_order) VALUES($1,'custom','Synthetic concurrent choice',1)",[agency])}
  expect((await read()).data.map(stage=>stage.key)).toEqual(['custom'])
  expect((await db.query('SELECT count(*)::int AS n FROM audit_log')).rows).toEqual([{n:0}])
})
test('failed reads never seed and failed audits roll back the initialized pipeline',async()=>{
  failRead=true
  await expect(read()).rejects.toThrow('Unable to load')
  failRead=false;failAudit=true
  await expect(read()).rejects.toThrow('synthetic audit outage')
  expect((await db.query('SELECT count(*)::int AS n FROM agency_lead_stages')).rows).toEqual([{n:0}])
})
test('fallback action authenticates agency membership and runs initialization under the correct RLS context',async()=>{
  expect(await getAgencyLeadStagesAction(foreign)).toMatchObject({success:false,error:'Forbidden'})
  expect(await getAgencyLeadStagesAction(agency)).toMatchObject({success:true,data:expect.arrayContaining([expect.objectContaining({key:'new'})])})
  jest.mocked(getSession).mockResolvedValue(null)
  expect(await getAgencyLeadStagesAction(agency)).toMatchObject({success:false,error:'Not authenticated'})
})

const custom = async (tenant = agency, key = 'custom') => {
  const result = await db.query<{ id: string }>("INSERT INTO agency_lead_stages(agency_id,key,label,color,sort_order) VALUES($1,$2,'Synthetic stage','bg-blue-100 text-blue-700',10) RETURNING id", [tenant, key])
  return result.rows[0].id
}

test('renaming an assigned custom stage preserves its identity, assignments and audit privacy', async () => {
  const stageId = await custom()
  await db.query("INSERT INTO leads(agency_id,stage,status) VALUES($1,'custom','active')", [agency])
  expect(await updateAgencyLeadStageAction(agency, stageId, { label: '  Synthetic renamed stage  ' })).toMatchObject({
    success: true, data: { id: stageId, key: 'custom', label: 'Synthetic renamed stage', is_won: false },
  })
  expect((await read()).data[0].label).toBe('Synthetic renamed stage')
  expect((await db.query('SELECT l.stage,s.label FROM leads l JOIN agency_lead_stages s ON s.agency_id=l.agency_id AND s.key=l.stage')).rows)
    .toEqual([{ stage: 'custom', label: 'Synthetic renamed stage' }])
  expect((await db.query('SELECT details FROM audit_log')).rows).toEqual([{ details: { operation: 'update_agency_lead_stage' } }])
})

test.each(['active', 'archived', 'converted'])('a stage assigned to an %s lead cannot be deleted', async status => {
  const stageId = await custom()
  await db.query('INSERT INTO leads(agency_id,stage,status,converted_at) VALUES($1,$2,$3,$4)', [agency, 'custom', status === 'converted' ? 'archived' : status, status === 'converted' ? new Date() : null])
  expect(await deleteAgencyLeadStageAction(agency, stageId)).toMatchObject({ success: false, error: expect.stringContaining('reassign editable leads') })
  expect((await db.query('SELECT id FROM agency_lead_stages')).rows).toEqual([{ id: stageId }])
  expect((await db.query('SELECT * FROM audit_log')).rows).toEqual([])
})

test('deletion is agency scoped even without RLS, counts only matching agency usage and verifies the removed row', async () => {
  await db.exec('ALTER TABLE agency_lead_stages DISABLE ROW LEVEL SECURITY')
  const own = await custom(), other = await custom(foreign)
  await db.query("INSERT INTO leads(agency_id,stage,status) VALUES($1,'custom','active')", [foreign])
  expect(await updateAgencyLeadStageAction(agency, other, { label: 'Synthetic attempt' })).toMatchObject({ success: false })
  expect(await deleteAgencyLeadStageAction(agency, other)).toMatchObject({ success: false })
  expect(await updateAgencyLeadStageAction(foreign, other, { label: 'Synthetic attempt' })).toMatchObject({ success: false, error: 'Forbidden' })
  expect(await deleteAgencyLeadStageAction(agency, own)).toMatchObject({ success: true })
  expect(await deleteAgencyLeadStageAction(agency, own)).toMatchObject({ success: false })
  expect((await db.query('SELECT id,label FROM agency_lead_stages')).rows).toEqual([{ id: other, label: 'Synthetic stage' }])
  expect((await db.query('SELECT action FROM audit_log')).rows).toEqual([{ action: 'DELETE' }])
})

test('stage mutation requires a fresh active owner membership and rejects mass assignment', async () => {
  const stageId = await custom()
  expect(await updateAgencyLeadStageAction(agency, stageId, { label: 'Synthetic attempt', key: 'replacement' } as never)).toMatchObject({ success: false })
  expect(await updateAgencyLeadStageAction(agency, stageId, { agency_id: foreign } as never)).toMatchObject({ success: false })
  expect(await updateAgencyLeadStageAction(agency, stageId, { label: '   ' })).toMatchObject({ success: false })
  await db.exec("UPDATE user_agency_roles SET status='pending'")
  expect(await updateAgencyLeadStageAction(agency, stageId, { label: 'Synthetic attempt' })).toMatchObject({ success: false, error: 'Forbidden' })
  expect(await deleteAgencyLeadStageAction(agency, stageId)).toMatchObject({ success: false, error: 'Forbidden' })
  await db.exec("UPDATE user_profiles SET role='care_coordinator';UPDATE user_agency_roles SET role='care_coordinator',status='active'")
  expect(await deleteAgencyLeadStageAction(agency, stageId)).toMatchObject({ success: false, error: 'Forbidden' })
  expect((await db.query('SELECT key,label FROM agency_lead_stages')).rows).toEqual([{ key: 'custom', label: 'Synthetic stage' }])
})

test('locked outcomes and entry stages cannot be renamed or deleted through direct action calls', async () => {
  const defaults = (await read()).data.filter(stage => stage.is_entry || stage.is_won || stage.is_lost)
  for (const stage of defaults) {
    expect(await updateAgencyLeadStageAction(agency, stage.id, { label: 'Synthetic attempt' })).toMatchObject({ success: false, error: expect.stringContaining('locked') })
    expect(await deleteAgencyLeadStageAction(agency, stage.id)).toMatchObject({ success: false, error: expect.stringContaining('locked') })
  }
})

test('audit failure rolls back stage update and deletion and never exposes database error text', async () => {
  const stageId = await custom()
  failAudit = true
  expect(await updateAgencyLeadStageAction(agency, stageId, { label: 'Synthetic attempt' })).toEqual({ success: false, error: 'Unable to save stages. Try again.', data: null })
  expect(await deleteAgencyLeadStageAction(agency, stageId)).toMatchObject({ success: false, error: 'Unable to save stages. Try again.' })
  expect((await db.query('SELECT id,label FROM agency_lead_stages')).rows).toEqual([{ id: stageId, label: 'Synthetic stage' }])
})

test('assignment holds a conflicting stage lock and deletion rechecks usage after its lock wait', async () => {
  const stageId = await custom()
  await withUserContext(actor, 'company_owner', agency, () => validateLeadStage('patient', agency, 'custom'))
  expect(queries.some(query => query.includes('FOR KEY SHARE'))).toBe(true)
  onLock = async () => { await executor.query("INSERT INTO leads(agency_id,stage,status) VALUES($1,'custom','active')", [agency]) }
  expect(await deleteAgencyLeadStageAction(agency, stageId)).toMatchObject({ success: false, error: expect.stringContaining('used by existing leads') })
  // The synthetic competing transaction shares this fixture transaction and was
  // rolled back with the rejection. A later deletion wins; assignment then fails.
  expect(await deleteAgencyLeadStageAction(agency, stageId)).toMatchObject({ success: true })
  await expect(withUserContext(actor, 'company_owner', agency, () => validateLeadStage('patient', agency, 'custom'))).rejects.toThrow('INVALID_STAGE')
})

test('create and reorder share the fresh owner transaction and reject stale or foreign reorder lists', async () => {
  const defaults = (await read()).data
  const result = await createAgencyLeadStageAction(agency, { label: 'Synthetic new stage', color: 'bg-blue-100 text-blue-700' })
  expect(result).toMatchObject({ success: true, data: { label: 'Synthetic new stage' } })
  const ids = [...defaults.map(stage => stage.id), result.data!.id]
  expect(await reorderAgencyLeadStagesAction(agency, ids)).toMatchObject({ success: true })
  expect(await reorderAgencyLeadStagesAction(agency, [...ids, ids[0]])).toMatchObject({ success: false })
  expect(await reorderAgencyLeadStagesAction(agency, ids.slice(1))).toMatchObject({ success: false })
  expect(await reorderAgencyLeadStagesAction(agency, [...ids.slice(1), await custom(foreign)])).toMatchObject({ success: false })
})
