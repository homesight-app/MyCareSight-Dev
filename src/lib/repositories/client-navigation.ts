import 'server-only'
import sql from '@/db'
import { withAgencyClientManager } from './client-management-access'
import { clientNavigationSchema, type ClientNavigationResult } from '@/lib/schemas/client-navigation'

export async function readClientNavigation(input:unknown):Promise<ClientNavigationResult>{
  const p=clientNavigationSchema.parse(input)
  return withAgencyClientManager(async actor=>{
    const [current]=await sql<{id:string;first_name:string;last_name:string}[]>`SELECT id,first_name,last_name FROM public.patients
      WHERE id=${p.patientId}::uuid AND agency_id=${actor.agencyId}::uuid LIMIT 1`
    if(!current)throw new Error('Forbidden')
    const [result]=await sql<{data:ClientNavigationResult}[]>`SELECT jsonb_build_object(
      'previousId',(SELECT id FROM public.patients WHERE agency_id=${actor.agencyId}::uuid
        AND (coalesce(last_name,''),coalesce(first_name,''),id)<(${current.last_name??''},${current.first_name??''},${current.id}::uuid)
        ORDER BY coalesce(last_name,'') DESC,coalesce(first_name,'') DESC,id DESC LIMIT 1),
      'nextId',(SELECT id FROM public.patients WHERE agency_id=${actor.agencyId}::uuid
        AND (coalesce(last_name,''),coalesce(first_name,''),id)>(${current.last_name??''},${current.first_name??''},${current.id}::uuid)
        ORDER BY coalesce(last_name,''),coalesce(first_name,''),id LIMIT 1),
      'rows',${p.includeList?sql`coalesce((SELECT jsonb_agg(page) FROM (
        SELECT id,first_name,last_name FROM public.patients WHERE agency_id=${actor.agencyId}::uuid
          AND (${p.search}='' OR position(lower(${p.search}) IN lower(concat_ws(' ',first_name,last_name)))>0)
        ORDER BY coalesce(last_name,''),coalesce(first_name,''),id LIMIT 50 OFFSET ${p.page*50}) page),'[]'::jsonb)`:sql`'[]'::jsonb`},
      'totalCount',${p.includeList?sql`(SELECT count(*) FROM public.patients WHERE agency_id=${actor.agencyId}::uuid
        AND (${p.search}='' OR position(lower(${p.search}) IN lower(concat_ws(' ',first_name,last_name)))>0))`:sql`0`}
      ) AS data`
    await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES(${actor.agencyId}::uuid,'patients',${p.patientId}::uuid,'READ',${actor.id}::uuid,
        ${JSON.stringify({operation:'client_navigation'})}::jsonb)`
    return result.data
  })
}
