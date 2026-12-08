/** @jest-environment jsdom */
import { StrictMode } from 'react'
import { fireEvent,render,screen,waitFor,within } from '@testing-library/react'
import ClientDocumentLibrary from '@/components/ClientDocumentLibrary'
import ClientContractEditor from '@/components/ClientContractEditor'
import ClientServiceContracts from '@/components/ClientServiceContracts'
import { listClientDocumentsAction } from '@/app/actions/client-documents'
import { saveClientContractAction, listClientContractsAction, readContractEditorAction } from '@/app/actions/client-contracts'
import { saveClientDocument } from '@/lib/storage/browser'
import { uploadClientDocumentFiles } from '@/lib/storage/client-document-uploads'
import type { ClientDocumentRow } from '@/lib/client-documents'
import { toast } from 'sonner'

jest.mock('@/app/actions/client-documents',()=>({listClientDocumentsAction:jest.fn(),removeClientDocumentAction:jest.fn()}))
jest.mock('@/app/actions/client-contracts',()=>({saveClientContractAction:jest.fn(),listClientContractsAction:jest.fn(),readContractEditorAction:jest.fn(),changeClientContractAction:jest.fn()}))
jest.mock('@/lib/storage/browser',()=>({saveClientDocument:jest.fn()}))
jest.mock('@/lib/storage/client-document-uploads',()=>({clientDocumentFileError:()=>null,uploadClientDocumentFiles:jest.fn()}))
jest.mock('sonner',()=>({toast:{error:jest.fn(),success:jest.fn(),info:jest.fn()}}))
const id=(n:number)=>'57000000-0000-4000-8000-'+String(n).padStart(12,'0')
const patient=id(1),contract=id(2),file=id(3)
const row:ClientDocumentRow={id:file,patient_id:patient,source_type:'contract',source_record_id:contract,file_name:'Synthetic agreement.pdf',document_type:'Service contract',size_bytes:100,uploaded_at:'2026-12-01T12:00:00Z',source_title:'Synthetic agreement',source_available:true}
const savedContract={id:contract,patient_id:patient,agency_id:id(4),contract_name:'Synthetic agreement',contract_type:'Private Pay',service_type:'non_skilled',billing_code_id:null,bill_rate:null,bill_unit_type:'hour',weekly_hours_limit:null,effective_date:'2026-12-01',end_date:null,status:'active',note:null,bill_mileage:false,mileage_bill_rate_per_mile:null,created_at:'2026-12-01',updated_at:'2026-12-01'}
beforeEach(()=>{
  jest.resetAllMocks()
  jest.mocked(listClientDocumentsAction).mockResolvedValue({success:true,data:{rows:[row],totalCount:1,types:['Service contract']}})
  jest.mocked(saveClientContractAction).mockResolvedValue({success:true,data:savedContract} as never)
  jest.mocked(listClientContractsAction).mockResolvedValue({success:true,data:{rows:[],totalCount:0,summary:[]}})
  jest.mocked(readContractEditorAction).mockResolvedValue({success:true,data:savedContract} as never)
  jest.mocked(saveClientDocument).mockResolvedValue(undefined)
  jest.mocked(uploadClientDocumentFiles).mockResolvedValue({completed:1,remaining:[],error:null})
})

test('a contract opened from its document link resolves under StrictMode without duplicate reads', async()=>{
  render(<StrictMode><ClientServiceContracts patientId={patient} initialContractId={contract}/></StrictMode>)
  await screen.findByRole('heading',{name:'Edit Contract'})
  expect(readContractEditorAction).toHaveBeenCalledTimes(1)
  expect(readContractEditorAction).toHaveBeenCalledWith(patient,contract)
})

