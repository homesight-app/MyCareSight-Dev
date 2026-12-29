import React from 'react'
const uuid = (n) => '65000000-0000-4000-8000-' + String(n).padStart(12, '0')
export const agencyId = uuid(1)
export const organizationPerson = {id:uuid(9000),agency_id:agencyId,officer_role:'rn_supervisor',
  officer_roles:['rn_supervisor'],full_legal_name:'Synthetic Licensed Person',email:'licensed@example.invalid',
  is_licensed:true,license_type:'rn',status:'active'}
export async function saveKeyStaffAdmin(agencyId,officerRole,payload,existingPersonId){
  state().saves.push({agencyId,officerRole,payload,existingPersonId})
  return {error:null,data:organizationPerson,notice:existingPersonId?undefined:
    'Role added to the existing person. Their personal and licensing details were retained.'}
}
export async function removeKeyStaff(){return {error:null}}
export async function addMemberOwner(){return {error:null}}
export async function updateMemberOwner(){return {error:null}}
const person = (n) => ({
  rowKey: 'ks-' + uuid(100 + n),
  keyStaffId: uuid(100 + n),
  userProfileId: uuid(1000 + n),
  firstName: 'Synthetic',
  lastName: 'Person ' + String(n).padStart(3, '0'),
  fullName: 'Synthetic Person ' + String(n).padStart(3, '0'),
  phone: null,
  email: `person-${n}@example.invalid`,
  officerRole: n % 2 ? 'secretary' : 'president',
  officerRoles: [n % 2 ? 'secretary' : 'president'],
  ownershipPercentage: null,
  credential: 'company_owner',
  adminRecordId: uuid(2000 + n),
  coordinatorRecordId: null,
  status: 'active',
})
const caregiver = (n) => ({
  id: uuid(3000 + n),
  user_id: uuid(4000 + n),
  first_name: 'Synthetic',
  last_name: 'Caregiver ' + String(n).padStart(3, '0'),
  email: `caregiver-${n}@example.invalid`,
  phone: null,
  role: n % 2 ? 'Nurse' : 'Caregiver',
  job_title: null,
  status: 'active',
  employee_id: 'SYN-' + String(n).padStart(3, '0'),
})
window.tableReview = {
  requests: [],
  navigations: [],
  privateReads: [],
  mutations: [],
  saves: [],
  failRead: false,
  failMutation: false,
  people: Array.from({ length: 119 }, (_, n) => person(n)),
  caregivers: Array.from({ length: 119 }, (_, n) => caregiver(n)),
}
if(new URLSearchParams(location.search).get('view')==='contact'){
  Object.assign(window.tableReview.people[0],{userProfileId:null,credential:null,adminRecordId:null})
}
const state = () => window.tableReview
export default function Link({ prefetch, ...props }) {
  return React.createElement('a', props)
}
export const useSearchParams = () => new URLSearchParams(location.search)
export const useRouter = () => ({
  push(url) {
    state().navigations.push(url)
    history.pushState({}, '', url)
    window.dispatchEvent(new Event('table-route'))
  },
  refresh() {
    window.dispatchEvent(new Event('table-route'))
  },
})
const pageRows = (all, input, keyName) => {
  let rows = all.filter((row) =>
    input.status === 'inactive'
      ? row.status !== 'active'
      : row.status === 'active'
  )
  const q = (input.search || '').toLowerCase()
  rows = rows.filter(
    (row) =>
      (keyName === 'people'
        ? row.fullName
        : row.first_name + ' ' + row.last_name
      )
        .toLowerCase()
        .includes(q) || row.email.toLowerCase().includes(q)
  )
  if (input.role && input.role !== 'all')
    rows = rows.filter((row) =>
      keyName === 'people'
        ? input.role === '__none__'
          ? !row.officerRoles.length
          : row.officerRoles.includes(input.role)
        : row.role === input.role
    )
  if (input.credential)
    rows = rows.filter((row) =>
      input.credential === '__none__'
        ? !row.credential
        : row.credential === input.credential
    )
  const key = input.sortKey || 'name',
    direction = input.sortDir === 'desc' ? -1 : 1
  rows.sort(
    (a, b) =>
      direction *
      String(
        key === 'name'
          ? keyName === 'people'
            ? a.fullName
            : a.first_name + ' ' + a.last_name
          : key === 'role'
            ? a.officerRoles?.[0] || a.role
            : a[key] || ''
      ).localeCompare(
        String(
          key === 'name'
            ? keyName === 'people'
              ? b.fullName
              : b.first_name + ' ' + b.last_name
            : key === 'role'
              ? b.officerRoles?.[0] || b.role
              : b[key] || ''
        )
      )
  )
  const page = Math.min(
    input.page || 0,
    Math.max(0, Math.ceil(rows.length / 50) - 1)
  )
  return {
    rows: rows.slice(page * 50, page * 50 + 50),
    page,
    pageSize: 50,
    totalCount: rows.length,
    inactiveCount: all.filter((row) => row.status !== 'active').length,
  }
}
export async function getAgencyPeopleDirectory(agency, input = {}) {
  state().requests.push({ kind: 'people', input })
  if (state().failRead)
    return { data: null, error: 'Synthetic directory unavailable' }
  return {
    data: {
      ...pageRows(state().people, input, 'people'),
      viewer: {
        id: uuid(9),
        role: 'company_owner',
        canReadPersonnel: true,
        canManageAccess: true,
      },
    },
    error: null,
  }
}
export async function getPeopleForAgency() {
  return {
    keyStaff: state().people.map((row) => ({
      id: row.keyStaffId,
      agency_id: agencyId,
      officer_role: row.officerRole,
      officer_roles: row.officerRoles,
      full_legal_name: row.fullName,
      telephone: row.phone,
      email: row.email,
      ownership_percentage: null,
      user_profile_id: row.userProfileId,
      status: row.status,
      is_active: true,
    })),
    admins: state().people.map((row) => ({
      id: row.adminRecordId,
      user_id: row.userProfileId,
      status: row.status,
      is_active: true,
    })),
    coordinators: [],
    error: null,
    viewer: {
      id: uuid(9),
      role: 'company_owner',
      canReadPersonnel: true,
      canManageAccess: true,
    },
  }
}
export async function getAgencyCaregiverDirectory(agency, input = {}) {
  state().requests.push({ kind: 'admin-caregivers', input })
  return state().failRead
    ? { data: null, error: 'Synthetic directory unavailable' }
    : { data: pageRows(state().caregivers, input, 'caregivers'), error: null }
}
export function staffPage() {
  const params = new URLSearchParams(location.search)
  const input = {
    page: Number(params.get('page') || 0),
    search: params.get('q') || '',
    role: params.get('role') || 'all',
    status: params.get('status') || 'active',
    sortKey: params.get('sort') || 'created_at',
    sortDir: params.get('dir') || 'desc',
  }
  const result = pageRows(state().caregivers, input, 'caregivers')
  return {
    staffMembers: result.rows,
    staffWithExpiringLicenses: result.rows,
    licensesByStaff: {},
    totalStaff: 119,
    activeStaff: 119,
    expiringLicenses: 0,
    staffRoleNames: ['Caregiver', 'Nurse'],
    canEditInformation: true,
    agencyId,
    totalCount: result.totalCount,
    page: result.page,
    pageSize: 50,
    initialSearch: input.search,
    initialRole: input.role,
    initialStatus: input.status,
    initialSortKey: input.sortKey,
    initialSortDir: input.sortDir,
  }
}
export async function getCaregiverSkillCatalogFromTaskRequirements() {
  return { data: [], error: null }
}
export async function getCaregiverPayRateHistoryAction(id) {
  return { data: state().caregivers.find(row => row.id === id)?.payRateHistory ?? [], error: null }
}
export async function getCaregiverSchedulesAction() {
  return { data: [], error: null }
}
export async function getPatientNamesByIdsAction() { return [] }
export async function saveCaregiverProfileAction(id, data) {
  const caregiver = state().caregivers.find(row => row.id === id)
  if (!caregiver) return { success: false, error: 'Synthetic caregiver unavailable' }
  Object.assign(caregiver, data)
  if (data.pay_rate_hourly) {
    caregiver.payRateHistory = [{ id: uuid(9900), pay_rate: Number(data.pay_rate_hourly), unit_type: 'hour', service_type: null, effective_start: data.pay_rate_effective_date, effective_end: null }]
  }
  return { success: true }
}
async function change(kind, id, status) {
  state().mutations.push({ kind, id, status })
  if (state().failMutation) return { error: 'Synthetic status refusal' }
  const row =
    kind === 'people'
      ? state().people.find((row) => row.adminRecordId === id)
      : state().caregivers.find((row) => row.id === id)
  if (row) row.status = status
  return { error: null }
}
export const updateAgencyAdminStatus = (_agency, id, status) =>
  change('people', id, status)
