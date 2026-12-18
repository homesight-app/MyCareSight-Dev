'use server'

import { fetchVisitListPage, type VisitListPageDTO } from '@/lib/visit-all-visits-dashboard'

export async function readVisitListPageAction(input: unknown): Promise<{ data: VisitListPageDTO | null; error: string | null }> {
  const { data, error } = await fetchVisitListPage(input)
  return { data, error }
}

export async function readVisitCalendarPageAction(input: unknown): Promise<{ data: VisitListPageDTO | null; error: string | null }> {
  const { data, error } = await fetchVisitListPage(input, false, 'calendar')
  return { data, error }
}