test('an unconfirmed contract save blocks duplicate submissions until the editor is closed and refreshed', async()=>{
  jest.mocked(saveClientContractAction).mockRejectedValueOnce(new Error('Synthetic lost confirmation'))
  const onClose=jest.fn()
  render(<ClientContractEditor patientId={patient} contract={null} onClose={onClose} onSaved={jest.fn()}/>)
  fireEvent.click(screen.getByRole('button',{name:'Save Contract'}))
  await screen.findByText('Unable to confirm the save. Close this window to refresh contracts before trying again.')
  expect(screen.getByRole('button',{name:'Save Contract'})).toBeDisabled()
  fireEvent.click(screen.getByRole('button',{name:'Save Contract'}))
  expect(saveClientContractAction).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button',{name:'Cancel'}))
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('an uncertain attachment commit blocks reuploading the same file until refresh while preserving its saved contract',async()=>{
  const file=new File(['synthetic'],'synthetic.pdf',{type:'application/pdf'}),onSaved=jest.fn()
  jest.mocked(uploadClientDocumentFiles).mockResolvedValueOnce({completed:0,remaining:[file],error:'Synthetic confirmation unavailable.',unconfirmed:true})
  render(<ClientContractEditor patientId={patient} contract={null} onClose={jest.fn()} onSaved={onSaved}/>)
  fireEvent.change(screen.getByLabelText('Choose client documents'),{target:{files:[file]}})
  fireEvent.click(screen.getByRole('button',{name:'Save Contract'}))
  await screen.findByText(/Contract saved. Synthetic confirmation unavailable./)
  expect(screen.getByRole('button',{name:'Save Contract'})).toBeDisabled()
  fireEvent.click(screen.getByRole('button',{name:'Cancel'}))
  expect(onSaved).toHaveBeenCalledWith(savedContract)
})

test('unopened/draft contract attachments do not fetch, and StrictMode deduplicates one opened library',async()=>{
  const view=render(<ClientDocumentLibrary patientId={patient} draftContract />)
  expect(listClientDocumentsAction).not.toHaveBeenCalled()
  view.unmount()
  render(<StrictMode><ClientDocumentLibrary patientId={patient}/></StrictMode>)
  await screen.findByRole('button',{name:'Open Synthetic agreement.pdf'})
  expect(listClientDocumentsAction).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('link',{name:'Synthetic agreement'})).toHaveAttribute('href','/pages/agency/clients/'+patient+'?tab=contracts&contract='+contract)
})

test('filters, sorting and search are sent to the server rather than applied to the current page',async()=>{
  render(<ClientDocumentLibrary patientId={patient}/>)
  await screen.findByRole('button',{name:'Open Synthetic agreement.pdf'})
  fireEvent.change(screen.getByRole('combobox',{name:'Document source'}),{target:{value:'incident'}})
  await waitFor(()=>expect(listClientDocumentsAction).toHaveBeenLastCalledWith(expect.objectContaining({source:'incident',page:0})))
  fireEvent.click(screen.getByRole('button',{name:'Sort by Document'}))
  await waitFor(()=>expect(listClientDocumentsAction).toHaveBeenLastCalledWith(expect.objectContaining({sort:'name',dir:'asc'})))
  fireEvent.change(screen.getByRole('textbox',{name:'Search documents'}),{target:{value:'Synthetic'}})
  await waitFor(()=>expect(listClientDocumentsAction).toHaveBeenLastCalledWith(expect.objectContaining({search:'Synthetic',page:0})))
})

test('clickable details reuse metadata and download through the authorized document ID',async()=>{
  render(<ClientDocumentLibrary patientId={patient}/>)
  fireEvent.click(await screen.findByRole('button',{name:'Open Synthetic agreement.pdf'}))
  expect(screen.getByRole('heading',{name:'Document details'})).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button',{name:'Download'}))
  await waitFor(()=>expect(saveClientDocument).toHaveBeenCalledWith(file,'Synthetic agreement.pdf'))
  expect(listClientDocumentsAction).toHaveBeenCalledTimes(1)
})

test('the visible row download skips details, blocks duplicate downloads and preserves local errors',async()=>{
  let rejectDownload!:(error:Error)=>void
  jest.mocked(saveClientDocument).mockImplementationOnce(()=>new Promise((_,reject)=>{rejectDownload=reject}))
  render(<ClientDocumentLibrary patientId={patient}/>)
  const button=await screen.findByRole('button',{name:'Download Synthetic agreement.pdf'})
  expect(button).toHaveTextContent('')
  expect(button).toHaveAttribute('title','Download')
  expect(button.querySelector('svg')).toBeInTheDocument()
  fireEvent.click(button)
  expect(screen.queryByRole('heading',{name:'Document details'})).not.toBeInTheDocument()
  expect(button).toBeDisabled()
  fireEvent.click(button)
  expect(saveClientDocument).toHaveBeenCalledTimes(1)
  expect(saveClientDocument).toHaveBeenCalledWith(file,'Synthetic agreement.pdf')
  rejectDownload(new Error('Synthetic storage unavailable'))
  await screen.findByRole('alert')
  expect(button).toBeEnabled()
  expect(listClientDocumentsAction).toHaveBeenCalledTimes(1)
})

test('contract downloads defer bounded attachment loading until clicked and never open the editor',async()=>{
  jest.mocked(listClientContractsAction).mockResolvedValue({success:true,data:{rows:[{...savedContract,phase:'current'}],totalCount:1,summary:[]}} as never)
  const second={...row,id:id(5),file_name:'Synthetic second.pdf'}
  jest.mocked(listClientDocumentsAction).mockResolvedValue({success:true,data:{rows:[row,second],totalCount:2,types:['Service contract']}})
  render(<StrictMode><ClientServiceContracts patientId={patient}/></StrictMode>)
  const downloadIcon=await screen.findByRole('button',{name:'Download documents for Synthetic agreement'})
  expect(downloadIcon).toHaveTextContent('')
  expect(downloadIcon).toHaveAttribute('title','Download contract documents')
  expect(downloadIcon.querySelector('svg')).toBeInTheDocument()
  fireEvent.click(downloadIcon)
  await screen.findByRole('button',{name:'Download Synthetic second.pdf'})
  expect(listClientDocumentsAction).toHaveBeenCalledTimes(1)
  expect(listClientDocumentsAction).toHaveBeenCalledWith(expect.objectContaining({patientId:patient,contractId:contract,page:0,source:'contract'}))
  expect(readContractEditorAction).not.toHaveBeenCalled()
  expect(screen.queryByRole('button',{name:'Upload Documents'})).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button',{name:'Download Synthetic second.pdf'}))
  await waitFor(()=>expect(saveClientDocument).toHaveBeenCalledWith(second.id,second.file_name))
  const attachments=within(screen.getByRole('region',{name:'Contract documents'}))
  await waitFor(()=>expect(attachments.getByRole('button',{name:'Refresh'})).toBeEnabled())
  fireEvent.click(attachments.getByRole('button',{name:'Refresh'}))
  await waitFor(()=>expect(listClientDocumentsAction).toHaveBeenCalledTimes(2))
})

test('contract download reports failed and empty reads without opening a modal and permits retry',async()=>{
  jest.mocked(listClientContractsAction).mockResolvedValue({success:true,data:{rows:[{...savedContract,phase:'current'}],totalCount:1,summary:[]}} as never)
  jest.mocked(listClientDocumentsAction).mockResolvedValueOnce({success:false,error:'Synthetic attachment read unavailable'})
    .mockResolvedValueOnce({success:true,data:{rows:[],totalCount:0,types:[]}})
  render(<ClientServiceContracts patientId={patient}/>)
  const button=await screen.findByRole('button',{name:'Download documents for Synthetic agreement'})
  expect(listClientDocumentsAction).not.toHaveBeenCalled()
  fireEvent.click(button)
  await waitFor(()=>expect(toast.error).toHaveBeenCalledWith('Synthetic attachment read unavailable'))
  expect(screen.queryByRole('heading',{name:'Download contract documents'})).not.toBeInTheDocument()
  await waitFor(()=>expect(button).toBeEnabled())
  fireEvent.click(button)
  await waitFor(()=>expect(toast.info).toHaveBeenCalledWith('No documents are attached to this contract.'))
  expect(saveClientDocument).not.toHaveBeenCalled()
  expect(listClientDocumentsAction).toHaveBeenCalledTimes(2)
  expect(readContractEditorAction).not.toHaveBeenCalled()
})

test('one contract attachment downloads directly without a modal or editor and blocks repeat clicks',async()=>{
  jest.mocked(listClientContractsAction).mockResolvedValue({success:true,data:{rows:[{...savedContract,phase:'current'}],totalCount:1,summary:[]}} as never)
  let finish!:()=>void
  jest.mocked(saveClientDocument).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
  render(<ClientServiceContracts patientId={patient}/>)
  const button=await screen.findByRole('button',{name:'Download documents for Synthetic agreement'})
  expect(listClientDocumentsAction).not.toHaveBeenCalled()
  fireEvent.click(button)
  fireEvent.click(button)
  await waitFor(()=>expect(saveClientDocument).toHaveBeenCalledWith(file,row.file_name))
  expect(button).toBeDisabled()
  expect(listClientDocumentsAction).toHaveBeenCalledTimes(1)
  expect(saveClientDocument).toHaveBeenCalledTimes(1)
  expect(readContractEditorAction).not.toHaveBeenCalled()
  expect(screen.queryByRole('heading',{name:'Download contract documents'})).not.toBeInTheDocument()
  finish()
  await waitFor(()=>expect(button).toBeEnabled())
})

test('a failed direct contract download leaves its icon available for a fresh retry',async()=>{
  jest.mocked(listClientContractsAction).mockResolvedValue({success:true,data:{rows:[{...savedContract,phase:'current'}],totalCount:1,summary:[]}} as never)
  jest.mocked(saveClientDocument).mockRejectedValueOnce(new Error('Synthetic storage unavailable'))
  render(<ClientServiceContracts patientId={patient}/>)
  const button=await screen.findByRole('button',{name:'Download documents for Synthetic agreement'})
  fireEvent.click(button)
  await waitFor(()=>expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Unable to download')))
  expect(button).toBeEnabled()
  fireEvent.click(button)
  await waitFor(()=>expect(saveClientDocument).toHaveBeenCalledTimes(2))
  await waitFor(()=>expect(button).toBeEnabled())
  expect(listClientDocumentsAction).toHaveBeenCalledTimes(2)
})

test('a contract attachment read finishing after unmount cannot start a download',async()=>{
  jest.mocked(listClientContractsAction).mockResolvedValue({success:true,data:{rows:[{...savedContract,phase:'current'}],totalCount:1,summary:[]}} as never)
  let finish!:(result:Awaited<ReturnType<typeof listClientDocumentsAction>>)=>void
  jest.mocked(listClientDocumentsAction).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
  const view=render(<ClientServiceContracts patientId={patient}/>)
  fireEvent.click(await screen.findByRole('button',{name:'Download documents for Synthetic agreement'}))
  view.unmount()
  finish({success:true,data:{rows:[row],totalCount:1,types:[]}})
  await Promise.resolve()
  expect(saveClientDocument).not.toHaveBeenCalled()
})

test('changing the client cancels a pending contract lookup and releases its busy state',async()=>{
  jest.mocked(listClientContractsAction).mockResolvedValue({success:true,data:{rows:[{...savedContract,phase:'current'}],totalCount:1,summary:[]}} as never)
  let finish!:(result:Awaited<ReturnType<typeof listClientDocumentsAction>>)=>void
  jest.mocked(listClientDocumentsAction).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
  const view=render(<ClientServiceContracts patientId={patient}/>)
  fireEvent.click(await screen.findByRole('button',{name:'Download documents for Synthetic agreement'}))
  expect(screen.getByRole('button',{name:'Add Contract'})).toBeDisabled()
  view.rerender(<ClientServiceContracts patientId={id(9)}/>)
  await waitFor(()=>expect(screen.getByRole('button',{name:'Add Contract'})).toBeEnabled())
  finish({success:true,data:{rows:[row],totalCount:1,types:[]}})
  await Promise.resolve()
  expect(saveClientDocument).not.toHaveBeenCalled()
})

test('the table toolbar uploads through the shared workflow and refreshes without polling',async()=>{
  render(<ClientDocumentLibrary patientId={patient}/>)
  await screen.findByRole('button',{name:'Open Synthetic agreement.pdf'})
  const document=new File(['synthetic'],'synthetic.pdf',{type:'application/pdf'})
  fireEvent.change(screen.getByLabelText('Choose client documents'),{target:{files:[document]}})
  await waitFor(()=>expect(uploadClientDocumentFiles).toHaveBeenCalledWith(patient,undefined,[document]))
  await waitFor(()=>expect(listClientDocumentsAction).toHaveBeenCalledTimes(2))
})

test('new contract attachments wait for Save; partial failure retains the contract ID and only retries remaining files',async()=>{
  const first=new File(['one'],'synthetic-one.pdf',{type:'application/pdf'}),second=new File(['two'],'synthetic-two.pdf',{type:'application/pdf'}),onSaved=jest.fn()
  jest.mocked(uploadClientDocumentFiles).mockResolvedValueOnce({completed:1,remaining:[second],error:'Synthetic upload unavailable'})
  render(<ClientContractEditor patientId={patient} contract={null} onClose={jest.fn()} onSaved={onSaved}/>)
  expect(listClientDocumentsAction).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Choose client documents'),{target:{files:[first,second]}})
  expect(uploadClientDocumentFiles).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'Save Contract'}))
  await screen.findByText('Contract saved. Synthetic upload unavailable')
  expect(onSaved).not.toHaveBeenCalled()
  expect(screen.queryByText('synthetic-one.pdf')).not.toBeInTheDocument()
  expect(screen.getByText('synthetic-two.pdf')).toBeInTheDocument()
  await waitFor(()=>expect(screen.getByRole('button',{name:'Save Contract'})).toBeEnabled())
  fireEvent.click(screen.getByRole('button',{name:'Save Contract'}))
  await waitFor(()=>expect(onSaved).toHaveBeenCalledWith(savedContract))
  expect(jest.mocked(saveClientContractAction).mock.calls[1][0]).toMatchObject({id:contract})
  expect(jest.mocked(uploadClientDocumentFiles).mock.calls[1]).toEqual([patient,contract,[second]])
})
