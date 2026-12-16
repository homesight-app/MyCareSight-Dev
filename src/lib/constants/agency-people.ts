export const OFFICER_ROLES = [
  { key: 'president', label: 'President' },
  { key: 'vice_president', label: 'Vice President' },
  { key: 'secretary', label: 'Secretary' },
  { key: 'treasurer_cfo', label: 'Treasurer / CFO' },
  { key: 'administrator', label: 'Administrator' },
  { key: 'alternate_administrator', label: 'Alternate Administrator' },
  { key: 'rn_supervisor', label: 'RN Supervisor' },
  { key: 'member_owner', label: 'Member / Owner' },
] as const

/** Legacy role-based screens project a multi-role person into each role slot. */
export function officerRoleRows<T extends {officer_role:string|null;officer_roles?:string[]|null}>(people:readonly T[]):Array<T&{officer_role:string}> {
  return people.flatMap(person=>[...new Set([...(person.officer_roles??[]),person.officer_role].filter((role):role is string=>!!role))]
    .map(role=>({...person,officer_role:role})))
}
