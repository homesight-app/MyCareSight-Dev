/** @jest-environment node */
jest.mock('server-only',()=>({}),{virtual:true})
import {createCipheriv} from 'node:crypto'
import {EnvironmentSensitiveDataKeyProvider,AzureKeyVaultSensitiveDataKeyProvider,resetSensitiveFieldCipherForTests} from '@/lib/security/sensitive-field-cipher'
import {decryptSSN,encryptSSNWithMetadata} from '@/lib/ssn-crypto'

const bytes=Buffer.from(Array.from({length:32},(_,index)=>index))
const context={agencyId:'68000000-0000-4000-8000-000000000001',recordId:'68000000-0000-4000-8000-000000000002',field:'personnel_ssn'}

async function withKey<T>(value:string,run:()=>Promise<T>){
  const config:Record<string,string|undefined>={SENSITIVE_DATA_KEY_PROVIDER:'environment',SENSITIVE_DATA_ENVIRONMENT:'synthetic_test',
    SENSITIVE_DATA_KEYS:undefined,SSN_ENCRYPTION_KEYS:undefined,SENSITIVE_DATA_ACTIVE_KEY_ID:undefined,
    SSN_ACTIVE_KEY_VERSION:undefined,AGENCY_SSN_KEY:value}
  const previous=Object.fromEntries(Object.keys(config).map(name=>[name,process.env[name]]))
  try{
    for(const [name,entry] of Object.entries(config)){
      if(entry===undefined) delete process.env[name];else process.env[name]=entry
    }
    resetSensitiveFieldCipherForTests()
    return await run()
  }finally{
    for(const [name,entry] of Object.entries(previous)){
      if(entry===undefined) delete process.env[name];else process.env[name]=entry
    }
    resetSensitiveFieldCipherForTests()
  }
}

test.each(['hex','base64','padded-base64','uppercase-hex'])('legacy %s representation returns exactly the original 32 key bytes',async format=>{
  const value=format==='hex'?bytes.toString('hex'):format==='uppercase-hex'?bytes.toString('hex').toUpperCase():
    format==='padded-base64'?` \r\n${bytes.toString('base64')}\n`:bytes.toString('base64')
  await withKey(value,async()=>{
    const provider=new EnvironmentSensitiveDataKeyProvider()
    expect(await provider.getActiveKey()).toEqual({id:'legacy',key:bytes})
    expect(await provider.getKey('legacy')).toEqual({id:'legacy',key:bytes})
  })
})

test.each(['','synthetic malformed key',Buffer.alloc(31).toString('base64'),Buffer.alloc(33).toString('base64'),
  bytes.toString('base64').slice(0,-1),'A'.repeat(42)+'B=',bytes.toString('base64').replace(/.$/,'!'),
  bytes.toString('base64').slice(0,10)+' '+bytes.toString('base64').slice(10)])('invalid or noncanonical key input fails closed (case %#)',async value=>{
  await withKey(value,async()=>{
    await expect(new EnvironmentSensitiveDataKeyProvider().getActiveKey()).rejects.toMatchObject({code:'KEY_CONFIGURATION_INVALID'})
  })
})

test('hex and Base64 read the same existing JSON envelopes without changing key ID or authenticated context',async()=>{
  await withKey(bytes.toString('hex'),async()=>{
    const existing=await encryptSSNWithMetadata('000000000',context)
    expect(existing.keyId).toBe('legacy')
    process.env.AGENCY_SSN_KEY=bytes.toString('base64')
    resetSensitiveFieldCipherForTests()
    expect(await decryptSSN(existing.ciphertext,context)).toBe('000000000')
    const saved=await encryptSSNWithMetadata('000000000',context)
    expect(saved.keyId).toBe('legacy')
    process.env.AGENCY_SSN_KEY=bytes.toString('hex')
    resetSensitiveFieldCipherForTests()
    expect(await decryptSSN(saved.ciphertext,context)).toBe('000000000')
    await expect(decryptSSN(saved.ciphertext,{...context,recordId:context.agencyId})).rejects.toThrow()
  })
})

test('serialized key maps accept both encodings and retain each version ID',async()=>{
  await withKey(bytes.toString('base64'),async()=>{
    process.env.SENSITIVE_DATA_KEYS=JSON.stringify({old_hex:bytes.toString('hex'),existing_base64:bytes.toString('base64')})
    process.env.SENSITIVE_DATA_ACTIVE_KEY_ID='existing_base64'
    const provider=new EnvironmentSensitiveDataKeyProvider()
    expect(await provider.getActiveKey()).toEqual({id:'existing_base64',key:bytes})
    expect(await provider.getKey('old_hex')).toEqual({id:'old_hex',key:bytes})
  })
})

test('a Base64-configured legacy key decrypts the existing three- and four-part legacy formats',async()=>{
  await withKey(bytes.toString('base64'),async()=>{
    const iv=Buffer.alloc(12,3),cipher=createCipheriv('aes-256-gcm',bytes,iv)
    const encrypted=Buffer.concat([cipher.update('000000000','utf8'),cipher.final()])
    const stored=[iv.toString('hex'),cipher.getAuthTag().toString('hex'),encrypted.toString('hex')].join(':')
    expect(await decryptSSN(stored,context)).toBe('000000000')
    expect(await decryptSSN('legacy:'+stored,context)).toBe('000000000')
  })
})

test('the same strict parser supports a Base64 secret returned by Key Vault with its original version ID',async()=>{
  const fetch=jest.spyOn(global,'fetch').mockResolvedValue(new Response(JSON.stringify({
    id:'https://synthetic-vault.vault.azure.net/secrets/synthetic-key/version_1',value:bytes.toString('base64'),
  }),{status:200}))
  try{
    const provider=new AzureKeyVaultSensitiveDataKeyProvider('https://synthetic-vault.vault.azure.net','synthetic-key',
      {getToken:async()=>({token:'synthetic-token'})})
    expect(await provider.getActiveKey()).toEqual({id:'version_1',key:bytes})
  }finally{fetch.mockRestore()}
})
