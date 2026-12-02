import type { PatientServiceContractRow } from '@/lib/repositories/patient-service-contracts'

type Visit = { contract_id: string|null; date: string; end_date?: string|null; start_time: string|null; end_time: string|null; status: string|null }
const minutes = (time:string|null) => {
  if(!time||!/^\d{2}:\d{2}/.test(time))return null
  const [hour,minute]=time.split(':').map(Number)
  return hour*60+minute
}

/** Calendar display hours, attributed to the visit's explicit contract, never to its service type. */
export function contractWeeklyUsage(visits:Visit[]){
  const byContract:Record<string,number>={}
  let total=0,unassigned=0
  for(const visit of visits){
    if(['cancelled','missed','voided'].includes(visit.status??''))continue
    const start=minutes(visit.start_time),end=minutes(visit.end_time)
    if(start===null||end===null)continue
    const days=visit.end_date?Math.max(0,(Date.parse(visit.end_date+'T00:00:00Z')-Date.parse(visit.date+'T00:00:00Z'))/86400000):0
    const duration=(end-start+days*1440+(days===0&&end<start?1440:0))/60
    if(!Number.isFinite(duration)||duration<=0)continue
    total+=duration
    if(visit.contract_id)byContract[visit.contract_id]=(byContract[visit.contract_id]??0)+duration
    else unassigned+=duration
  }
  return {byContract,total,unassigned}
}

/** Include each enabled contract intersecting the selected calendar week, without ranking peers. */
export function contractsWithWeeklyCaps(rows:PatientServiceContractRow[],start:string,end:string){
  return rows.filter(row=>row.contract_type!=='weekly_hours'&&row.status!=='inactive'
    &&row.weekly_hours_limit!=null&&Number.isFinite(Number(row.weekly_hours_limit))&&Number(row.weekly_hours_limit)>=0
    &&row.effective_date<=end&&(row.end_date==null||row.end_date>=start))
}

/** A sole option may default; multiple valid options always require a deliberate selection. */
export function defaultVisitContractId(rows:PatientServiceContractRow[],selected=''){
  if(rows.some(row=>row.id===selected))return selected
  return rows.length===1?rows[0].id:''
}
