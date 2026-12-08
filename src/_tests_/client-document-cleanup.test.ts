/** @jest-environment node */
import {DELETE} from '@/app/api/storage/upload/route'
import {getSession} from '@/lib/auth'
import {authorizeStorageUpload,auditStoredObjectAccess} from '@/lib/storage/authorization'
import {removeFiles} from '@/lib/storage/client'
import {readStorageCleanupToken} from '@/lib/storage/cleanup-token'
import {lockClientDocumentUpload,registeredClientDocumentUpload} from '@/lib/repositories/client-documents'
jest.mock('server-only',()=>({}),{virtual:true})
jest.mock('@/lib/auth',()=>({getSession:jest.fn()}))
jest.mock('@/db',()=>({withUserContext:async(_u:unknown,_r:unknown,_a:unknown,run:()=>Promise<unknown>)=>run()}))
jest.mock('@/lib/storage/authorization',()=>({authorizeStorageUpload:jest.fn(),auditStoredObjectAccess:jest.fn()}))
jest.mock('@/lib/storage/client',()=>({uploadFile:jest.fn(),removeFiles:jest.fn()}))
jest.mock('@/lib/storage/cleanup-token',()=>({createStorageCleanupToken:jest.fn(),readStorageCleanupToken:jest.fn()}))
jest.mock('@/lib/repositories/agency-documents',()=>({}))
jest.mock('@/lib/repositories/client-documents',()=>({lockClientDocumentUpload:jest.fn(),registeredClientDocumentUpload:jest.fn()}))
jest.mock('@/lib/storage/license-upload-cleanup',()=>({}))
const path='synthetic-patient/contracts/synthetic-contract/file.pdf'
const request=()=>new Request('https://app.example.test/api/storage/upload',{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({path,cleanupToken:'synthetic'})})
beforeEach(()=>{
  jest.resetAllMocks()
  jest.mocked(getSession).mockResolvedValue({user:{id:'synthetic-actor'},profile:{role:'company_owner',agency_id:'synthetic-agency'}} as never)
  jest.mocked(readStorageCleanupToken).mockReturnValue({actorId:'synthetic-actor',agencyId:'synthetic-agency',recordId:'synthetic-contract',tableName:'patient_service_contracts',bucket:'patient-documents',path,expiresAt:Date.now()+60000})
  jest.mocked(authorizeStorageUpload).mockResolvedValue({agencyId:'synthetic-agency',recordId:'synthetic-contract',tableName:'patient_service_contracts',bucket:'patient-documents',pathPrefix:'synthetic-patient/contracts/synthetic-contract/'})
  jest.mocked(removeFiles).mockResolvedValue({error:null})
})
test('replaying cleanup proof cannot delete a committed or retained file',async()=>{
  jest.mocked(registeredClientDocumentUpload).mockResolvedValue(true)
  expect((await DELETE(request())).status).toBe(409)
  expect(lockClientDocumentUpload).toHaveBeenCalledWith(path)
  expect(registeredClientDocumentUpload).toHaveBeenCalledWith(path,'patient-documents')
  expect(removeFiles).not.toHaveBeenCalled()
})
test('uncommitted cleanup rechecks authorization and serializes with commit before removing bytes',async()=>{
  jest.mocked(registeredClientDocumentUpload).mockResolvedValue(false)
  expect((await DELETE(request())).status).toBe(200)
  expect(authorizeStorageUpload).toHaveBeenCalledWith('client-contract-document','synthetic-contract')
  expect(removeFiles).toHaveBeenCalledWith('patient-documents',[path],{strict:true})
  expect(auditStoredObjectAccess).toHaveBeenCalledWith('synthetic-actor',expect.anything(),'DELETE')
})
test('revoked access rejects cleanup before object deletion',async()=>{
  jest.mocked(authorizeStorageUpload).mockResolvedValue(null)
  expect((await DELETE(request())).status).toBe(404)
  expect(removeFiles).not.toHaveBeenCalled()
})

test('audit failure stops cleanup before any external file deletion',async()=>{
  jest.mocked(auditStoredObjectAccess).mockRejectedValueOnce(new Error('Synthetic audit failure'))
  expect((await DELETE(request())).status).toBe(500)
  expect(removeFiles).not.toHaveBeenCalled()
})

test.each([true,false])('lead-file cleanup protects committed files (%s) and reauthorizes the source',async registered=>{
  jest.mocked(readStorageCleanupToken).mockReturnValue({actorId:'synthetic-actor',agencyId:'synthetic-agency',recordId:'synthetic-lead',tableName:'leads',bucket:'lead-documents',path,expiresAt:Date.now()+60000})
  jest.mocked(authorizeStorageUpload).mockResolvedValue({agencyId:'synthetic-agency',recordId:'synthetic-lead',tableName:'leads',bucket:'lead-documents',pathPrefix:'synthetic-patient/'})
  jest.mocked(registeredClientDocumentUpload).mockResolvedValue(registered)
  expect((await DELETE(request())).status).toBe(registered?409:200)
  expect(authorizeStorageUpload).toHaveBeenCalledWith('lead-document','synthetic-lead')
  expect(registeredClientDocumentUpload).toHaveBeenCalledWith(path,'lead-documents')
  expect(removeFiles).toHaveBeenCalledTimes(registered?0:1)
})
