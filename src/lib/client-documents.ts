export type ClientDocumentSource = 'client' | 'lead' | 'incident' | 'contract'
export const CLIENT_DOCUMENT_DATABASE_UPDATE_MESSAGE =
  'Documents are temporarily unavailable. Ask your administrator to complete the database update.'
export const CLIENT_DOCUMENT_SOURCE_LABELS: Record<ClientDocumentSource, string> = {
  client: 'Documents',
  lead: 'Lead',
  incident: 'Incident report',
  contract: 'Service contract',
}
export type ClientDocumentRow = {
  id: string
  patient_id: string
  source_type: ClientDocumentSource
  source_record_id: string
  file_name: string
  document_type: string | null
  size_bytes: number | null
  uploaded_at: string | null
  source_title: string
  source_available: boolean
}
export type ClientDocumentPage = { rows: ClientDocumentRow[]; totalCount: number; types: string[] }
export const CLIENT_DOCUMENT_PAGE_SIZE = 25
export function clientDocumentSourceHref(row: ClientDocumentRow): string | null {
  if (!row.source_available || row.source_type === 'client') return null
  if (row.source_type === 'lead') return '/pages/agency/leads/' + row.source_record_id
  return (
    '/pages/agency/clients/' +
    row.patient_id +
    '?tab=' +
    (row.source_type === 'incident' ? 'incidents' : 'contracts&contract=' + row.source_record_id)
  )
}