export const updateCareCoordinatorStatus = updateAgencyAdminStatus
export const updateCaregiverStatus = (_agency, id, status) =>
  change('caregivers', id, status)
export async function getPersonnelDetailsAction(target) {
  state().privateReads.push(target)
  return {
    success: true,
    data: {
      birth_date: '',
      hire_date: '',
      job_title: '',
      department: '',
      work_location: '',
      ssn_last4: null,
      home_address_street: '',
      home_address_city: '',
      home_address_state: '',
      home_address_zip: '',
      can_edit_sensitive: true,
    },
  }
}
export async function saveAgencyPersonAction(input) {
  state().saves.push(input)
  if(state().failPersonnelSave) return {success:false,error:'Unable to securely save the SSN. Please try again or contact support.'}
  return { success: true }
}
export async function savePersonnelDetailsAction() {
  return { success: true }
}
export async function addKeyStaffWithRoles() {
  return { error: null, data: { id: uuid(8000) } }
}
export async function createAndLinkAgencyAdmin() {
  return { error: null }
}
export const addCareCoordinatorForAgency = createAndLinkAgencyAdmin,
  addCaregiverForAgency = createAndLinkAgencyAdmin,
  updateCaregiverProfile = createAndLinkAgencyAdmin
export async function promoteKeyStaffToUser(){
  return {error:state().denyPrivateConversion?'Ask an agency administrator to grant system access to this contact.':null}
}
export async function requestUserEmailChangeAction() {
  return { success: true }
}
export async function changePasswordAction() {
  return { error: null }
}
export async function setUserPassword() {
  return { error: null }
}
export async function signOut() {}

