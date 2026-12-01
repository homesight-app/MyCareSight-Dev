'use server'
import { readClientNavigation } from '@/lib/repositories/client-navigation'
export async function readClientNavigationAction(input:unknown){
  try{return {success:true as const,data:await readClientNavigation(input)}}
  catch{return {success:false as const,error:'Unable to load client navigation. Try again.'}}
}
