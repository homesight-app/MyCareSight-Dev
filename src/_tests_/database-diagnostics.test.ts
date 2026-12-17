/** @jest-environment node */
import {readFileSync} from 'node:fs'
import {PGlite} from '@electric-sql/pglite'
import {classifyDatabaseFailure, reportDatabaseDiagnostic} from '@/lib/observability/database-diagnostics'
import {withSessionConnectionRetry} from '@/lib/auth/session-connection'
jest.mock('server-only',()=>({}),{virtual:true})
const failure=(code:string)=>Object.assign(new Error('private message; SQL; password; patient content'),{code,query:'private query',detail:'private detail'})

test('retains only known codes from nested transport/PostgreSQL errors, never messages/details',()=>{
  const input=new AggregateError([failure('ECONNRESET'),{cause:failure('53300')},failure('EAI_AGAIN')])
  expect(classifyDatabaseFailure(input)).toEqual({codes:['53300','EAI_AGAIN','ECONNRESET'],categories:['connection_limit','dns','transport'],unclassified:false,truncated:false})
})

test('report JSON query failures expose only their allowlisted code and category',()=>{
  const info=jest.spyOn(console,'info').mockImplementation(()=>{})
  try {
    reportDatabaseDiagnostic('lead-report-read','failed',failure('22023'))
    const line=info.mock.calls[0][0]
    expect(JSON.parse(line.replace('[database] ',''))).toMatchObject({stage:'lead-report-read',codes:['22023'],categories:['query'],unclassified:false})
    expect(line).not.toMatch(/private|patient content|password/)
  } finally {info.mockRestore()}
})

test('personnel save diagnostics expose stage and fixed key/constraint codes without content',()=>{
  const info=jest.spyOn(console,'info').mockImplementation(()=>{})
  try{
    reportDatabaseDiagnostic('personnel-save-encryption','failed',failure('KEY_PERMISSION_DENIED'))
    reportDatabaseDiagnostic('personnel-save-write','failed',failure('23514'))
    const lines=info.mock.calls.map(([line])=>JSON.parse(line.replace('[database] ','')))
    expect(lines[0]).toMatchObject({stage:'personnel-save-encryption',codes:['KEY_PERMISSION_DENIED'],categories:['key_service']})
    expect(lines[1]).toMatchObject({stage:'personnel-save-write',codes:['23514'],categories:['constraint']})
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/private message|private query|private detail|password|patient content/)
  }finally{info.mockRestore()}
})

test('unknown code strings, raw messages and accessors cannot become diagnostic content',()=>{
  let read=false
  const input=Object.defineProperty({code:'secret@example.test'},'cause',{get(){read=true;throw Error('private')}})
  const info=jest.spyOn(console,'info').mockImplementation(()=>{})
  try {
    reportDatabaseDiagnostic('session-validity-read','failed',input,{attempt:1,elapsedMs:12.4})
    expect(read).toBe(false)
    const output=JSON.parse(info.mock.calls[0][0].replace('[database] ',''))
    expect(output).toEqual({observedUtc:expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),stage:'session-validity-read',outcome:'failed',codes:[],categories:[],unclassified:true,truncated:false,attempt:1,elapsedMs:12})
    expect(JSON.stringify(info.mock.calls)).not.toContain('secret@example.test')
  } finally {info.mockRestore()}
})

test('cycles, huge aggregates and broken proxies stay bounded',()=>{
  const cyclic:any={code:'ETIMEDOUT'};cyclic.cause=cyclic
  expect(classifyDatabaseFailure(cyclic).truncated).toBe(true)
  expect(classifyDatabaseFailure(new AggregateError(Array.from({length:10000},()=>failure('ECONNRESET')))).truncated).toBe(true)
  const broken=new Proxy({},{getOwnPropertyDescriptor(){throw Error('private')}})
  expect(classifyDatabaseFailure(broken)).toMatchObject({codes:[],unclassified:true})
})

