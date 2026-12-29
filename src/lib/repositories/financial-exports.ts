import 'server-only'

import sql from '@/db'
import { createHash } from 'node:crypto'
import { assertAgencyCapability } from '@/lib/feature-access'
import { withCareOperationsManager, type FinancialReadActor } from '@/lib/repositories/visit-financial-reads'
import { fetchFinancialExportData } from '@/lib/payroll-billing-report'
import { financialExportSchema, financialReportRangeSchema } from '@/lib/schemas/financial-maintenance'
import { FINANCIAL_EXPORT_MAX_VISITS, type ExportKind, type FinancialExportBatch, type PayrollBillingDetailRow } from '@/lib/payroll-report-types'
import { round2 } from '@/lib/payroll-calculations'
import { z } from 'zod'

export async function withPayrollReportManager<T>(run: (actor: FinancialReadActor) => Promise<T>) {
  return withCareOperationsManager(async actor => {
    await assertAgencyCapability(actor.agencyId, 'analytics_reporting')
    return run(actor)
  })
}

// Persist only recipient-specific fields. Each revision is retained once, and
// adjustments reverse the previous export before supplying the replacement.
type ExportPayload = { visitId:string; serviceDate:string; subjectId:string; name:string; externalId:string|null;
  service:string; contractId?:string|null; billingCodeId?:string|null; unit:string; rate:number; hours:number;
  regularHours?:number; overtimeHours?:number; holidayHours?:number; weekendHours?:number;
  regularPay?:number; overtimePay?:number; holidayPay?:number; weekendPay?:number;
  miles:number; mileageAmount:number; baseBill?:number; total:number }

export function exportPayload(kind: ExportKind, row: PayrollBillingDetailRow): ExportPayload {
  const common = { visitId:row.id, serviceDate:row.visitDate, service:row.serviceType, miles:row.mileageMiles }
  if (kind==='payroll') return {...common, subjectId:row.caregiverId,name:row.caregiverName,externalId:row.employeeId,
    unit:row.payUnit,rate:row.payRate,hours:row.actualHours,regularHours:row.regHours,overtimeHours:row.otHours,
    holidayHours:row.holidayHours,weekendHours:row.weekendHours,regularPay:row.regPay,overtimePay:row.otPay,
    holidayPay:row.holidayPay,weekendPay:row.weekendPay,mileageAmount:row.mileagePayAmount,total:row.payAmount}
  return {...common,subjectId:row.clientId,name:row.clientName,externalId:null,contractId:row.contractId,billingCodeId:row.billingCodeId,
    unit:row.billUnit,rate:row.billRate,hours:row.billableHours,baseBill:round2(row.billAmount-row.mileageBillAmount),
    mileageAmount:row.mileageBillAmount,total:row.billAmount}
}

function samePayload(before: ExportPayload, after: ExportPayload) {
  // A spelling correction alone must never cause a financial resend.
  return Object.keys(after).every(key => key==='name' || before[key as keyof ExportPayload]===after[key as keyof ExportPayload])
}

type PriorItem = { visit_id:string; revision:number; service_date:string; payload:ExportPayload|null; status:string|null }
type ExportChange = { visit_id:string; revision:number; service_date:string; payload:ExportPayload|null; previous:ExportPayload|null }

export function planExportChanges(kind: ExportKind, rows: PayrollBillingDetailRow[], previous: PriorItem[]) {
  const byVisit = new Map(previous.map(row=>[row.visit_id,row]))
  const changes: ExportChange[] = []
  for(const row of rows) {
    const payload=exportPayload(kind,row), prior=byVisit.get(row.id)
    byVisit.delete(row.id)
    if(prior?.payload && samePayload(prior.payload,payload))continue
    changes.push({visit_id:row.id,revision:(prior?.revision??0)+1,service_date:row.visitDate,payload,previous:prior?.payload??null})
  }
  let unresolved=0
  for(const prior of byVisit.values()) {
    if(!prior.payload)continue
    if(prior.status!=='voided'){unresolved++;continue}
    changes.push({visit_id:prior.visit_id,revision:prior.revision+1,service_date:prior.service_date,payload:null,previous:prior.payload})
  }
  return {changes,unresolved}
}

const batchColumns=sql`id::text,kind,date_from::text AS "dateFrom",date_to::text AS "dateTo",created_at::text AS "createdAt",item_count AS "itemCount",adjustment_count AS "adjustmentCount",amount::float8 AS amount`

export type FinancialExportPreview={token:string;itemCount:number;adjustmentCount:number;amount:number;outsidePeriodCount?:number}

