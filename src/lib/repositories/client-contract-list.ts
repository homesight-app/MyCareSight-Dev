import 'server-only'
import sql from '@/db'
import { withClientContractManager } from '@/lib/repositories/client-contract-access'
import { serviceContractListSchema } from '@/lib/schemas/patient-service-contracts'
import { type PatientServiceContractRow } from '@/lib/repositories/patient-service-contracts'

export const CONTRACT_PAGE_SIZE = 25
export type ContractListRow = Omit<PatientServiceContractRow, 'note'> & { phase: 'current' | 'future' | 'ended' }
export type ContractListPage = { rows: ContractListRow[]; totalCount: number; summary: ContractListRow[] }

/** Independently current contracts; search/sort/phase always run before the 25-row page. */
export async function readClientContractPage(input: unknown): Promise<ContractListPage> {
  const p = serviceContractListSchema.parse(input)
  return withClientContractManager(async actor => {
    const [patient] = await sql`SELECT id FROM public.patients WHERE id=${p.patientId}::uuid AND agency_id=${actor.agencyId}::uuid LIMIT 1`
    if (!patient) throw new Error('Forbidden')
    const order = p.sort === 'name' ? sql`lower(coalesce(nullif(contract_name,''),contract_type))`
      : p.sort === 'service_type' ? sql`service_type` : p.sort === 'bill_rate' ? sql`bill_rate`
        : p.sort === 'phase' ? sql`phase` : sql`effective_date`
    const direction = p.dir === 'asc' ? sql`ASC` : sql`DESC`
    // Project lifecycle per contract without mutating stored status or choosing a winner.
    const [result] = await sql<{ page: ContractListPage }[]>`WITH raw AS (
      SELECT id,patient_id,contract_name,contract_type,service_type,billing_code_id,bill_rate,bill_unit_type,
        weekly_hours_limit,effective_date::text,end_date::text,status,created_at::text,updated_at::text,
        bill_mileage,mileage_bill_rate_per_mile
      FROM public.patient_service_contracts WHERE agency_id=${actor.agencyId}::uuid AND patient_id=${p.patientId}::uuid AND contract_type<>'weekly_hours'
    ), annotated AS (
      SELECT raw.*,CASE WHEN status='inactive' THEN 'ended'
        WHEN effective_date>${p.asOf} THEN 'future'
        WHEN end_date IS NULL OR end_date>=${p.asOf} THEN 'current' ELSE 'ended' END AS phase
      FROM raw
    ), filtered AS (
      SELECT * FROM annotated WHERE (${p.serviceType}='all' OR service_type=${p.serviceType})
        AND (${p.phase}='all' OR phase=${p.phase})
        AND (${p.search}='' OR position(lower(${p.search}) IN lower(concat_ws(' ',contract_name,contract_type)))>0)
    ), page_rows AS (
      SELECT id,patient_id,contract_name,contract_type,service_type,billing_code_id,bill_rate,bill_unit_type,weekly_hours_limit,effective_date,end_date,created_at,updated_at,bill_mileage,mileage_bill_rate_per_mile,phase,CASE WHEN phase='current' THEN 'active' WHEN phase='future' THEN 'scheduled' ELSE 'inactive' END AS status FROM filtered ORDER BY ${order} ${direction} NULLS LAST,id ASC LIMIT ${CONTRACT_PAGE_SIZE} OFFSET ${p.page * CONTRACT_PAGE_SIZE}
    ), read_audit AS (
      INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES(${actor.agencyId}::uuid,'patients',${p.patientId}::uuid,'READ',${actor.id}::uuid,
        ${JSON.stringify({operation:'list_client_contracts'})}::jsonb) RETURNING record_id
    ) SELECT jsonb_build_object('rows',coalesce((SELECT jsonb_agg(page_rows) FROM page_rows),'[]'::jsonb),
      'totalCount',(SELECT count(*) FROM filtered),'summary','[]'::jsonb) AS page`
    return result.page
  })
}

/** Editor notes/details are not sent with every table page. */
export async function readClientContractForEdit(patientId: string, contractId: string): Promise<PatientServiceContractRow> {
  return withClientContractManager(async actor => {
    const [row] = await sql<PatientServiceContractRow[]>`SELECT id,patient_id,contract_name,contract_type,service_type,billing_code_id,
      bill_rate,bill_unit_type,weekly_hours_limit,effective_date::text,end_date::text,status,note,created_at::text,updated_at::text,
      bill_mileage,mileage_bill_rate_per_mile FROM public.patient_service_contracts
      WHERE agency_id=${actor.agencyId}::uuid AND patient_id=${patientId}::uuid AND id=${contractId}::uuid AND contract_type<>'weekly_hours' LIMIT 1`
    if (!row) throw new Error('Forbidden')
    await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES(${actor.agencyId}::uuid,'patient_service_contracts',${contractId}::uuid,'READ',${actor.id}::uuid,
      ${JSON.stringify({operation:'read_contract_editor'})}::jsonb)`
    return row
  })
}
