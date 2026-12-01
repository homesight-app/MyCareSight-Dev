import { z } from 'zod'
export const clientNavigationSchema = z.object({
  patientId:z.uuid(), includeList:z.boolean().default(false),
  search:z.string().trim().max(100).default(''), page:z.number().int().min(0).max(100000).default(0),
}).strict()
export type ClientNavigationRow = {id:string;first_name:string;last_name:string}
export type ClientNavigationResult = {previousId:string|null;nextId:string|null;rows:ClientNavigationRow[];totalCount:number}