export async function createFinancialExport(input:unknown):Promise<{batch?:FinancialExportBatch;error?:string;confirmation?:'legacy'|'pending'|'adjustments';count?:number;preview?:FinancialExportPreview}> {
  const parsed=financialExportSchema.safeParse(input)
  if(!parsed.success)return {error:'Check the export period and try again.'}
  const data=parsed.data
  try {
    return await withPayrollReportManager(async actor=>{
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`financial-export/${actor.agencyId}/${data.kind}`},0))`
      const [existing]=await sql<FinancialExportBatch[]>`SELECT ${batchColumns} FROM public.financial_export_batches WHERE agency_id=${actor.agencyId}::uuid AND kind=${data.kind} AND request_id=${data.requestId}::uuid`
      if(existing)return existing.dateFrom===data.dateFrom&&existing.dateTo===data.dateTo?{batch:existing}:{error:'This export request belongs to a different period.'}
      const {rows,totals,voidedVisitIds}=await fetchFinancialExportData({agencyId:actor.agencyId,dateFrom:data.dateFrom,dateTo:data.dateTo},data.kind==='payroll')
      if(totals.visitCount>FINANCIAL_EXPORT_MAX_VISITS)return {error:'This export exceeds 20,000 visits. Select a shorter period.'}
      if(voidedVisitIds.length>FINANCIAL_EXPORT_MAX_VISITS)return {error:'This period contains too many voided export revisions. Select a shorter period.'}
      const incomplete=data.kind==='payroll'?totals.incompleteWeekCount:totals.incompleteCount
      if(incomplete)return {error:'Some approved visits lack reliable financial snapshots. Review those visits in Hours Approval before exporting.',count:incomplete}
      const pending=data.kind==='payroll'?totals.pendingWeekCount:totals.pendingCount
      if(pending&&!data.acknowledgePending)return {confirmation:'pending',count:pending}
      const legacy=totals.legacyMileageCount+(data.kind==='payroll'?totals.estimatedTimingCount:0)
      if(legacy&&!data.acknowledgeLegacy)return {confirmation:'legacy',count:legacy}
      const reconcileIds=[...rows.map(row=>row.id),...voidedVisitIds]
      const prior=await sql<PriorItem[]>`WITH candidates AS (
        SELECT visit_id FROM public.financial_export_items WHERE agency_id=${actor.agencyId}::uuid AND kind=${data.kind} AND service_date BETWEEN ${data.dateFrom}::date AND ${data.dateTo}::date
        UNION SELECT unnest(${reconcileIds}::uuid[])
      ), latest AS (
        SELECT DISTINCT ON (i.visit_id) i.visit_id,i.revision,i.service_date,i.payload
        FROM candidates c JOIN public.financial_export_items i ON i.visit_id=c.visit_id AND i.agency_id=${actor.agencyId}::uuid AND i.kind=${data.kind}
        ORDER BY i.visit_id,i.revision DESC
      ) SELECT latest.visit_id::text,latest.revision,latest.service_date::text,latest.payload,f.status
        FROM latest LEFT JOIN public.visit_financials f ON f.scheduled_visit_id=latest.visit_id AND f.agency_id=${actor.agencyId}::uuid
        WHERE latest.visit_id=ANY(${reconcileIds}::uuid[]) OR latest.service_date BETWEEN ${data.dateFrom}::date AND ${data.dateTo}::date
        LIMIT ${FINANCIAL_EXPORT_MAX_VISITS+1}`
      if(prior.length>FINANCIAL_EXPORT_MAX_VISITS)return {error:'This period contains too much export history. Select a shorter period.'}
      const {changes,unresolved}=planExportChanges(data.kind,rows,prior)
      if(unresolved)return {error:'Previously exported visits in this period are awaiting review or have moved to another date. Review their current status and choose a period covering the corrected visits.',count:unresolved}
      if(!changes.length)return {error:'There are no new or changed visits to export for this period. Re-download previous batches from Export History.'}
      if(changes.length>FINANCIAL_EXPORT_MAX_VISITS)return {error:'This export exceeds 20,000 visit changes. Select a shorter period.'}
      const adjustmentCount=changes.filter(change=>change.revision>1).length
      if(adjustmentCount&&!data.acknowledgeAdjustments)return {confirmation:'adjustments',count:adjustmentCount}
      const netCents=changes.reduce((cents,change)=>cents+Math.round((change.payload?.total??0)*100)-Math.round((change.previous?.total??0)*100),0)
      if(!Number.isSafeInteger(netCents)) return {error:'The export amount exceeds safe monetary precision. Select a shorter period.'}
      const amount=netCents/100
      const outsidePeriodCount=changes.filter(change=>[change.payload?.serviceDate,change.previous?.serviceDate].some(date=>date&&(date<data.dateFrom||date>data.dateTo))).length
      const token=createHash('sha256').update(JSON.stringify({agency:actor.agencyId,kind:data.kind,from:data.dateFrom,to:data.dateTo,pending,legacy,
        changes:[...changes].sort((a,b)=>a.visit_id.localeCompare(b.visit_id))})).digest('hex')
      if(data.previewToken!==token)return {preview:{token,itemCount:changes.length,adjustmentCount,amount,outsidePeriodCount}}
      const [batch]=await sql<FinancialExportBatch[]>`INSERT INTO public.financial_export_batches(agency_id,kind,request_id,date_from,date_to,item_count,adjustment_count,amount)
        VALUES(${actor.agencyId}::uuid,${data.kind},${data.requestId}::uuid,${data.dateFrom}::date,${data.dateTo}::date,${changes.length},${adjustmentCount},${amount}) RETURNING ${batchColumns}`
      await sql`INSERT INTO public.financial_export_items(agency_id,kind,batch_id,visit_id,revision,service_date,payload)
        SELECT ${actor.agencyId}::uuid,${data.kind},${batch.id}::uuid,row.visit_id,row.revision,row.service_date,row.payload
        FROM jsonb_to_recordset(${JSON.stringify(changes.map(({visit_id,revision,service_date,payload})=>({visit_id,revision,service_date,payload})))}::jsonb)
          AS row(visit_id uuid,revision integer,service_date date,payload jsonb)`
      await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
        VALUES(${actor.agencyId}::uuid,'financial_export_batches',${batch.id}::uuid,'INSERT',${actor.id}::uuid,${JSON.stringify({operation:'create_financial_export',kind:data.kind,item_count:changes.length,adjustment_count:adjustmentCount,legacy_reviewed:data.acknowledgeLegacy,pending_reviewed:data.acknowledgePending})}::jsonb)`
      return {batch}
    })
  }catch{return {error:'Unable to create the export. No changes were saved. Please try again.'}}
}

