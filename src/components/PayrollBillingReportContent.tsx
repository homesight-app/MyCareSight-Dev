'use client'

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { ArrowLeft, Building2, Download, Pencil, RotateCcw, Save, Users } from 'lucide-react'
import Button from '@/components/ui/PrimaryButton'
import Tabs from '@/components/ui/Tabs'
import SearchInput from '@/components/ui/SearchInput'
import DataTable, { type DataTableColumn } from '@/components/ui/DataTable'
import Modal from '@/components/Modal'
import { useForm, type FieldPath } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { payRateBatchSchema, type PayRateBatchInput, type PayRateBatch, type PayRateMutationInput } from '@/lib/schemas/caregiver-pay-rates'
import { saveCaregiverPayRatesAction } from '@/app/actions/caregiver-pay-rates'
import { toast } from 'sonner'
import { billRateBatchSchema, type PayrollReportQuery } from '@/lib/schemas/financial-maintenance'
import { getPayrollBillingReportRowsAction, createFinancialExportAction, readFinancialExportHistoryAction, getRateManagerDataAction, savePatientServiceContractBillRatesAction, type RateManagerBillRow, type RateManagerPayRow } from '@/app/actions/payroll-billing-report'
import { PAYROLL_REPORT_PAGE_SIZE, type ExportKind, type FinancialExportBatch, type PayrollBillingDetailRow, type PayrollReportPage, type ReportSummaryRow, type ReportView } from '@/lib/payroll-report-types'
import { formatVisitTimeRange } from '@/lib/visit-time-display'

type Props = {initialData:PayrollReportPage|null; initialDateFrom:string; initialDateTo:string; loadError?:string}
type ReportRow = PayrollBillingDetailRow | ReportSummaryRow
const isDetail = (row:ReportRow):row is PayrollBillingDetailRow => 'visitDate' in row
const money = (n:number) => new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n)
const hours = (n:number) => n.toFixed(2)
const unit = (value:string) => value==='visit'?'visit':value==='15_min_unit'?'15 min':'hour'
const rangeLabel = (from:string,to:string) => `${from} – ${to}`
const countLabel = (count:number, noun:string) => `${count} ${noun}${count===1?'':'s'}`

async function downloadFile(url:string) {
  const response=await fetch(url,{cache:'no-store'})
  if(!response.ok)throw new Error('Unable to download the file. Check the period and try again.')
  const filename=response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1]??'financial-export.csv'
  const objectUrl=URL.createObjectURL(await response.blob())
  const link=document.createElement('a')
  link.href=objectUrl;link.download=filename;link.click()
  setTimeout(()=>URL.revokeObjectURL(objectUrl),1000)
}

function periodPreset(days:number|'month') {
  const end=new Date(),start=new Date(end)
  if(days==='month')start.setDate(1)
  else start.setDate(end.getDate()-days+1)
  const ymd=(value:Date)=>`${value.getFullYear()}-${String(value.getMonth()+1).padStart(2,'0')}-${String(value.getDate()).padStart(2,'0')}`
  return {dateFrom:ymd(start),dateTo:ymd(end)}
}

