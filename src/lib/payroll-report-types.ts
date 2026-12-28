export const PAYROLL_REPORT_PAGE_SIZE = 50
export const FINANCIAL_EXPORT_MAX_VISITS = 20000

export type ReportView = 'detail' | 'payroll' | 'billing'
export type ExportKind = 'payroll' | 'billing'

export type ReportAmounts = {
  actualHours: number
  billableHours: number
  regHours: number
  otHours: number
  holidayHours: number
  weekendHours: number
  regPay: number
  otPay: number
  holidayPay: number
  weekendPay: number
  mileageMiles: number
  mileagePayAmount: number
  payAmount: number
  mileageBillAmount: number
  billAmount: number
}

export type PayrollBillingDetailRow = ReportAmounts & {
  id: string
  clientId: string
  caregiverId: string
  clientName: string
  caregiverName: string
  employeeId: string | null
  contractId: string | null
  billingCodeId: string | null
  serviceTypeLabel: string
  serviceType: string
  visitDate: string
  startTime: string
  endTime: string
  payRate: number
  payUnit: string
  billRate: number
  billUnit: string
  legacyMileage: boolean
  estimatedTiming: boolean
}

export type ReportSummaryRow = ReportAmounts & { id: string; name: string; visitCount: number }
export type ReportTotals = ReportAmounts & {
  visitCount: number; caregiverCount: number; clientCount: number
  pendingCount: number; pendingWeekCount: number; incompleteCount: number; incompleteWeekCount: number; legacyMileageCount: number; estimatedTimingCount: number
}
export type PayrollReportPage = {
  rows: PayrollBillingDetailRow[] | ReportSummaryRow[]
  totals: ReportTotals
  page: number
  totalCount: number
}

export type FinancialExportBatch = {
  id: string; kind: ExportKind; dateFrom: string; dateTo: string; createdAt: string
  itemCount: number; adjustmentCount: number; amount: number
}
