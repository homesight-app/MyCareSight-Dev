/** @jest-environment jsdom */
import { uploadClientDocumentFiles,clientDocumentFileError } from '@/lib/storage/client-document-uploads'
import { uploadStoredFile,cleanupStoredFileWithResult } from '@/lib/storage/browser'
import { commitClientDocumentAction } from '@/app/actions/client-documents'
jest.mock('@/lib/storage/browser',()=>({uploadStoredFile:jest.fn(),cleanupStoredFileWithResult:jest.fn()}))
jest.mock('@/app/actions/client-documents',()=>({commitClientDocumentAction:jest.fn()}))
beforeEach(()=>{jest.resetAllMocks();jest.mocked(uploadStoredFile).mockResolvedValue({path:'synthetic/path.pdf',cleanupToken:'synthetic'});jest.mocked(commitClientDocumentAction).mockResolvedValue({success:true,id:'synthetic-id'});jest.mocked(cleanupStoredFileWithResult).mockResolvedValue('removed')})
test('client and contract uploads share the same commit workflow with source-bound proof',async()=>{
  const file=new File(['synthetic'],'synthetic.pdf',{type:'application/pdf'})
  expect((await uploadClientDocumentFiles('patient',undefined,[file])).completed).toBe(1)
  expect(uploadStoredFile).toHaveBeenLastCalledWith(file,'patient-document','patient')
  await uploadClientDocumentFiles('patient','contract',[file])
  expect(uploadStoredFile).toHaveBeenLastCalledWith(file,'client-contract-document','contract')
  expect(commitClientDocumentAction).toHaveBeenLastCalledWith(expect.objectContaining({patientId:'patient',contractId:'contract',name:file.name,size:file.size}))
})
test('a failed upload leaves only unconfirmed files queued and delegates cleanup to the protected boundary',async()=>{
  const files=[new File(['one'],'one.pdf',{type:'application/pdf'}),new File(['two'],'two.pdf',{type:'application/pdf'})]
  jest.mocked(commitClientDocumentAction).mockResolvedValueOnce({success:true,id:'first'}).mockResolvedValueOnce({success:false,error:'Synthetic unavailable'})
  const result=await uploadClientDocumentFiles('patient','contract',files)
  expect(result.completed).toBe(1);expect(result.remaining).toEqual([files[1]]);expect(cleanupStoredFileWithResult).toHaveBeenCalledTimes(1)
})

test('a committed attachment with a lost response leaves the retry queue when protected cleanup confirms it is attached', async()=>{
  const file=new File(['synthetic'],'synthetic.pdf',{type:'application/pdf'})
  jest.mocked(commitClientDocumentAction).mockRejectedValueOnce(new Error('Synthetic lost confirmation'))
  jest.mocked(cleanupStoredFileWithResult).mockResolvedValueOnce('attached')
  expect(await uploadClientDocumentFiles('patient','contract',[file])).toMatchObject({completed:1,remaining:[],error:null})
  expect(uploadStoredFile).toHaveBeenCalledTimes(1)
})

test('unavailable cleanup marks an upload uncertain instead of inviting a duplicate save',async()=>{
  const file=new File(['synthetic'],'synthetic.pdf',{type:'application/pdf'})
  jest.mocked(commitClientDocumentAction).mockRejectedValueOnce(new Error('Synthetic lost confirmation'))
  jest.mocked(cleanupStoredFileWithResult).mockResolvedValueOnce('unavailable')
  expect(await uploadClientDocumentFiles('patient','contract',[file])).toMatchObject({completed:0,remaining:[file],unconfirmed:true})
})
test('unsupported and empty files are rejected before a network upload',async()=>{
  const file=new File(['synthetic'],'synthetic.bin',{type:'application/octet-stream'})
  expect(clientDocumentFileError(file)).toContain('not supported')
  expect((await uploadClientDocumentFiles('patient',undefined,[file])).completed).toBe(0)
  expect(uploadStoredFile).not.toHaveBeenCalled()
  expect(clientDocumentFileError(new File([],'empty.pdf',{type:'application/pdf'}))).toContain('non-empty')
})
