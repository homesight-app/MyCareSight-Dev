/** @jest-environment node */
import { execFileSync } from 'node:child_process'

// Native ESM bypasses next/jest's import transform. All networking is injected.
const run = (body: string) =>
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
  import assert from 'node:assert/strict';
  import { inspectLocalNeonConnection as inspect } from './scripts/manual/database-diagnostics/004-local-neon-connect-check.mjs';
  ${body}
`,
    ],
    {
      cwd: process.cwd(),
      env: {
        NODE_ENV: 'test',
        SystemRoot: process.env.SystemRoot,
        PATH: process.env.PATH,
      },
      encoding: 'utf8',
    }
  )

test('network results retain only aggregate metadata, family timings and fixed failure codes', () => {
  run(`
    const lookup=async()=>[{address:'synthetic-private-address',family:4},{address:'synthetic-private-v6',family:6}];
    const connect=async(_,family)=>{
      if(family===6)throw Object.assign(new Error('private endpoint'),{code:'ENETUNREACH'});
      return {ok:true,durationMs:12,private:'never-print'};
    };
    const result=await inspect('ep-synthetic-pooler.us-west-2.aws.neon.tech',{lookup,connect});
    assert.equal(result.status,'inspected');
    assert.equal(result.poolerHostname,true);
    assert.equal(result.credentialsUsed,false);
    assert.equal(result.sqlExecuted,false);
    assert.equal(result.tcpReachable,true);
    assert.equal(result.tlsAndDatabaseNotTested,true);
    assert.deepEqual(result.attempts,[{family:'IPv4',ok:true,durationMs:12},{family:'IPv6',ok:false,code:'ENETUNREACH'}]);
    assert.doesNotMatch(JSON.stringify(result),/synthetic|private|address"|password|never-print/);
  `)
})

test('attempts are bounded to two distinct addresses per family', () => {
  run(`
    let calls=0;
    const lookup=async()=>Array.from({length:20},(_,n)=>({address:String(n),family:n%2?4:6}));
    const connect=async()=>{calls++;return {ok:false,code:'private arbitrary value'}};
    const result=await inspect('ep-synthetic.us-west-2.aws.neon.tech',{lookup,connect});
    assert.equal(calls,4);
    assert.ok(result.attempts.every(a=>a.code==='UNCLASSIFIED'));
  `)
})

test('URLs and non-Neon targets are rejected before network calls', () => {
  run(`
    let calls=0;
    const lookup=async()=>{calls++;return []};
    await assert.rejects(inspect('postgres://private:password@example.test/db',{lookup}),{stage:'hostname-input',code:'NEON_HOSTNAME_ONLY_REQUIRED'});
    await assert.rejects(inspect('other.example.test',{lookup}),{message:'Connection inspection stopped.'});
    assert.equal(calls,0);
  `)
})
