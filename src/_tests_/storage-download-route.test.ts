/** @jest-environment node */
import { GET, HEAD } from '@/app/api/storage/download/route'
import { withUserContext } from '@/db'
import { getSession } from '@/lib/auth'
import { auditStoredObjectAccess, authorizeStoredObject, authorizeClientDocument } from '@/lib/storage/authorization'
import { downloadFile, getFileMetadata } from '@/lib/storage/client'
import { STORAGE_DOWNLOAD_MAX_BYTES, STORAGE_UPLOAD_MAX_BYTES } from '@/lib/storage/contracts'
import { CLIENT_DOCUMENT_DATABASE_UPDATE_MESSAGE } from '@/lib/client-documents'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('@/db', () => ({
  __esModule: true,
  default: jest.fn(),
  withUserContext: jest.fn((_id, _role, _agencyId, operation: () => unknown) => operation()),
}))
jest.mock('@/lib/storage/authorization', () => ({
  authorizeStoredObject: jest.fn(),
  authorizeClientDocument: jest.fn(),
  auditStoredObjectAccess: jest.fn(),
}))
jest.mock('@/lib/storage/client', () => ({ downloadFile: jest.fn(), getFileMetadata: jest.fn() }))

const USER_ID = '00000000-0000-4000-8000-000000000001'
const RECORD_ID = '00000000-0000-4000-8000-000000000002'
const PATH = 'lead-id/generated-object-id.pdf'

test('missing database relations fail closed as unavailable before any blob read', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {})
  try {
    jest.mocked(authorizeStoredObject).mockRejectedValueOnce({ code: '42P01', message: 'Synthetic private provider context' })
    const response = await GET(new Request('https://app.example.test/api/storage/download?bucket=patient-documents&path=synthetic.pdf'))
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: CLIENT_DOCUMENT_DATABASE_UPDATE_MESSAGE })
    expect(downloadFile).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith('[storage] Read failed', { stage: 'record-authorization', code: '42P01' })
  } finally { log.mockRestore() }
})

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getSession).mockResolvedValue({
    user: { id: USER_ID },
    profile: { role: 'company_owner', agency_id: '00000000-0000-4000-8000-000000000003' },
  } as Awaited<ReturnType<typeof getSession>>)
  jest.mocked(authorizeStoredObject).mockResolvedValue({
    agencyId: '00000000-0000-4000-8000-000000000003',
    recordId: RECORD_ID,
    tableName: 'lead_documents',
    downloadFileName: 'Résumé "final".pdf',
  })
  jest.mocked(downloadFile).mockResolvedValue({
    stream: new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])); controller.close() } }),
    contentLength: 3,
    contentType: 'application/pdf',
  })
  jest.mocked(getFileMetadata).mockResolvedValue({ contentLength: 3, contentType: 'application/pdf' })
})

test('HEAD independently authorizes and audits metadata without reading or returning file bytes', async () => {
  const response = await HEAD(new Request('https://uat.example.test/api/storage/download?bucket=application-documents&path=synthetic.pdf', { method: 'HEAD' }))
  expect(response.status).toBe(200)
  expect(response.headers.get('content-length')).toBe('3')
  expect(await response.text()).toBe('')
  expect(downloadFile).not.toHaveBeenCalled()
  expect(getFileMetadata).toHaveBeenCalledWith('application-documents', 'synthetic.pdf', STORAGE_DOWNLOAD_MAX_BYTES)
  expect(auditStoredObjectAccess).toHaveBeenCalledWith(USER_ID, expect.objectContaining({ recordId: RECORD_ID }), 'METADATA')
})

test('HEAD denies unauthenticated or unregistered access before checking provider metadata', async () => {
  const request = new Request('https://uat.example.test/api/storage/download?bucket=application-documents&path=synthetic.pdf', { method: 'HEAD' })
  jest.mocked(getSession).mockResolvedValueOnce(null)
  expect((await HEAD(request)).status).toBe(401)
  jest.mocked(authorizeStoredObject).mockResolvedValueOnce(null)
  expect((await HEAD(request)).status).toBe(404)
  expect(getFileMetadata).not.toHaveBeenCalled()
  expect(downloadFile).not.toHaveBeenCalled()
  expect(auditStoredObjectAccess).toHaveBeenCalledWith(USER_ID, {
    agencyId: '00000000-0000-4000-8000-000000000003', recordId: USER_ID, tableName: 'user_profiles',
  }, 'ACCESS_DENIED')
})

test('HEAD fails closed on metadata or audit failure and never includes an error body', async () => {
  const request = new Request('https://uat.example.test/api/storage/download?bucket=application-documents&path=synthetic.pdf', { method: 'HEAD' })
  jest.mocked(getFileMetadata).mockResolvedValueOnce(null)
  const unavailable = await HEAD(request)
  expect(unavailable.status).toBe(503)
  expect(await unavailable.text()).toBe('')
  jest.mocked(auditStoredObjectAccess).mockRejectedValueOnce(new Error('synthetic-private-error'))
  const rejected = await HEAD(request)
  expect(rejected.status).toBe(500)
  expect(await rejected.text()).toBe('')
})