test('only allowlisted transport operations survive nested errors, never addresses or arbitrary syscall values',()=>{
  const error=new AggregateError([
    Object.assign(new Error('synthetic private host'),{code:'ETIMEDOUT',syscall:'connect',address:'private.example.test'}),
    Object.assign(new Error('synthetic dns'),{code:'EAI_AGAIN',syscall:'getaddrinfo'}),
    Object.assign(new Error('synthetic unknown'),{code:'ECONNRESET',syscall:'private@example.test'}),
  ])
  expect(classifyDatabaseFailure(error)).toMatchObject({transportOperations:['connect','getaddrinfo']})
  expect(JSON.stringify(classifyDatabaseFailure(error))).not.toContain('private')
  let invoked=false
  const accessor=Object.defineProperty({code:'ETIMEDOUT'},'syscall',{get(){invoked=true;return 'connect'}})
  expect(classifyDatabaseFailure(accessor).transportOperations).toBeUndefined()
  expect(invoked).toBe(false)
})

test('recovered retry reports code and duration without exposing the returned identity',async()=>{
  const info=jest.spyOn(console,'info').mockImplementation(()=>{}),warn=jest.spyOn(console,'warn').mockImplementation(()=>{})
  const read=jest.fn().mockRejectedValueOnce(failure('ECONNRESET')).mockResolvedValue({privateIdentity:'never-log-this'})
  try {
    expect(await withSessionConnectionRetry(read)).toEqual({privateIdentity:'never-log-this'})
    expect(read).toHaveBeenCalledTimes(2)
    const events=info.mock.calls.map(([line])=>JSON.parse(line.replace('[database] ','')))
    expect(events.map(e=>[e.outcome,e.attempt,e.codes])).toEqual([['retrying',1,['ECONNRESET']],['recovered',2,['ECONNRESET']]])
    expect(events.every(e=>Number.isFinite(e.elapsedMs)&&Number.isFinite(e.totalMs))).toBe(true)
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/private|password|patient|never-log/)
  } finally {info.mockRestore();warn.mockRestore()}
})

test('connection-limit failures are classified without adding a retry',async()=>{
  const info=jest.spyOn(console,'info').mockImplementation(()=>{}),read=jest.fn().mockRejectedValue(failure('53300'))
  try {
    await expect(withSessionConnectionRetry(read)).rejects.toMatchObject({code:'53300'})
    expect(read).toHaveBeenCalledTimes(1)
    expect(JSON.parse(info.mock.calls[0][0].replace('[database] ',''))).toMatchObject({outcome:'failed',attempt:1,codes:['53300'],categories:['connection_limit']})
  }finally{info.mockRestore()}
})

test('logger failure does not alter a healthy result or a rejected session result',async()=>{
  const info=jest.spyOn(console,'info').mockImplementation(()=>{throw Error('synthetic exporter failure')})
  try {
    expect(()=>reportDatabaseDiagnostic('session-validity-read','failed',failure('ETIMEDOUT'))).not.toThrow()
    expect(await withSessionConnectionRetry(async()=>null)).toBeNull()
  }finally{info.mockRestore()}
})

test('operator SQL runs as a read-only aggregate and emits no query text, identities or database names',async()=>{
  const db=new PGlite()
  try {
    const results=await db.exec(readFileSync('scripts/manual/database-diagnostics/001-connection-snapshot.sql','utf8'))
    const row=results.flatMap(r=>r.rows).find((r:any)=>r.connection_diagnostics) as any
    expect(row.connection_diagnostics).toMatchObject({status:'inspected',readOnly:true})
    expect(Object.keys(row.connection_diagnostics).sort()).toEqual(['status','readOnly','snapshotUtc','maxConnections','visibleInstanceEntries','knownInstanceClientConnections','currentDatabaseEntries','currentDatabaseActive','currentDatabaseIdleInTransaction','currentDatabaseLockWaits','entriesWithLimitedVisibility'].sort())
  }finally{await db.close()}
},30000)