export default function PayrollBillingReportContent({initialData,initialDateFrom,initialDateTo,loadError}:Props) {
  const [query,setQuery]=useState<PayrollReportQuery>({dateFrom:initialDateFrom,dateTo:initialDateTo,view:'detail',page:0,search:'',sort:'date',direction:'asc'})
  const [draft,setDraft]=useState({dateFrom:initialDateFrom,dateTo:initialDateTo,search:''})
  const [data,setData]=useState(initialData)
  const [error,setError]=useState<string|null>(loadError??null)
  const [loading,setLoading]=useState(false)
  const [historyOpen,setHistoryOpen]=useState(false)
  const [selected,setSelected]=useState<PayrollBillingDetailRow|null>(null)
  const [subjectName,setSubjectName]=useState<string|null>(null)
  const [exportKind,setExportKind]=useState<ExportKind|null>(null)
  const [downloading,setDownloading]=useState(false)
  const requestSequence=useRef(0)
  const lastRequested=useRef(query)
  const sortReset=useRef(false)
  const load=useCallback(async (next:PayrollReportQuery)=>{
    lastRequested.current=next
    const sequence=++requestSequence.current
    setLoading(true);setError(null)
    try {
      const result=await getPayrollBillingReportRowsAction(next)
      if(sequence!==requestSequence.current)return
      if(!result.data){setError(result.error??'Unable to load the report.');return}
      setData(result.data);setQuery({...next,page:result.data.page})
    }catch{if(sequence===requestSequence.current)setError('Unable to load the report.')}
    finally{if(sequence===requestSequence.current)setLoading(false)}
  },[])
  const unapplied=draft.dateFrom!==query.dateFrom||draft.dateTo!==query.dateTo||draft.search!==query.search
  const apply=()=>{setSubjectName(null);void load({...query,...draft,subjectId:undefined,subjectType:undefined,page:0})}
  const changeTab=(key:string)=>{
    if(key==='history'){setHistoryOpen(true);return}
    setHistoryOpen(false);setSubjectName(null)
    void load({...query,view:key as ReportView,page:0,sort:key==='detail'?'date':'name',direction:'asc',subjectId:undefined,subjectType:undefined})
  }
  const openRow=(row:ReportRow)=>{
    if(isDetail(row)){setSelected(row);return}
    setSubjectName(row.name)
    void load({...query,view:'detail',subjectId:row.id,subjectType:query.view==='billing'?'client':'caregiver',sort:'date',page:0})
  }
  const columns=useMemo<DataTableColumn<ReportRow>[]>(()=>{
    const amountColumn=(key:'pay'|'bill',label:string,field:'payAmount'|'billAmount'):DataTableColumn<ReportRow>=>({key,label,sortable:true,className:'text-right whitespace-nowrap',render:r=>money(r[field])})
    const hoursColumn=(label:string,field:'actualHours'|'billableHours'):DataTableColumn<ReportRow>=>({key:field==='actualHours'?'hours':'billable',label,sortable:true,className:'text-right whitespace-nowrap',render:r=>hours(r[field])})
    const primary:DataTableColumn<ReportRow>={key:'name',label:query.view==='billing'?'Client':'Caregiver',sortable:true,render:r=>isDetail(r)?r.caregiverName:r.name}
    if(query.view==='detail')return [
      {key:'date',label:'Visit date',sortable:true,className:'whitespace-nowrap',render:r=>isDetail(r)?r.visitDate:''},
      {key:'client',label:'Client',render:r=>isDetail(r)?r.clientName:''},primary,
      {key:'service',label:'Service',render:r=>isDetail(r)?r.serviceTypeLabel:''},
      hoursColumn('Actual hrs','actualHours'),hoursColumn('Billable hrs','billableHours'),
      amountColumn('pay','Payroll','payAmount'),amountColumn('bill','Client bill','billAmount'),
      {key:'review',label:'Review',render:r=>isDetail(r)&&(r.legacyMileage||r.estimatedTiming)?<span className="text-amber-700 text-xs">Estimate</span>:<span className="text-emerald-700 text-xs">Approved</span>},
    ]
    if(query.view==='payroll')return [primary,hoursColumn('Total hrs','actualHours'),
      ...(['regHours','otHours','holidayHours','weekendHours'] as const).map((field,index)=>({key:field,label:['Regular hrs','OT hrs','Holiday hrs','Weekend hrs'][index],className:'text-right',render:(r:ReportRow)=>hours(r[field])})),
      ...(['regPay','otPay','holidayPay','weekendPay'] as const).map((field,index)=>({key:field,label:['Regular pay','OT pay','Holiday pay','Weekend pay'][index],className:'text-right whitespace-nowrap',render:(r:ReportRow)=>money(r[field])})),
      {key:'mileagePay',label:'Mileage pay',className:'text-right',render:r=>money(r.mileagePayAmount)},amountColumn('pay','Total pay','payAmount')]
    return [primary,hoursColumn('Billable hrs','billableHours'),{key:'serviceCharges',label:'Service charges',className:'text-right',render:r=>money(r.billAmount-r.mileageBillAmount)},
      {key:'miles',label:'Miles',className:'text-right',render:r=>hours(r.mileageMiles)},
      {key:'mileageBill',label:'Mileage bill',className:'text-right',render:r=>money(r.mileageBillAmount)},amountColumn('bill','Total bill','billAmount')]
  },[query.view])
  const totals=data?.totals
  const downloadDetail=async()=>{
    setDownloading(true)
    try{await downloadFile(`/api/financial-exports?${new URLSearchParams({from:query.dateFrom,to:query.dateTo})}`)}
    catch{toast.error('Unable to download the detail report. Try a shorter period.')}
    finally{setDownloading(false)}
  }
  return <div className="space-y-5">
    <Link href="/pages/agency/reports" className="inline-flex items-center gap-2 text-sm text-gray-600 hover:text-gray-900"><ArrowLeft className="h-4 w-4"/>Back to Reports</Link>
    <div><h1 className="text-3xl font-semibold text-gray-900">Payroll &amp; Billing Report</h1><p className="mt-1 text-gray-600">Review approved visits, prepare payroll and client billing, and download financial exports.</p></div>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div className="rounded-xl border bg-white p-4"><div className="text-2xl font-bold">{totals?hours(totals.actualHours):'—'}</div><div className="text-sm text-gray-600">Actual hours · {countLabel(totals?.visitCount??0,'approved visit')}</div></div>
      <div className="rounded-xl border bg-white p-4"><div className="text-2xl font-bold">{totals?money(totals.payAmount):'—'}</div><div className="text-sm text-gray-600">Payroll · {countLabel(totals?.caregiverCount??0,'caregiver')}</div></div>
      <div className="rounded-xl border bg-white p-4"><div className="text-2xl font-bold">{totals?money(totals.billAmount):'—'}</div><div className="text-sm text-gray-600">Billing · {countLabel(totals?.clientCount??0,'client')}</div></div>
    </div>
    <form noValidate onSubmit={event=>{event.preventDefault();apply()}} className="flex flex-wrap gap-3 items-end rounded-xl border bg-white p-4">
      <label className="text-sm font-medium">Period<select className="block rounded-lg border px-3 py-2 mt-1" defaultValue="" onChange={event=>{if(event.target.value)setDraft(previous=>({...previous,...periodPreset(event.target.value==='month'?'month':Number(event.target.value))}))}}><option value="">Custom</option><option value="7">Last 7 days</option><option value="14">Last 14 days</option><option value="month">This month</option><option value="30">Last 30 days</option></select></label>
      <label className="text-sm font-medium">From<input type="date" value={draft.dateFrom} onChange={event=>setDraft(previous=>({...previous,dateFrom:event.target.value}))} className="block rounded-lg border px-3 py-2 mt-1"/></label>
      <label className="text-sm font-medium">To<input type="date" value={draft.dateTo} onChange={event=>setDraft(previous=>({...previous,dateTo:event.target.value}))} className="block rounded-lg border px-3 py-2 mt-1"/></label>
      <label className="flex-1 min-w-48"><span className="text-sm font-medium">Search report</span><SearchInput value={draft.search} onChange={value=>setDraft(previous=>({...previous,search:value}))} placeholder="Client, caregiver or service"/></label>
      <Button type="submit" loading={loading} disabled={historyOpen}>Apply</Button>
    </form>
    <Tabs variant="pill" className="flex-wrap" active={historyOpen?'history':query.view} onChange={changeTab} items={[{key:'detail',label:'Visit Detail'},{key:'payroll',label:'Payroll Summary'},{key:'billing',label:'Client Billing'},{key:'history',label:'Export History'}]}/>
    {historyOpen?<ExportHistory/>:<>
      <div><h2 className="text-lg font-semibold">{query.view==='detail'?'Approved visits':query.view==='payroll'?'Payroll by caregiver':'Billing by client'}</h2><p className="text-sm text-gray-600">{rangeLabel(query.dateFrom,query.dateTo)}{query.search?` · Search: ${query.search}`:''}</p></div>
      {unapplied&&<p role="status" className="text-sm text-amber-800">Apply the changed filters before downloading or exporting.</p>}
      {subjectName&&query.subjectId&&<div className="flex items-center gap-2"><span className="text-sm">Visits for {subjectName}</span><Button variant="secondary" size="sm" onClick={()=>{setSubjectName(null);void load({...query,subjectId:undefined,subjectType:undefined,page:0})}}>Clear</Button></div>}
      {!!(totals?.pendingWeekCount||totals?.incompleteWeekCount||totals?.legacyMileageCount||totals?.estimatedTimingCount)&&<div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 space-y-1">
        {!!totals?.pendingWeekCount&&<p>{totals.pendingWeekCount} completed visits still need approval in the affected work weeks. <Link className="underline" href="/pages/agency/time-billing">Review hours</Link>.</p>}
        {!!totals?.incompleteWeekCount&&<p>{totals.incompleteWeekCount} approved visits in the affected work weeks have incomplete financial records. Review them before exporting payroll.</p>}
        {!!totals?.legacyMileageCount&&<p>{totals.legacyMileageCount} older visits use estimated mileage amounts. Verify them before exporting.</p>}
        {!!totals?.estimatedTimingCount&&<p>{totals.estimatedTimingCount} visits use scheduled timing to allocate approved hours.</p>}
      </div>}
      <DataTable label="Payroll and billing results" entityLabel={query.view==='detail'?'visits':query.view==='payroll'?'caregivers':'clients'} rows={data?.rows??[]} columns={columns} getRowKey={r=>r.id} getRowLabel={r=>isDetail(r)?`${r.clientName} ${r.visitDate}`:r.name}
        toolbarActions={<div className="ml-auto">{query.view==='detail'?<Button type="button" variant="secondary" icon={Download} loading={downloading} disabled={loading||unapplied||!!error||!totals?.visitCount} onClick={()=>void downloadDetail()}>Download detail CSV</Button>:<Button type="button" icon={Download} disabled={loading||unapplied||!!error||!totals} onClick={()=>setExportKind(query.view as ExportKind)}>Prepare {query.view==='payroll'?'payroll':'billing'} export</Button>}</div>}
        rowNavigation={{columnKey:query.view==='detail'?'date':'name',onOpen:openRow}}
        pagination={{page:data?.page??0,pageSize:PAYROLL_REPORT_PAGE_SIZE,totalCount:data?.totalCount??0,onPageChange:page=>{if(sortReset.current){sortReset.current=false;return}void load({...query,page})}}}
        sort={{value:{key:query.sort,dir:query.direction},onChange:key=>{sortReset.current=true;void load({...query,sort:key as PayrollReportQuery['sort'],direction:query.sort===key&&query.direction==='asc'?'desc':'asc',page:0})}}}
        onRefresh={()=>void load(query)} onRetry={()=>void load(lastRequested.current)} loading={loading} error={error} emptyMessage="No approved visits match this period and filters."/>
      <p className="text-xs text-gray-500">Totals cover the applied filters. Downloads and financial exports cover the entire applied date period. Payroll premiums are calculated from approved hours across full work weeks, using the configured daily and weekly thresholds and the higher applicable premium. Export History retains the amounts prepared for transfer.</p>
    </>}
    {selected&&<VisitFinancialDetails row={selected} onClose={()=>setSelected(null)}/>}
    {exportKind&&<ExportDialog kind={exportKind} dateFrom={query.dateFrom} dateTo={query.dateTo} onClose={()=>setExportKind(null)} onCreated={()=>{setExportKind(null);setHistoryOpen(true)}}/>}
  </div>
}