export async function readFinancialExportHistory(page:unknown):Promise<{data?:{rows:FinancialExportBatch[];totalCount:number};error?:string}> {
  const parsed=z.number().int().min(0).max(100000).safeParse(page)
  if(!parsed.success)return {error:'Invalid history page.'}
  try{return await withPayrollReportManager(async actor=>{
    const [data]=await sql<{rows:FinancialExportBatch[];totalCount:number}[]>`WITH selected AS (SELECT ${batchColumns} FROM public.financial_export_batches
      WHERE agency_id=${actor.agencyId}::uuid ORDER BY created_at DESC,id DESC LIMIT 25 OFFSET ${parsed.data*25})
      SELECT (SELECT count(*)::integer FROM public.financial_export_batches WHERE agency_id=${actor.agencyId}::uuid) AS "totalCount",
        (SELECT coalesce(jsonb_agg(to_jsonb(selected) ORDER BY "createdAt" DESC,id DESC),'[]'::jsonb) FROM selected) AS rows`
    await sql`INSERT INTO public.audit_log(agency_id,table_name,action,performed_by_user_id,details) VALUES(${actor.agencyId}::uuid,'financial_export_batches','READ',${actor.id}::uuid,${JSON.stringify({operation:'read_export_history',count:data.rows.length})}::jsonb)`
    return {data}
  })}catch{return {error:'Unable to load export history.'}}
}

// Excel and similar tools interpret leading formula characters in text cells.
export function csvCell(value: string|number|null|undefined):string {
  let text=String(value??'')
  if(typeof value==='string'&&/^[\s\uFEFF]*[=+\-@\t\r\n]/.test(text))text="'"+text
  return `"${text.replace(/"/g,'""')}"`
}

export function csvDocument(headers:string[],rows:(string|number|null|undefined)[][]) {
  return [headers.map(csvCell).join(','),...rows.map(row=>row.map(csvCell).join(','))].join('\r\n')
}

