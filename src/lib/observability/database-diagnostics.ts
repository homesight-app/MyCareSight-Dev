import 'server-only'

// Deliberately exact: never print arbitrary code/message/cause/query fields.
const categories = {
  ECONNRESET:'transport', ECONNREFUSED:'transport', ETIMEDOUT:'transport', EPIPE:'transport',
  ENETUNREACH:'transport', EHOSTUNREACH:'transport', CONNECTION_CLOSED:'transport',
  CONNECTION_ENDED:'transport', CONNECT_TIMEOUT:'transport',
  EAI_AGAIN:'dns', ENOTFOUND:'dns',
  SELF_SIGNED_CERT_IN_CHAIN:'tls', DEPTH_ZERO_SELF_SIGNED_CERT:'tls', CERT_HAS_EXPIRED:'tls',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE:'tls', ERR_TLS_CERT_ALTNAME_INVALID:'tls',
  '08000':'transport', '08001':'transport', '08003':'transport', '08004':'connection_rejected',
  '08006':'transport', '08007':'transaction_unknown', '08P01':'protocol',
  '53300':'connection_limit', '53200':'resources', '53400':'resources',
  '57P01':'service_unavailable', '57P02':'service_unavailable', '57P03':'service_unavailable',
  '57014':'canceled', '55P03':'lock', '40P01':'deadlock', '40001':'serialization',
  '28000':'credentials', '28P01':'credentials', '42501':'permission', '42P01':'schema', '42703':'schema',
  '22023':'query',
  '23502':'constraint', '23503':'constraint', '23505':'constraint', '23514':'constraint',
  KEY_CONFIGURATION_INVALID:'configuration', KEY_VERSION_UNAVAILABLE:'key_service',
  KEY_AUTHENTICATION_UNAVAILABLE:'key_service', KEY_PERMISSION_DENIED:'key_service',
  KEY_SECRET_NOT_FOUND:'key_service', KEY_THROTTLED:'key_service', KEY_SERVICE_UNAVAILABLE:'key_service',
} as const
type KnownCode = keyof typeof categories
type Category = typeof categories[KnownCode]
const transportOperations = ['connect','getaddrinfo','read','write'] as const
type TransportOperation = typeof transportOperations[number]
export type DatabaseFailureDiagnostic = { codes: KnownCode[]; categories: Category[]; unclassified: boolean; truncated: boolean; transportOperations?:TransportOperation[] }

/** Bounded walk through data properties only. Getters, cycles and arbitrary strings never reach logs. */
export function classifyDatabaseFailure(error: unknown): DatabaseFailureDiagnostic {
  const codes = new Set<KnownCode>(), seen = new Set<object>()
  const operations = new Set<TransportOperation>()
  const pending = [{ value: error, depth: 0 }]
  let unclassified = false, truncated = false, visited = 0
  while (pending.length && visited < 16) {
    const {value,depth} = pending.shift()!
    if (!value || typeof value !== 'object') { unclassified=true; continue }
    if (seen.has(value)) { truncated=true; continue }
    if (depth > 4) { truncated=true; continue }
    seen.add(value);visited++
    try {
      const own = (key: string): unknown => {
        const descriptor=Object.getOwnPropertyDescriptor(value,key)
        if (descriptor && !('value' in descriptor)) { unclassified=true; return undefined }
        return descriptor?.value
      }
      const code=own('code'), cause=own('cause'), errors=own('errors')
      const operation=own('syscall')
      if(typeof operation==='string' && (transportOperations as readonly string[]).includes(operation)) operations.add(operation as TransportOperation)
      if (typeof code==='string' && Object.prototype.hasOwnProperty.call(categories,code)) codes.add(code as KnownCode)
      else if (code!==undefined) unclassified=true
      let children=0
      if (cause!==undefined) { pending.push({value:cause,depth:depth+1});children++ }
      if (Array.isArray(errors)) {
        const length=Object.getOwnPropertyDescriptor(errors,'length')?.value ?? 0
        if (length>8) truncated=true
        for(let i=0;i<Math.min(length,8);i++) {
          const descriptor=Object.getOwnPropertyDescriptor(errors,String(i))
          if (descriptor && 'value' in descriptor) { pending.push({value:descriptor.value,depth:depth+1});children++ }
          else unclassified=true
        }
      }
      if (code===undefined && children===0) unclassified=true
    } catch { unclassified=true }
  }
  if (pending.length) truncated=true
  return {codes:[...codes].sort(),categories:[...new Set([...codes].map(code=>categories[code]))].sort(),unclassified:unclassified||codes.size===0,truncated,
    ...(operations.size?{transportOperations:[...operations].sort()}:{}),}
}

export type PersonnelSaveStage = 'personnel-save-context' | 'personnel-save-authorization' | 'personnel-save-read'
  | 'personnel-save-encryption' | 'personnel-save-write' | 'personnel-save-mirror' | 'personnel-save-audit' | 'personnel-save-commit'
type Stage = PersonnelSaveStage | 'query-bridge' | 'lead-report-read' | 'agency-lead-report-read' | 'admin-agency-shell' | 'license-document-upload' | 'license-document-delete' | 'license-document-commit'
  | 'agency-certification-create' | 'caregiver-document-access' | 'caregiver-document-upload' | 'caregiver-document-commit' | 'caregiver-document-delete'
  | 'session-validity-read' | 'current-identity-read' | 'session-context'
  | 'client-status-context' | 'client-status-capability' | 'client-status-read' | 'client-status-plan-read'
  | 'client-status-worker-health' | 'client-status-note' | 'client-status-plan-insert'
  | 'client-status-update' | 'client-status-audit' | 'client-status-commit' | 'client-status-cancel'
type Outcome = 'retrying' | 'failed' | 'recovered'
const duration = (value: number | undefined) => value===undefined || !Number.isFinite(value) ? undefined : Math.min(3600000,Math.max(0,Math.round(value)))

export function reportDatabaseDiagnostic(stage: Stage, outcome: Outcome, error: unknown,
  timing: {attempt?:1|2;elapsedMs?:number;totalMs?:number} = {}): void {
  // One JSON line works with Azure console ingestion. All keys are explicit and non-content.
  try { console.info('[database] '+JSON.stringify({observedUtc:new Date().toISOString(),stage,outcome,...classifyDatabaseFailure(error),
    ...(timing.attempt===1||timing.attempt===2?{attempt:timing.attempt}:{}),
    ...(duration(timing.elapsedMs)===undefined?{}:{elapsedMs:duration(timing.elapsedMs)}),
    ...(duration(timing.totalMs)===undefined?{}:{totalMs:duration(timing.totalMs)}),
  })) } catch { /* Diagnostic/export failure must not change operation outcomes. */ }
}
