import {contractWeeklyUsage,contractsWithWeeklyCaps,defaultVisitContractId} from '@/lib/contract-weekly-usage'
import type {PatientServiceContractRow} from '@/lib/repositories/patient-service-contracts'

const row=(id:string,limit:number):PatientServiceContractRow=>({id,patient_id:'synthetic',contract_name:id,contract_type:'Private Pay',service_type:'skilled',billing_code_id:null,bill_rate:40,bill_unit_type:'hour',weekly_hours_limit:limit,effective_date:'2026-01-01',end_date:null,status:'active',note:null,created_at:'2026-01-01T00:00:00Z'})
test('usage stays with each selected contract, while the overall cap includes unlinked visits',()=>{
  const visit={date:'2026-12-01',start_time:'09:00',end_time:'11:00',status:'scheduled',contract_id:'a'}
  expect(contractWeeklyUsage([visit,{...visit,contract_id:'b',end_time:'12:00'},{...visit,contract_id:null},
    {...visit,status:'cancelled'},{...visit,status:'missed'},{...visit,status:'voided'}])).toEqual({byContract:{a:2,b:3},total:7,unassigned:2})
})
test('overnight and explicit next-day schedules produce positive hours and invalid times do not inflate limits',()=>{
  const visit={date:'2026-12-01',start_time:'22:00',end_time:'02:00',status:'scheduled',contract_id:'a'}
  expect(contractWeeklyUsage([visit,{...visit,end_date:'2026-12-02'}, {...visit,start_time:null}])).toEqual({byContract:{a:8},total:8,unassigned:0})
})
test('every enabled cap overlapping the week remains separate, without adding caps into a new client limit',()=>{
  const a=row('a',20),b=row('b',30)
  expect(contractsWithWeeklyCaps([a,b,{...a,id:'inactive',status:'inactive'},{...a,id:'old',end_date:'2026-11-01'},
    {...a,id:'overall',contract_type:'weekly_hours'},{...a,id:'future',effective_date:'2027-01-01'}],'2026-11-29','2026-12-05')).toEqual([a,b])
})
test('multiple eligible contracts require deliberate selection; refresh retains a valid selected ID',()=>{
  const a=row('a',20),b=row('b',30)
  expect(defaultVisitContractId([a,b])).toBe('')
  expect(defaultVisitContractId([a,b],'a')).toBe('a')
  expect(defaultVisitContractId([a,b],'old')).toBe('')
  expect(defaultVisitContractId([a])).toBe('a')
  expect(defaultVisitContractId([],'a')).toBe('')
})