function VisitFinancialDetails({row,onClose}:{row:PayrollBillingDetailRow;onClose:()=>void}){
  const fields:[string,string][]=[['Client',row.clientName],['Caregiver',row.caregiverName],['Scheduled time',formatVisitTimeRange(row.startTime,row.endTime)],['Actual hours',hours(row.actualHours)],['Billable hours',hours(row.billableHours)],['Pay rate',`${money(row.payRate)}/${unit(row.payUnit)}`],['Regular pay',`${hours(row.regHours)} hrs · ${money(row.regPay)}`],['Overtime pay',`${hours(row.otHours)} hrs · ${money(row.otPay)}`],['Holiday pay',`${hours(row.holidayHours)} hrs · ${money(row.holidayPay)}`],['Weekend pay',`${hours(row.weekendHours)} hrs · ${money(row.weekendPay)}`],['Mileage pay',money(row.mileagePayAmount)],['Total payroll',money(row.payAmount)],['Billing rate',`${money(row.billRate)}/${unit(row.billUnit)}`],['Service charges',money(row.billAmount-row.mileageBillAmount)],['Mileage bill',money(row.mileageBillAmount)],['Total billing',money(row.billAmount)]]
  return <Modal isOpen onClose={onClose} title="Visit financial details" subtitle={`${row.visitDate} · ${row.serviceTypeLabel}`} size="lg"><dl className="grid gap-3 sm:grid-cols-2">{fields.map(([label,value])=><div key={label}><dt className="text-gray-500 text-sm">{label}</dt><dd className="font-medium">{value}</dd></div>)}</dl>{(row.legacyMileage||row.estimatedTiming)&&<p className="mt-4 text-sm text-amber-700">This record contains estimated values. Review before exporting.</p>}<div className="mt-5 border-t pt-4 flex justify-end"><Button variant="secondary" onClick={onClose}>Close</Button></div></Modal>
}