type StoredItem={revision:number;previous:ExportPayload|null;payload:ExportPayload|null}
export function financialExportCsv(kind:ExportKind,items:StoredItem[]) {
  const headers=kind==='payroll'?['Action','Visit ID','Service Date','Caregiver ID','Employee ID','Caregiver','Service','Pay Unit','Pay Rate','Total Hours','Regular Hours','Overtime Hours','Holiday Hours','Weekend Hours','Regular Pay','Overtime Pay','Holiday Pay','Weekend Pay','Miles','Mileage Pay','Total Pay']:
    ['Action','Visit ID','Service Date','Client ID','Client','Service','Contract ID','Billing Code ID','Bill Unit','Bill Rate','Billable Hours','Service Charges','Miles','Mileage Bill','Total Bill']
  const rows=items.flatMap(item=>{
    const format=(p:ExportPayload,sign:number,action:string): (string|number|null|undefined)[]=>kind==='payroll'?
      [action,p.visitId,p.serviceDate,p.subjectId,p.externalId,p.name,p.service,p.unit,p.rate,sign*p.hours,sign*(p.regularHours??0),sign*(p.overtimeHours??0),sign*(p.holidayHours??0),sign*(p.weekendHours??0),sign*(p.regularPay??0),sign*(p.overtimePay??0),sign*(p.holidayPay??0),sign*(p.weekendPay??0),sign*p.miles,sign*p.mileageAmount,sign*p.total]:
      [action,p.visitId,p.serviceDate,p.subjectId,p.name,p.service,p.contractId,p.billingCodeId,p.unit,p.rate,sign*p.hours,sign*(p.baseBill??0),sign*p.miles,sign*p.mileageAmount,sign*p.total]
    return [...(item.previous?[format(item.previous,-1,'Reversal')]:[]),...(item.payload?[format(item.payload,1,item.revision>1?'Replacement':'New')]:[])]
  })
  return csvDocument(headers,rows)
}

export async function downloadFinancialExport(id:unknown) {
  if(!z.uuid().safeParse(id).success)return null
  return withPayrollReportManager(async actor=>{
    const [batch]=await sql<FinancialExportBatch[]>`SELECT ${batchColumns} FROM public.financial_export_batches WHERE id=${id as string}::uuid AND agency_id=${actor.agencyId}::uuid`
    if(!batch)return null
    const items=await sql<StoredItem[]>`SELECT item.revision,item.payload,previous.payload AS previous FROM public.financial_export_items item
      LEFT JOIN public.financial_export_items previous ON previous.agency_id=item.agency_id AND previous.kind=item.kind AND previous.visit_id=item.visit_id AND previous.revision=item.revision-1
      WHERE item.batch_id=${batch.id}::uuid AND item.agency_id=${actor.agencyId}::uuid ORDER BY item.service_date,item.visit_id`
    if(items.length!==batch.itemCount)throw new Error('Export incomplete')
    await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details) VALUES(${actor.agencyId}::uuid,'financial_export_batches',${batch.id}::uuid,'READ',${actor.id}::uuid,${JSON.stringify({operation:'download_financial_export',kind:batch.kind})}::jsonb)`
    return {filename:`${batch.kind}-${batch.dateFrom}-${batch.dateTo}-${batch.id}.csv`,csv:financialExportCsv(batch.kind,items)}
  })
}

export async function downloadFinancialDetail(input:unknown) {
  const range=financialReportRangeSchema.safeParse(input)
  if(!range.success)return null
  return withPayrollReportManager(async actor=>{
    const {rows,totals}=await fetchFinancialExportData({agencyId:actor.agencyId,...range.data})
    if(totals.visitCount>FINANCIAL_EXPORT_MAX_VISITS)throw new Error('Export exceeds limit')
    await sql`INSERT INTO public.audit_log(agency_id,table_name,action,performed_by_user_id,details) VALUES(${actor.agencyId}::uuid,'visit_financials','READ',${actor.id}::uuid,${JSON.stringify({operation:'download_financial_detail',count:rows.length})}::jsonb)`
    return {filename:`financial-detail-${range.data.dateFrom}-${range.data.dateTo}.csv`,csv:csvDocument(
      ['Visit ID','Service Date','Client ID','Client','Caregiver ID','Caregiver','Service','Actual Hours','Billable Hours','Regular Hours','Overtime Hours','Holiday Hours','Weekend Hours','Pay Unit','Pay Rate','Mileage Pay','Total Pay','Contract ID','Billing Code ID','Bill Unit','Bill Rate','Mileage Bill','Total Bill','Legacy Mileage Estimate','Estimated Timing'],
      rows.map(r=>[r.id,r.visitDate,r.clientId,r.clientName,r.caregiverId,r.caregiverName,r.serviceTypeLabel,r.actualHours,r.billableHours,r.regHours,r.otHours,r.holidayHours,r.weekendHours,r.payUnit,r.payRate,r.mileagePayAmount,r.payAmount,r.contractId,r.billingCodeId,r.billUnit,r.billRate,r.mileageBillAmount,r.billAmount,r.legacyMileage?'Yes':'No',r.estimatedTiming?'Yes':'No']))}
  })
}
