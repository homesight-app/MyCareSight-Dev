'use server'
import { readLeadSummary } from '@/lib/repositories/lead-report-reads'

export async function getLeadSummaryReport(input: unknown) {
  try {
    return { data: await readLeadSummary(input), error: null }
  } catch {
    return {
      data: null,
      error: 'Unable to load lead report. Please try again.',
    }
  }
}