function ExportDialog({kind,dateFrom,dateTo,onClose,onCreated}:{kind:ExportKind;dateFrom:string;dateTo:string;onClose:()=>void;onCreated:()=>void}) {
  const [requestId]=useState(()=>crypto.randomUUID())
  const [ack,setAck]=useState({acknowledgeLegacy:false,acknowledgePending:false,acknowledgeAdjustments:false})
  const [confirmation,setConfirmation]=useState<{kind:'legacy'|'pending'|'adjustments';count:number}|null>(null)
  const [error,setError]=useState<string|null>(null),[busy,setBusy]=useState(false)
  const [batch,setBatch]=useState<FinancialExportBatch|null>(null)
  const [preview,setPreview]=useState<{token:string;itemCount:number;adjustmentCount:number;amount:number;outsidePeriodCount?:number}|null>(null)
  const prepare=async()=>{
    setBusy(true);setError(null)
    try{
      const flags={...ack,...(confirmation?{[confirmation.kind==='legacy'?'acknowledgeLegacy':confirmation.kind==='pending'?'acknowledgePending':'acknowledgeAdjustments']:true}:{})}
      setAck(flags)
      const result=await createFinancialExportAction({kind,dateFrom,dateTo,requestId,...flags,previewToken:preview?.token})
      if(result.confirmation){setPreview(null);setConfirmation({kind:result.confirmation,count:result.count??0});return}
      setConfirmation(null)
      if(result.preview){setPreview(result.preview);return}
      if(!result.batch){setError(result.error??'Unable to prepare the export.');return}
      setBatch(result.batch)
    }catch{setError('Unable to confirm the export. Retry using this dialog.')}
    finally{setBusy(false)}
  }
  const download=async()=>{
    if(!batch)return
    setBusy(true)
    try{await downloadFile(`/api/financial-exports?batch=${batch.id}`);onCreated()}
    catch{setError('The export was recorded, but download failed. Retry here or from Export History.')}
    finally{setBusy(false)}
  }
  return <Modal isOpen onClose={()=>{if(!busy)onClose()}} title={`Prepare ${kind} export`} size="md">
    <div className="space-y-4"><p className="font-medium">{rangeLabel(dateFrom,dateTo)}</p>
      {batch?<><p>Export prepared for {batch.itemCount} visit changes, net total {money(batch.amount)}.</p><p className="text-sm text-gray-600">This file is recorded in Export History and can be downloaded again.</p></>:<><p>Prepare all eligible new visits and financial adjustments in this date period. The file is saved to Export History and can be sent to your payroll provider or accountant.</p>{kind==='payroll'&&<p className="text-sm text-gray-600">Payroll also reconciles previously exported visits in the affected work weeks when their earnings changed.</p>}<p className="text-sm text-gray-600">Previously exported unchanged visits are skipped. Search and page filters apply to the report view only.</p></>}
      {confirmation&&<div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{confirmation.kind==='pending'?`${confirmation.count} visits still need approval. Continuing exports approved visits only; late approvals can change payroll premiums.`:confirmation.kind==='legacy'?`${confirmation.count} mileage or timing estimates need review. Confirm that you have reviewed the amounts before continuing.`:`${confirmation.count} previously exported visits have changed. This export contains reversal and replacement lines. Confirm your provider can apply these adjustments.`}</div>}
      {preview&&!batch&&<div role="status" className="rounded-lg border p-3 space-y-1"><p className="font-medium">Review export totals</p><p>{countLabel(preview.itemCount,'visit change')} · {countLabel(preview.adjustmentCount,'adjustment')}</p>{!!preview.outsidePeriodCount&&<p className="text-sm text-amber-800">{countLabel(preview.outsidePeriodCount,'adjustment')} affects dates outside this period.</p>}<p className="text-lg font-semibold">Net {money(preview.amount)}</p></div>}
      {error&&<p role="alert" className="text-danger text-sm">{error}</p>}
      <div className="flex justify-end gap-2 border-t pt-4"><Button variant="secondary" disabled={busy} onClick={onClose}>{batch?'Close':'Cancel'}</Button><Button type="button" loading={busy} icon={batch?Download:undefined} onClick={()=>void(batch?download():prepare())}>{batch?'Download CSV':confirmation?'Confirm and continue':preview?'Create export':'Review export'}</Button></div>
    </div>
  </Modal>
}

