import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import PayrollBillingReportContent from '@/components/PayrollBillingReportContent'
import { createFinancialExportAction, getPayrollBillingReportRowsAction, readFinancialExportHistoryAction } from '@/app/actions/payroll-billing-report'
import type { PayrollBillingDetailRow, PayrollReportPage } from '@/lib/payroll-report-types'

jest.mock('@/app/actions/payroll-billing-report',()=>({createFinancialExportAction:jest.fn(),getPayrollBillingReportRowsAction:jest.fn(),readFinancialExportHistoryAction:jest.fn()}))
jest.mock('@/app/actions/caregiver-pay-rates',()=>({saveCaregiverPayRatesAction:jest.fn()}))

const amounts={actualHours:2,billableHours:2,regHours:2,otHours:0,holidayHours:0,weekendHours:0,regPay:40,otPay:0,holidayPay:0,weekendPay:0,mileageMiles:0,mileagePayAmount:0,payAmount:40,mileageBillAmount:0,billAmount:80}
const row:PayrollBillingDetailRow={...amounts,id:'10000000-0000-4000-8000-000000000001',clientId:'10000000-0000-4000-8000-000000000002',caregiverId:'10000000-0000-4000-8000-000000000003',clientName:'Synthetic Client',caregiverName:'Synthetic Caregiver',employeeId:'EMP1',contractId:null,billingCodeId:null,serviceTypeLabel:'Companion Care',serviceType:'non_skilled',visitDate:'2026-12-21',startTime:'09:00',endTime:'11:00',payRate:20,payUnit:'hour',billRate:40,billUnit:'hour',legacyMileage:false,estimatedTiming:false}
const initial:PayrollReportPage={rows:[row],page:0,totalCount:51,totals:{...amounts,visitCount:51,caregiverCount:1,clientCount:1,pendingCount:0,pendingWeekCount:0,incompleteCount:0,incompleteWeekCount:0,legacyMileageCount:0,estimatedTimingCount:0}}

beforeEach(()=>jest.resetAllMocks())

function open(){render(<PayrollBillingReportContent initialData={initial} initialDateFrom="2026-12-20" initialDateTo="2026-12-26"/>)}

test('only loads requested pages, opens visit details, and disables downloads for unapplied dates',async()=>{
  jest.mocked(getPayrollBillingReportRowsAction).mockResolvedValue({data:{...initial,page:1}})
  open()
  expect(getPayrollBillingReportRowsAction).not.toHaveBeenCalled()
  expect(readFinancialExportHistoryAction).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:/Open Synthetic Client/}))
  expect(screen.getByRole('heading',{name:'Visit financial details'})).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button',{name:'Close'}))
  fireEvent.change(screen.getByLabelText('From'),{target:{value:'2026-12-21'}})
  expect(screen.getByRole('button',{name:'Download detail CSV'})).toBeDisabled()
  fireEvent.click(screen.getByRole('button',{name:'Apply'}))
  await waitFor(()=>expect(screen.getByRole('button',{name:'Download detail CSV'})).toBeEnabled())
  expect(getPayrollBillingReportRowsAction).toHaveBeenLastCalledWith(expect.objectContaining({dateFrom:'2026-12-21',page:0}))
})

test('export preparation shows server preview before committing, then history loads on demand',async()=>{
  jest.mocked(getPayrollBillingReportRowsAction).mockResolvedValue({data:{...initial,rows:[{...amounts,id:row.caregiverId,name:row.caregiverName,visitCount:51}],totalCount:1}})
  jest.mocked(createFinancialExportAction).mockResolvedValueOnce({preview:{token:'a'.repeat(64),itemCount:51,adjustmentCount:1,amount:40,outsidePeriodCount:1}}).mockResolvedValueOnce({batch:{id:row.id,kind:'payroll',dateFrom:'2026-12-20',dateTo:'2026-12-26',createdAt:'2026-12-28T00:00:00Z',itemCount:51,adjustmentCount:1,amount:40}})
  jest.mocked(readFinancialExportHistoryAction).mockResolvedValue({data:{rows:[],totalCount:0}})
  open()
  fireEvent.click(screen.getByRole('tab',{name:'Payroll Summary'}))
  fireEvent.click(await screen.findByRole('button',{name:'Prepare payroll export'}))
  fireEvent.click(screen.getByRole('button',{name:'Review export'}))
  expect(await screen.findByText('Review export totals')).toBeInTheDocument()
  expect(screen.getByText('1 adjustment affects dates outside this period.')).toBeInTheDocument()
  expect(createFinancialExportAction).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button',{name:'Create export'}))
  expect(await screen.findByRole('button',{name:'Download CSV'})).toBeInTheDocument()
  expect(createFinancialExportAction).toHaveBeenLastCalledWith(expect.objectContaining({previewToken:'a'.repeat(64),kind:'payroll'}))
  fireEvent.click(screen.getByRole('button',{name:'Close'}))
  fireEvent.click(screen.getByRole('tab',{name:'Export History'}))
  await screen.findByText('No financial exports have been prepared yet.')
  expect(readFinancialExportHistoryAction).toHaveBeenCalledWith(0)
})