const reportAmounts={actualHours:2,billableHours:2,regHours:2,otHours:0,holidayHours:0,weekendHours:0,regPay:40,otPay:0,holidayPay:0,weekendPay:0,mileageMiles:0,mileagePayAmount:0,payAmount:40,mileageBillAmount:0,billAmount:80}
const reportVisit={...reportAmounts,id:uuid(9901),clientId:uuid(9902),caregiverId:uuid(9903),clientName:'Synthetic Client',caregiverName:'Synthetic Caregiver',employeeId:'EMP001',contractId:null,billingCodeId:null,serviceTypeLabel:'Companion Care',serviceType:'non_skilled',visitDate:'2026-12-21',startTime:'09:00',endTime:'11:00',payRate:20,payUnit:'hour',billRate:40,billUnit:'hour',legacyMileage:false,estimatedTiming:false}
export const payrollReportPage={rows:[reportVisit],page:0,totalCount:1,totals:{...reportAmounts,visitCount:1,caregiverCount:1,clientCount:1,pendingCount:0,pendingWeekCount:0,incompleteCount:0,incompleteWeekCount:0,legacyMileageCount:0,estimatedTimingCount:0}}
export async function getPayrollBillingReportRowsAction(query){
  return {data:{...payrollReportPage,rows:query.view==='detail'?[reportVisit]:[{...reportAmounts,id:query.view==='payroll'?reportVisit.caregiverId:reportVisit.clientId,name:query.view==='payroll'?reportVisit.caregiverName:reportVisit.clientName,visitCount:1}]}}
}
export async function createFinancialExportAction(input){
  return input.previewToken?{batch:{id:uuid(9980),kind:input.kind,dateFrom:input.dateFrom,dateTo:input.dateTo,createdAt:'2026-12-28T00:00:00Z',itemCount:1,adjustmentCount:1,amount:40}}:{preview:{token:'a'.repeat(64),itemCount:1,adjustmentCount:1,amount:40,outsidePeriodCount:1}}
}
export async function readFinancialExportHistoryAction(){return {data:{rows:[],totalCount:0}}}
export async function getRateManagerDataAction(){return {payRows:[],billRows:[]}}
export async function saveCaregiverPayRatesAction(){return {success:true}}
export async function savePatientServiceContractBillRatesAction(){return {success:true}}