function ExportHistory(){
  const [page,setPage]=useState(0),[data,setData]=useState<{rows:FinancialExportBatch[];totalCount:number}|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState<string|null>(null),[retry,setRetry]=useState(0)
  useEffect(()=>{let cancelled=false;setLoading(true);setError(null);void readFinancialExportHistoryAction(page).then(result=>{if(cancelled)return;if(result.data)setData(result.data);else setError(result.error??'Unable to load history.');setLoading(false)}).catch(()=>{if(!cancelled){setError('Unable to load history.');setLoading(false)}});return()=>{cancelled=true}},[page,retry])
  const columns:DataTableColumn<FinancialExportBatch>[]=[{key:'kind',label:'Export',render:r=>r.kind==='payroll'?'Payroll':'Client billing'},{key:'period',label:'Period',render:r=>rangeLabel(r.dateFrom,r.dateTo)},{key:'created',label:'Prepared',render:r=>new Date(r.createdAt).toLocaleString()},{key:'visits',label:'Visit changes',render:r=>r.itemCount},{key:'adjustments',label:'Adjustments',render:r=>r.adjustmentCount},{key:'amount',label:'Net amount',render:r=>money(r.amount)},{key:'download',label:'Download',render:r=><Button size="sm" variant="secondary" icon={Download} iconOnly aria-label={`Download ${r.kind} export ${r.dateFrom} to ${r.dateTo}`} onClick={()=>void downloadFile(`/api/financial-exports?batch=${r.id}`).catch(()=>toast.error('Unable to download. Try again.'))}/>}]
  return <div className="space-y-3"><p className="text-sm text-gray-600">Re-download a batch to recover its original file. Confirm receipt with your payroll provider or accountant using the batch identifier before importing the same file again.</p><DataTable label="Export history" entityLabel="exports" rows={data?.rows??[]} columns={columns} getRowKey={row=>row.id} getRowLabel={row=>row.kind} pagination={{page,pageSize:25,totalCount:data?.totalCount??0,onPageChange:setPage}} loading={loading} error={error} onRefresh={()=>setRetry(previous=>previous+1)} emptyMessage="No financial exports have been prepared yet."/></div>
}
export function RateManagerModal({
  isOpen,
  onClose,
  onSaved,
}: {
  isOpen: boolean
  onClose: () => void
  onSaved?: () => void
}) {
  const [subTab, setSubTab] = useState<'pay' | 'bill'>('pay')
  const [search, setSearch] = useState('')
  const [payRows, setPayRows] = useState<RateManagerPayRow[]>([])
  const [billRows, setBillRows] = useState<RateManagerBillRow[]>([])
  const { register: registerPay, handleSubmit: submitPay, reset: resetPay, setError: setPayError,
    watch: watchPay, formState: { errors: payErrors, isSubmitting: paySaving } } =
    useForm<PayRateBatchInput, unknown, PayRateBatch>({
      resolver: zodResolver(payRateBatchSchema), mode: 'onBlur', defaultValues: { rates: [] },
    })
  const payValues = watchPay('rates')
  const payDefaults = useCallback((rows: RateManagerPayRow[]): PayRateBatchInput => ({
    rates: rows.map(row => ({
      caregiverMemberId: row.caregiver_member_id, payRate: row.rate,
      effectiveDate: new Date().toISOString().slice(0,10),
      serviceType: row.service_type as PayRateMutationInput['serviceType'],
      unitType: row.unit_type as PayRateMutationInput['unitType'],
    })),
  }), [])
  const [billDraft, setBillDraft] = useState<Record<string, string>>({})
  const [loadErr, setLoadErr] = useState<string | null>(null)
  const [actionErr, setActionErr] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const load = useCallback((): Promise<void> => {
    setLoadErr(null)
    setActionErr(null)
    return (async () => {
      const res = await getRateManagerDataAction()
      if (res.error) {
        setLoadErr(res.error)
        return
      }
      setPayRows(res.payRows)
      setBillRows(res.billRows)
      resetPay(payDefaults(res.payRows))
      setBillDraft(Object.fromEntries(res.billRows.map((r) => [r.id, String(r.bill_rate ?? '')])))
    })()
  }, [resetPay, payDefaults])

  useEffect(() => {
    if (isOpen) void load()
  }, [isOpen, load])

  const payFiltered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return payRows
    return payRows.filter((r) => r.caregiverName.toLowerCase().includes(q))
  }, [payRows, search])

  const billFiltered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return billRows
    return billRows.filter(
      (r) =>
        r.clientName.toLowerCase().includes(q) ||
        (r.contract_name ?? '').toLowerCase().includes(q)
    )
  }, [billRows, search])

  const payDirty = payRows.some((row, i) => Number(payValues?.[i]?.payRate) !== row.rate)

  const billDirty = useMemo(() => {
    for (const r of billRows) {
      const d = billDraft[r.id]
      if (d === undefined) continue
      const cur = r.bill_rate ?? 0
      if (Number(d) !== cur) return true
    }
    return false
  }, [billRows, billDraft])

  const anyDirty = subTab === 'pay' ? payDirty : billDirty

  const resetDrafts = () => {
    resetPay(payDefaults(payRows))
    setBillDraft(Object.fromEntries(billRows.map((r) => [r.id, String(r.bill_rate ?? '')])))
    setActionErr(null)
  }

  const savePay = async (data: PayRateBatch) => {
    const changed = data.rates.map((rate,index) => ({rate,index}))
      .filter(({rate,index}) => rate.payRate !== payRows[index]?.rate)
    if (!changed.length) return
    try {
      const result = await saveCaregiverPayRatesAction({rates:changed.map(item=>item.rate)})
      if (!result.success) {
        for (const [path,messages] of Object.entries(result.fieldErrors ?? {})) {
          const match = /^rates.(d+).(.+)$/.exec(path)
          const field = match ? 'rates.' + changed[Number(match[1])].index + '.' + match[2] : 'root'
          setPayError(field as FieldPath<PayRateBatchInput>,{message:messages[0]})
        }
        if (!result.fieldErrors) toast.error(result.error ?? 'Unable to save pay rates')
        return
      }
      toast.success('Pay rates saved')
      await load()
      onSaved?.()
      onClose()
    } catch { toast.error('Unable to save pay rates') }
  }

  const save = () => {
    if (subTab === 'pay') {
      void submitPay(savePay)()
      return
    }
    setActionErr(null)
    startTransition(async () => {
      const input = { rates: billRows.flatMap(row => {
        const draft = billDraft[row.id]
        return draft === undefined || Number(draft) === (row.bill_rate ?? 0)
          ? [] : [{ contractId: row.id, billRate: draft.trim() === '' ? Number.NaN : Number(draft) }]
      }) }
      const parsed = billRateBatchSchema.safeParse(input)
      if (!parsed.success) {
        setActionErr(parsed.error.issues[0]?.message ?? 'Check the bill-rate fields.')
        return
      }
      const result = await savePatientServiceContractBillRatesAction(parsed.data)
      if (!result.success) {
        setActionErr(result.error ?? 'Unable to save bill rates')
        return
      }
      toast.success('Bill rates saved')
      await load()
      onSaved?.()
      onClose()
    })
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={
        <span className="inline-flex items-center gap-2">
          <Pencil className="h-5 w-5 text-blue-600" />
          Rate Manager
        </span>
      }
      subtitle="Update caregiver pay by effective date, or update client bill rates on the active contract."
      size="xl"
    >
      <div className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex-1 min-w-0">
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder="Search caregiver or client..."
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={resetDrafts}
              className="inline-flex items-center gap-2 rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              <RotateCcw className="h-4 w-4" />
              Reset
            </button>
            <Button
              variant="primary"
              type="button"
              onClick={save}
              disabled={pending || paySaving || !anyDirty}
              loading={pending || paySaving}
              icon={Save}
            >
              Save Changes
            </Button>
          </div>
        </div>

        <div className="rounded-lg border border-blue-100 bg-blue-50/80 px-4 py-3 text-sm text-blue-900">
          <span className="font-semibold">Rate snapshot rule: </span>
          Caregiver pay uses versioned rates in the database. Saving a new pay amount starts a new effective period and
          ends the previous one on the same calendar date. Pending visits in Time &amp; Billing use the rate effective
          on the visit date.
        </div>

        <div className="flex justify-center">
          <Tabs
            variant="pill"
            active={subTab}
            onChange={(k) => {
              if (anyDirty) {
                toast.error('Save or reset changes before switching tabs')
                return
              }
              setSubTab(k as 'pay' | 'bill')
            }}
            items={[
              { key: 'pay', label: 'Caregiver Pay Rates' },
              { key: 'bill', label: 'Client Bill Rates' },
            ]}
          />
        </div>

        {loadErr ? <p className="text-sm text-red-600">{loadErr}</p> : null}
        {actionErr ? <p className="text-sm text-red-600">{actionErr}</p> : null}

        {subTab === 'pay' && (
          <form noValidate onSubmit={submitPay(savePay)} className="max-h-[360px] overflow-y-auto rounded-lg border border-gray-200">
            {payErrors.root?.message && <p className="p-3 text-sm text-red-600">{payErrors.root.message}</p>}
            {payFiltered.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-16 text-gray-500">
                <Users className="h-10 w-10 text-gray-300" />
                <p className="text-sm">No caregivers match your search.</p>
              </div>
            ) : (
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-gray-50 text-gray-600">
                  <tr>
                    <th className="text-left px-3 py-2">Caregiver</th>
                    <th className="text-left px-3 py-2">Service</th>
                    <th className="text-right px-3 py-2">Rate <span className="text-red-500">*</span></th>
                    <th className="text-left px-3 py-2">Unit</th>
                    <th className="text-left px-3 py-2">Effective</th>
                  </tr>
                </thead>
                <tbody>
                  {payFiltered.map((r) => (
                    <tr key={r.id} className="border-t border-gray-100">
                      <td className="px-3 py-2 font-medium text-gray-900">{r.caregiverName}</td>
                      <td className="px-3 py-2 text-gray-600">{r.service_type == null ? 'All types' : r.service_type}</td>
                      <td className="px-3 py-2 text-right">
                        <input
                          type="number"
                          min={0}
                          step={0.01}
                          {...registerPay(`rates.${payRows.findIndex(row => row.id === r.id)}.payRate`)}
                          aria-label={`Pay rate for ${r.caregiverName}`}
                          disabled={paySaving}
                          className="w-24 rounded border border-gray-300 px-2 py-1 text-right text-gray-900"
                        />
                        {payErrors.rates?.[payRows.findIndex(row => row.id === r.id)]?.payRate?.message && (
                          <p className="mt-1 text-xs text-red-600">
                            {payErrors.rates[payRows.findIndex(row => row.id === r.id)]?.payRate?.message}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2 text-gray-600">{r.unit_type}</td>
                      <td className="px-3 py-2 text-gray-600 text-xs">{r.effective_start}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </form>
        )}

        {subTab === 'bill' && (
          <div className="max-h-[360px] overflow-y-auto rounded-lg border border-gray-200">
            {billFiltered.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-16 text-gray-500">
                <Building2 className="h-10 w-10 text-gray-300" />
                <p className="text-sm">No clients match your search.</p>
              </div>
            ) : (
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-gray-50 text-gray-600">
                  <tr>
                    <th className="text-left px-3 py-2">Client</th>
                    <th className="text-left px-3 py-2">Contract</th>
                    <th className="text-left px-3 py-2">Service</th>
                    <th className="text-right px-3 py-2">Bill rate <span className="text-red-500">*</span></th>
                    <th className="text-left px-3 py-2">Unit</th>
                  </tr>
                </thead>
                <tbody>
                  {billFiltered.map((r) => (
                    <tr key={r.id} className="border-t border-gray-100">
                      <td className="px-3 py-2 font-medium text-gray-900">{r.clientName}</td>
                      <td className="px-3 py-2 text-gray-600">{r.contract_name ?? r.contract_type}</td>
                      <td className="px-3 py-2 text-gray-600">{r.service_type}</td>
                      <td className="px-3 py-2 text-right">
                        <input
                          type="number"
                          min={0}
                          step={0.01}
                          value={billDraft[r.id] ?? ''}
                          onChange={(e) => setBillDraft((p) => ({ ...p, [r.id]: e.target.value }))}
                          aria-label={`Bill rate for ${r.clientName}`}
                          className="w-24 rounded border border-gray-300 px-2 py-1 text-right text-gray-900"
                        />
                      </td>
                      <td className="px-3 py-2 text-gray-600">{r.bill_unit_type}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        <div className="flex flex-col gap-3 border-t border-gray-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-gray-500">{anyDirty ? 'You have unsaved changes.' : 'No pending changes.'}</p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
            >
              Close
            </button>
            <Button
              variant="primary"
              type="button"
              onClick={save}
              disabled={pending || paySaving || !anyDirty}
              loading={pending || paySaving}
              icon={Save}
            >
              Save Changes
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  )
}