test('streams an authorized document with its database filename and audits the download', async () => {
  const request = new Request(
    `https://uat.example.test/api/storage/download?bucket=lead-documents&path=${encodeURIComponent(PATH)}&filename=attacker.exe`
  )
  const response = await GET(request)

  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('application/pdf')
  expect(response.headers.get('content-length')).toBe('3')
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(response.headers.get('content-disposition')).toBe(
    `attachment; filename="R_sum_ _final_.pdf"; filename*=UTF-8''R%C3%A9sum%C3%A9%20_final_.pdf`
  )
  expect(response.headers.get('content-disposition')).not.toContain('attacker.exe')
  expect(authorizeStoredObject).toHaveBeenCalledWith('lead-documents', PATH)
  expect(auditStoredObjectAccess).toHaveBeenCalledWith(
    USER_ID,
    expect.objectContaining({ recordId: RECORD_ID }),
    'DOWNLOAD'
  )
  expect(withUserContext).toHaveBeenCalledTimes(2)
  expect(downloadFile).toHaveBeenCalledWith('lead-documents', PATH, STORAGE_DOWNLOAD_MAX_BYTES)
})

test('allows migrated documents above the new-upload limit without changing uploads', async () => {
  const bytes = 24 * 1024 * 1024
  expect(STORAGE_UPLOAD_MAX_BYTES).toBe(10 * 1024 * 1024)
  expect(STORAGE_DOWNLOAD_MAX_BYTES).toBe(50 * 1024 * 1024)
  jest.mocked(downloadFile).mockResolvedValueOnce({
    stream: new ReadableStream({ start(controller) { controller.close() } }),
    contentLength: bytes, contentType: 'application/pdf',
  })
  const response = await GET(new Request('https://uat.example.test/api/storage/download?bucket=application-documents&path=synthetic.pdf'))
  expect(response.status).toBe(200)
  expect(response.headers.get('content-length')).toBe(String(bytes))
  expect(downloadFile).toHaveBeenCalledWith('application-documents', 'synthetic.pdf', 50 * 1024 * 1024)
})

test('does not read bytes for unauthorized objects or return a file when auditing fails', async () => {
  const request = new Request('https://uat.example.test/api/storage/download?bucket=application-documents&path=synthetic.pdf')
  jest.mocked(authorizeStoredObject).mockResolvedValueOnce(null)
  expect((await GET(request)).status).toBe(404)
  expect(downloadFile).not.toHaveBeenCalled()
  jest.mocked(auditStoredObjectAccess).mockRejectedValueOnce(new Error('synthetic audit failure'))
  const response = await GET(request)
  expect(response.status).toBe(500)
  expect(await response.json()).toEqual({ error: 'Unable to download document' })
})

test('rejects missing authentication, invalid input, unregistered objects, and storage failures', async () => {
  jest.mocked(getSession).mockResolvedValueOnce(null)
  expect((await GET(new Request('https://uat.example.test/api/storage/download?bucket=lead-documents&path=x'))).status).toBe(401)

  expect((await GET(new Request('https://uat.example.test/api/storage/download'))).status).toBe(400)

  jest.mocked(authorizeStoredObject).mockResolvedValueOnce(null)
  expect((await GET(new Request('https://uat.example.test/api/storage/download?bucket=lead-documents&path=x'))).status).toBe(404)

  jest.mocked(downloadFile).mockResolvedValueOnce(null)
  expect((await GET(new Request('https://uat.example.test/api/storage/download?bucket=lead-documents&path=x'))).status).toBe(503)
})


test('library downloads resolve the authorized ID and ignore caller-supplied storage locations',async()=>{
  jest.mocked(authorizeClientDocument).mockResolvedValueOnce({recordId:RECORD_ID,agencyId:'00000000-0000-4000-8000-000000000003',tableName:'client_document_files',downloadFileName:'Synthetic incident.pdf',bucket:'patient-documents',path:'synthetic/authorized.pdf'})
  const response=await GET(new Request('https://uat.example.test/api/storage/download?documentId='+RECORD_ID+'&bucket=lead-documents&path=synthetic-forged.pdf'))
  expect(response.status).toBe(200)
  expect(downloadFile).toHaveBeenCalledWith('patient-documents','synthetic/authorized.pdf',STORAGE_DOWNLOAD_MAX_BYTES)
  expect(authorizeStoredObject).not.toHaveBeenCalled()
  expect(auditStoredObjectAccess).toHaveBeenCalledWith(USER_ID,expect.objectContaining({tableName:'client_document_files'}),'DOWNLOAD')
})

test('a missing, removed or unauthorized library ID never returns document bytes',async()=>{
  jest.mocked(authorizeClientDocument).mockResolvedValueOnce(null)
  expect((await GET(new Request('https://uat.example.test/api/storage/download?documentId='+RECORD_ID))).status).toBe(404)
  expect(downloadFile).not.toHaveBeenCalled()
})
