'use client'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import Button from '@/components/ui/PrimaryButton'
import DataTable from '@/components/ui/DataTable'
import Modal from '@/components/Modal'
import { readClientNavigationAction } from '@/app/actions/client-navigation'
import { patientFullName } from '@/lib/patient-name'
import type { ClientNavigationResult, ClientNavigationRow } from '@/lib/schemas/client-navigation'

const columns=[{key:'name',label:'Client',render:(row:ClientNavigationRow)=>patientFullName(row)}]
export default function ClientRecordNavigation({client,tab}:{client:ClientNavigationRow & {previous_client_id?:string|null;next_client_id?:string|null};tab:string}){
  const router=useRouter()
  const [open,setOpen]=useState(false),[search,setSearch]=useState(''),[term,setTerm]=useState(''),[page,setPage]=useState(0)
  const [revision,setRevision]=useState(0),[loading,setLoading]=useState(false),[switching,setSwitching]=useState(false),[error,setError]=useState<string|null>(null)
  const [data,setData]=useState<ClientNavigationResult>({previousId:client.previous_client_id??null,nextId:client.next_client_id??null,rows:[],totalCount:0})
  const pending=useRef<{key:string;promise:ReturnType<typeof readClientNavigationAction>}|null>(null)
  useEffect(()=>{const timer=setTimeout(()=>{setTerm(search);setPage(0)},400);return()=>clearTimeout(timer)},[search])
  useEffect(()=>{
    if(!open)return
    let current=true
    const input={patientId:client.id,includeList:open,search:term,page},key=JSON.stringify([input,revision])
    if(pending.current?.key!==key)pending.current={key,promise:readClientNavigationAction(input)}
    setLoading(true);setError(null)
    void pending.current.promise.then(result=>{if(!current)return;if(result.success)setData(result.data);else setError(result.error)})
      .catch(()=>{if(current)setError('Unable to load client navigation. Try again.')}).finally(()=>{if(current)setLoading(false)})
    return()=>{current=false}
  },[client.id,open,term,page,revision])
  const navigate=(id:string)=>{if(id===client.id){setOpen(false);return}setSwitching(true);router.push(`/pages/agency/clients/${id}?tab=${tab}`)}
  const close=()=>{if(switching)return;setOpen(false);setLoading(false);setError(null)}
  return <>
    <div className="flex items-center gap-1" aria-busy={loading||switching}>
      <Button variant="secondary" icon={ChevronLeft} iconOnly aria-label="Previous client" disabled={loading||switching||!!error||!data.previousId} onClick={()=>data.previousId&&navigate(data.previousId)}/>
      <Button variant="secondary" icon={ChevronDown} iconPosition="right" disabled={switching} onClick={()=>{setLoading(true);setOpen(true)}} aria-label={`Choose client: ${patientFullName(client)}`}>{patientFullName(client)}</Button>
      <Button variant="secondary" icon={ChevronRight} iconOnly aria-label="Next client" disabled={loading||switching||!!error||!data.nextId} onClick={()=>data.nextId&&navigate(data.nextId)}/>
      {!open&&error&&<Button variant="ghost" onClick={()=>{setLoading(true);setOpen(true);setRevision(v=>v+1)}}>Retry navigation</Button>}
      {switching&&<span role="status">Loading client...</span>}
    </div>
    {open&&<Modal isOpen onClose={close} title="Choose client" size="lg">
      <DataTable label="Choose client" entityLabel="clients" rows={data.rows} columns={columns} getRowKey={r=>r.id} getRowLabel={patientFullName}
        search={{value:search,onChange:setSearch,label:'Search clients',placeholder:'Search clients by name'}}
        pagination={{page,pageSize:50,totalCount:data.totalCount,onPageChange:setPage}}
        rowNavigation={{columnKey:'name',onOpen:r=>navigate(r.id)}} loading={loading} error={error} onRetry={()=>setRevision(v=>v+1)} disabled={switching}/>
    </Modal>}
  </>
}
