'use client'

import { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react'
import { Download, Pencil, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import DataTable, { type DataTableColumn } from '@/components/ui/DataTable'
import ClientContractEditor from '@/components/ClientContractEditor'
import ClientDocumentLibrary from '@/components/ClientDocumentLibrary'
import Modal from '@/components/Modal'
import Button from '@/components/ui/PrimaryButton'
import { listClientDocumentsAction } from '@/app/actions/client-documents'
import { saveClientDocument } from '@/lib/storage/browser'
import type { ClientDocumentPage } from '@/lib/client-documents'
import { listClientContractsAction, readContractEditorAction, changeClientContractAction } from '@/app/actions/client-contracts'
import type { ContractListPage, ContractListRow } from '@/lib/repositories/client-contract-list'
import type { PatientServiceContractRow } from '@/lib/repositories/patient-service-contracts'
import type { ServiceContractListInput } from '@/lib/schemas/patient-service-contracts'

const localDate = () => { const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}` }
const name = (row: ContractListRow) => row.contract_name?.trim() || row.contract_type
const columns: DataTableColumn<ContractListRow>[] = [
  {key:'name',label:'Contract',sortable:true,render:r=>name(r)},
  {key:'service_type',label:'Service type',sortable:true,render:r=>r.service_type==='skilled'?'Skilled':'Non-Skilled'},
  {key:'effective_date',label:'Effective dates',sortable:true,render:r=><>{r.effective_date} — {r.end_date || 'Open-ended'}</>},
  {key:'bill_rate',label:'Bill rate',sortable:true,render:r=>r.bill_rate==null?'—':`$${Number(r.bill_rate).toFixed(2)} / ${r.bill_unit_type}`},
  {key:'hours',label:'Weekly hours',render:r=>r.weekly_hours_limit??'—'},
  {key:'status',label:'Status',render:r=>r.status},
  {key:'phase',label:'Phase',sortable:true,render:r=>r.phase},
]
export default function ClientServiceContracts({patientId,onChanged,onInteractionLockChange,nested = false,initialContractId}: {initialContractId?:string;patientId:string;onChanged?:(created?:PatientServiceContractRow)=>Promise<void>;onInteractionLockChange?:(locked:boolean)=>void;nested?:boolean}) {
  const [query,setQuery]=useState<ServiceContractListInput>({patientId,page:0,search:'',serviceType:'all',phase:'all',sort:'effective_date',dir:'desc',asOf:localDate()})
  const [search,setSearch]=useState(''), [refresh,setRefresh]=useState(0)
  const [data,setData]=useState<ContractListPage>({rows:[],totalCount:0,summary:[]})
  const [loading,setLoading]=useState(true), [error,setError]=useState<string|null>(null), [busy,setBusy]=useState(false)
  const [editor,setEditor]=useState<{contract:PatientServiceContractRow|null}|null>(null)
  const [documents,setDocuments]=useState<{row:ContractListRow;page:ClientDocumentPage}|null>(null)
  const [downloadingId,setDownloadingId]=useState<string|null>(null)
  const [documentsLocked,setDocumentsLocked]=useState(false)
  const request=useRef<{key:string;promise:ReturnType<typeof listClientContractsAction>}|null>(null)
  useEffect(()=>{onInteractionLockChange?.(busy||!!editor||!!documents);return()=>onInteractionLockChange?.(false)},[busy,editor,documents,onInteractionLockChange])
  useEffect(()=>{const timer=setTimeout(()=>setQuery(p=>p.search===search?p:{...p,search,page:0}),400);return()=>clearTimeout(timer)},[search])
  useEffect(()=>{
    let current=true
    const input={...query,patientId}, key=JSON.stringify([input,refresh])
    if(request.current?.key!==key) request.current={key,promise:listClientContractsAction(input)}
    setLoading(true);setError(null)
    void request.current.promise.then(result=>{
      if(!current)return
      if(!result.success){setError(result.error);return}
      if(query.page>0 && query.page*25>=result.data.totalCount){setQuery(p=>({...p,page:Math.max(0,Math.ceil(result.data.totalCount/25)-1)}));return}
      setData(result.data)
    }).catch(()=>{if(current)setError('Unable to load contracts. Try again.')}).finally(()=>{if(current)setLoading(false)})
    return()=>{current=false}
  },[patientId,query,refresh])
  const changed=async(created?:PatientServiceContractRow)=>{
    setRefresh(n=>n+1)
    try{await onChanged?.(created)}catch{toast.error('Contract saved. Refresh Schedule before making further changes.')}
  }
  const editorRequest=useRef(0)
  const editorRead=useRef<{key:string;promise:ReturnType<typeof readContractEditorAction>}|null>(null)
  const invalidateEditor=useCallback(()=>{++editorRequest.current},[])
  useEffect(()=>invalidateEditor,[invalidateEditor,patientId])
  const open=useCallback(async(row:{id:string})=>{
    const version=++editorRequest.current
    const key=patientId+':'+row.id
    if(editorRead.current?.key!==key)editorRead.current={key,promise:readContractEditorAction(patientId,row.id)}
    const pending=editorRead.current.promise
    setBusy(true)
    try{const result=await pending;if(version!==editorRequest.current)return;if(!result.success){toast.error(result.error);return}setEditor({contract:result.data})}
    catch{if(version===editorRequest.current)toast.error('Unable to open contract. Try again.')}finally{if(editorRead.current?.promise===pending)editorRead.current=null;if(version===editorRequest.current)setBusy(false)}
  },[patientId])
  const deepLink=useRef<string|null>(null)
  useEffect(()=>{
    if(!initialContractId)return
    const key=patientId+':'+initialContractId
    if(deepLink.current===key)return
    deepLink.current=key
    void open({id:initialContractId})
    return()=>{deepLink.current=null}
  },[initialContractId,patientId,open])
  const mutate=async(row:ContractListRow,operation:'active'|'inactive'|'delete')=>{
    if(operation==='delete'&&!window.confirm('Delete this contract permanently? This action cannot be undone.'))return
    setBusy(true)
    try{const result=await changeClientContractAction(row.id,operation);if(!result.success){toast.error(result.error);return}await changed()}
    catch{toast.error('Unable to confirm this change. Refresh contracts before retrying.')}finally{setBusy(false)}
  }
  const downloadRequest=useRef(0), downloadInFlight=useRef(false)
  const downloadScope=useRef(patientId)
  useLayoutEffect(()=>{
    if(downloadScope.current===patientId)return
    downloadScope.current=patientId
    ++downloadRequest.current;downloadInFlight.current=false
    setBusy(false);setDownloadingId(null);setDocuments(null)
  },[patientId])
  useEffect(()=>()=>{++downloadRequest.current;downloadInFlight.current=false},[patientId])
  const downloadContract=async(row:ContractListRow)=>{
    if(downloadInFlight.current||busy||editor||documents)return
    downloadInFlight.current=true
    const version=++downloadRequest.current
    setBusy(true);setDownloadingId(row.id)
    try{
      const result=await listClientDocumentsAction({patientId,contractId:row.id,page:0,search:'',source:'contract',type:'all',sort:'uploaded',dir:'desc'})
      if(version!==downloadRequest.current)return
      if(!result.success){toast.error(result.error);return}
      if(result.data.totalCount===0){toast.info('No documents are attached to this contract.');return}
      if(result.data.totalCount===1&&result.data.rows.length===1){
        const file=result.data.rows[0]
        await saveClientDocument(file.id,file.file_name)
      }else if(result.data.totalCount>1){
        setDocuments({row,page:result.data})
      }else{
        toast.error('Unable to confirm the contract documents. Refresh and try again.')
      }
    }catch{
      if(version===downloadRequest.current)toast.error('Unable to download this document. Retry or contact your administrator if the problem continues.')
    }finally{
      if(version===downloadRequest.current){downloadInFlight.current=false;setBusy(false);setDownloadingId(null)}
    }
  }
  return <section className="space-y-4" aria-label="Service Contracts">
    <div><h2 className="text-lg font-semibold">Service Contracts</h2><p className="text-sm text-gray-500">Manage billing contracts, weekly hours and contract history.</p></div>
    <p className="text-sm text-gray-500">Contracts may overlap. Weekly hours apply separately to each contract; any overall client cap still applies.</p>
    <DataTable label="Client service contracts" entityLabel="contracts" rows={data.rows} columns={[...columns, {
      key:'documents',label:'Download',className:'w-12 text-right whitespace-nowrap',render:row=><Button type="button" variant="ghost" size="sm" icon={Download} iconOnly
        className="hover:text-info hover:bg-info-subtle" title="Download contract documents"
        aria-label={`Download documents for ${name(row)}`} disabled={busy||!!editor||!!documents}
        loading={downloadingId===row.id} onClick={()=>void downloadContract(row)} />,
    }]} getRowKey={r=>r.id} getRowLabel={name}
      pagination={{page:query.page,pageSize:25,totalCount:data.totalCount,onPageChange:page=>setQuery(p=>p.page===page?p:{...p,page})}}
      search={{value:search,onChange:setSearch,label:'Search contracts',placeholder:'Search contracts…'}}
      filters={[
        {key:'service',label:'Service type',value:query.serviceType,options:[{value:'all',label:'All service types'},{value:'non_skilled',label:'Non-Skilled'},{value:'skilled',label:'Skilled'}],onChange:value=>setQuery(p=>({...p,serviceType:value as ServiceContractListInput['serviceType'],page:0}))},
        {key:'phase',label:'Contract phase',value:query.phase,options:['all','current','future','ended'].map(value=>({value,label:value==='all'?'All phases':value})),onChange:value=>setQuery(p=>({...p,phase:value as ServiceContractListInput['phase'],page:0}))},
      ]}
      sort={{value:{key:query.sort,dir:query.dir},onChange:key=>setQuery(p=>({...p,sort:key as ServiceContractListInput['sort'],dir:p.sort===key&&p.dir==='asc'?'desc':'asc',page:0}))}}
      addAction={{label:'Add Contract',onClick:()=>setEditor({contract:null})}} onRefresh={()=>setRefresh(v=>v+1)}
      rowNavigation={{columnKey:'name',onOpen:row=>void open(row)}}
      rowActions={row=>[
        {label:'Edit Contract',icon:Pencil,onClick:()=>void open(row)},
        {label:'Set Active',hidden:row.status==='active',onClick:()=>void mutate(row,'active')},
        {label:'Set Inactive',hidden:row.status==='inactive',onClick:()=>void mutate(row,'inactive')},
        {label:'Delete Contract',icon:Trash2,destructive:true,onClick:()=>void mutate(row,'delete')},
      ]} loading={loading} error={error} onRetry={()=>setRefresh(v=>v+1)} disabled={busy||!!editor||!!documents} emptyMessage="No contracts match these filters."/>
    {documents&&<Modal isOpen title="Download contract documents" subtitle={name(documents.row)} size="xl" lockBodyScroll={!nested} closeOnEscape={!documentsLocked} onClose={()=>{if(!documentsLocked)setDocuments(null)}}>
      <ClientDocumentLibrary key={documents.row.id} patientId={patientId} contractId={documents.row.id} initialPage={documents.page} allowUpload={false} nested onInteractionLockChange={setDocumentsLocked} />
    </Modal>}
    {editor&&<ClientContractEditor key={editor.contract?.id??'new'} patientId={patientId} contract={editor.contract} nested={nested} onClose={()=>{setEditor(null);setRefresh(v=>v+1)}} onSaved={row=>{setEditor(null);void changed(editor.contract?undefined:row)}}/>}
  </section>
}
