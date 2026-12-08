'use client'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Download, Trash2, ExternalLink } from 'lucide-react'
import DataTable, { type DataTableColumn } from '@/components/ui/DataTable'
import Button from '@/components/ui/PrimaryButton'
import Modal from '@/components/Modal'
import {
  listClientDocumentsAction,
  removeClientDocumentAction,
} from '@/app/actions/client-documents'
import {
  CLIENT_DOCUMENT_PAGE_SIZE,
  CLIENT_DOCUMENT_SOURCE_LABELS,
  clientDocumentSourceHref,
  type ClientDocumentPage,
  type ClientDocumentRow,
} from '@/lib/client-documents'
import type { ClientDocumentListInput } from '@/lib/schemas/client-documents'
import { saveClientDocument } from '@/lib/storage/browser'
import {
  clientDocumentFileError,
  uploadClientDocumentFiles,
} from '@/lib/storage/client-document-uploads'

const displayDate = (value: string | null) =>
  value ? new Date(value).toLocaleDateString() : 'Unknown'
export default function ClientDocumentLibrary({
  patientId,
  contractId,
  allowUpload = true,
  nested = false,
  refreshKey = 0,
  draftContract = false,
  onFilesSelected,
  disabled = false,
  onInteractionLockChange,
  initialPage,
}: {
  patientId: string
  contractId?: string
  allowUpload?: boolean
  nested?: boolean
  refreshKey?: number
  draftContract?: boolean
  onFilesSelected?: (files: File[]) => void
  disabled?: boolean
  onInteractionLockChange?: (locked: boolean) => void
  /** Already-authorized first page for this opening; refresh/filter changes still read afresh. */
  initialPage?: ClientDocumentPage
}) {
  const isContract = !!contractId || draftContract
  const [query, setQuery] = useState<ClientDocumentListInput>({
    patientId,
    contractId,
    page: 0,
    search: '',
    source: contractId ? 'contract' : 'all',
    type: 'all',
    sort: 'uploaded',
    dir: 'desc',
  })
  const [search, setSearch] = useState(''),
    [refresh, setRefresh] = useState(0),
    [data, setData] = useState<ClientDocumentPage>({ rows: [], totalCount: 0, types: [] })
  const [loading, setLoading] = useState(true),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [actionError, setActionError] = useState<string | null>(null)
  const [selected, setSelected] = useState<ClientDocumentRow | null>(null),
    [remove, setRemove] = useState<ClientDocumentRow | null>(null)
  useLayoutEffect(() => {
    onInteractionLockChange?.(busy || !!selected || !!remove)
    return () => onInteractionLockChange?.(false)
  }, [busy, selected, remove, onInteractionLockChange])
  const picker = useRef<HTMLInputElement>(null),
    request = useRef<{ key: string; promise: ReturnType<typeof listClientDocumentsAction> } | null>(
      null
    )
  const initialResponse = useRef(initialPage ? {
    key: JSON.stringify([{ ...query, patientId, contractId }, 0, refreshKey]),
    data: initialPage,
  } : null)
  useEffect(() => {
    const timer = setTimeout(
      () => setQuery((p) => (p.search === search ? p : { ...p, search, page: 0 })),
      400
    )
    return () => clearTimeout(timer)
  }, [search])
  useEffect(() => {
    if (draftContract) {
      setData({ rows: [], totalCount: 0, types: [] })
      setLoading(false)
      return
    }
    let current = true
    const input = { ...query, patientId, contractId },
      key = JSON.stringify([input, refresh, refreshKey])
    if (request.current?.key !== key) {
      request.current = { key, promise: initialResponse.current?.key === key
        ? Promise.resolve({ success: true, data: initialResponse.current.data })
        : listClientDocumentsAction(input) }
      initialResponse.current = null
    }
    setLoading(true)
    setError(null)
    void request.current.promise
      .then((result) => {
        if (!current) return
        if (!result.success) {
          setError(result.error)
          return
        }
        if (query.page > 0 && query.page * CLIENT_DOCUMENT_PAGE_SIZE >= result.data.totalCount) {
          setQuery((p) => ({
            ...p,
            page: Math.max(0, Math.ceil(result.data.totalCount / CLIENT_DOCUMENT_PAGE_SIZE) - 1),
          }))
          return
        }
        setData(result.data)
      })
      .catch(() => {
        if (current) setError('Unable to load documents. Try again.')
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [patientId, contractId, query, refresh, refreshKey, draftContract])
  const download = async (row: ClientDocumentRow) => {
    setBusy(true)
    setActionError(null)
    try {
      await saveClientDocument(row.id, row.file_name)
    } catch {
      setActionError(
        'Unable to download this document. Retry or contact your administrator if the problem continues.'
      )
    } finally {
      setBusy(false)
    }
  }
  const uploaded = async (files: File[]) => {
    setActionError(null)
    const invalid = files.map(clientDocumentFileError).find(Boolean)
    if (invalid) {
      setActionError(invalid)
      return
    }
    setBusy(true)
    try {
      const result = await uploadClientDocumentFiles(patientId, contractId, files)
      if (result.error) setActionError(result.error)
    } catch {
      setActionError('Unable to confirm the upload. Refresh documents before retrying.')
    } finally {
      setBusy(false)
      setRefresh((v) => v + 1)
    }
  }
  const columns: DataTableColumn<ClientDocumentRow>[] = [
    {
      key: 'name',
      label: 'Document',
      sortable: true,
      className: 'min-w-48 max-w-xs break-all',
      render: (r) => r.file_name,
    },
    { key: 'type', label: 'Type', sortable: true, render: (r) => r.document_type || 'Other' },
    ...(!isContract
      ? [
          {
            key: 'source',
            label: 'Source',
            sortable: true,
            render: (r: ClientDocumentRow) => CLIENT_DOCUMENT_SOURCE_LABELS[r.source_type],
          },
          {
            key: 'related',
            label: 'Related record',
            render: (r: ClientDocumentRow) => {
              const href = clientDocumentSourceHref(r)
              return href ? (
                <Link href={href} className="text-brand hover:underline">
                  {r.source_title}
                </Link>
              ) : r.source_available ? (
                r.source_title
              ) : (
                'Source record removed'
              )
            },
          },
        ]
      : []),
    {
      key: 'uploaded',
      label: 'Uploaded',
      sortable: true,
      render: (r) => displayDate(r.uploaded_at),
    },
    {
      key: 'download',
      label: 'Download',
      className: 'w-12 text-right whitespace-nowrap',
      render: (row) => (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          icon={Download}
          iconOnly
          className="hover:text-info hover:bg-info-subtle"
          aria-label={`Download ${row.file_name}`}
          title="Download"
          disabled={disabled || busy || !!remove || !!selected}
          onClick={() => void download(row)}
        />
      ),
    },
  ]
  return (
    <section
      aria-label={isContract ? 'Contract documents' : 'Client documents'}
      className="space-y-4"
    >
      <div>
        <h2 className="text-lg font-semibold">{isContract ? 'Contract documents' : 'Documents'}</h2>
        <p className="text-sm text-gray-500">
          {isContract
            ? 'Attachments are also available in the client Documents tab.'
            : 'Files from leads, incidents, service contracts and direct uploads.'}
        </p>
      </div>
      {actionError && (
        <p role="alert" className="text-sm text-red-600">
          {actionError}
        </p>
      )}
      <input
        ref={picker}
        type="file"
        aria-label="Choose client documents"
        className="hidden"
        multiple
        disabled={disabled || busy}
        accept=".pdf,.doc,.docx,.xls,.xlsx,.txt,.png,.jpg,.jpeg,.webp"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          if (disabled || busy) return
          if (files.length) {
            if (onFilesSelected) onFilesSelected(files)
            else void uploaded(files)
          }
        }}
      />
      <DataTable
        label={isContract ? 'Contract documents' : 'Client documents'}
        entityLabel="documents"
        rows={data.rows}
        columns={columns}
        getRowKey={(r) => r.id}
        getRowLabel={(r) => r.file_name}
        pagination={{
          page: query.page,
          pageSize: CLIENT_DOCUMENT_PAGE_SIZE,
          totalCount: data.totalCount,
          onPageChange: (page) => setQuery((p) => (p.page === page ? p : { ...p, page })),
        }}
        search={{
          value: search,
          onChange: setSearch,
          label: 'Search documents',
          placeholder: 'Search documents...',
        }}
        filters={[
          ...(!isContract
            ? [
                {
                  key: 'source',
                  label: 'Document source',
                  value: query.source,
                  options: [
                    { value: 'all', label: 'All sources' },
                    ...Object.entries(CLIENT_DOCUMENT_SOURCE_LABELS).map(([value, label]) => ({
                      value,
                      label,
                    })),
                  ],
                  onChange: (value: string) =>
                    setQuery((p) => ({
                      ...p,
                      source: value as ClientDocumentListInput['source'],
                      page: 0,
                    })),
                },
              ]
            : []),
          {
            key: 'type',
            label: 'Document type',
            value: query.type,
            options: [
              { value: 'all', label: 'All types' },
              ...Array.from(
                new Set([...(query.type !== 'all' ? [query.type] : []), ...data.types])
              ).map((value) => ({ value, label: value })),
            ],
            onChange: (value) => setQuery((p) => ({ ...p, type: value, page: 0 })),
          },
        ]}
        sort={{
          value: { key: query.sort, dir: query.dir },
          onChange: (key) =>
            setQuery((p) => ({
              ...p,
              sort: key as ClientDocumentListInput['sort'],
              dir: p.sort === key && p.dir === 'asc' ? 'desc' : 'asc',
              page: 0,
            })),
        }}
        addAction={
          allowUpload
            ? { label: 'Upload Documents', onClick: () => picker.current?.click() }
            : undefined
        }
        onRefresh={() => setRefresh((v) => v + 1)}
        onRetry={() => setRefresh((v) => v + 1)}
        rowNavigation={{ columnKey: 'name', onOpen: setSelected }}
        rowActions={(row) => [
          { label: 'Download', icon: Download, onClick: () => void download(row) },
          {
            label: 'Open source record',
            icon: ExternalLink,
            href: clientDocumentSourceHref(row) ?? undefined,
            hidden: !clientDocumentSourceHref(row),
          },
          {
            label: 'Remove attachment',
            icon: Trash2,
            destructive: true,
            hidden: !['client', 'contract'].includes(row.source_type),
            onClick: () => setRemove(row),
          },
        ]}
        loading={loading}
        error={error}
        disabled={disabled || busy || !!remove || !!selected}
        emptyMessage="No documents match these filters."
      />
      {selected && (
        <Modal
          isOpen
          onClose={() => {
            if (!busy) setSelected(null)
          }}
          title="Document details"
          size="md"
          overlayClassName="z-[150]"
          lockBodyScroll={!nested}
        >
          <dl className="grid grid-cols-1 gap-3 text-sm">
            <div>
              <dt className="font-medium">Document</dt>
              <dd className="break-words">{selected.file_name}</dd>
            </div>
            <div>
              <dt className="font-medium">Type</dt>
              <dd>{selected.document_type || 'Other'}</dd>
            </div>
            <div>
              <dt className="font-medium">Source</dt>
              <dd>{CLIENT_DOCUMENT_SOURCE_LABELS[selected.source_type]}</dd>
            </div>
            <div>
              <dt className="font-medium">Related record</dt>
              <dd>
                {clientDocumentSourceHref(selected) ? (
                  <Link
                    className="text-brand hover:underline"
                    href={clientDocumentSourceHref(selected)!}
                  >
                    {selected.source_title}
                  </Link>
                ) : selected.source_available ? (
                  selected.source_title
                ) : (
                  'Source record removed'
                )}
              </dd>
            </div>
            <div>
              <dt className="font-medium">Uploaded</dt>
              <dd>{displayDate(selected.uploaded_at)}</dd>
            </div>
            <div>
              <dt className="font-medium">Size</dt>
              <dd>
                {selected.size_bytes == null
                  ? 'Unknown'
                  : Math.ceil(selected.size_bytes / 1024) + ' KB'}
              </dd>
            </div>
          </dl>
          {actionError && (
            <p role="alert" className="mt-3 text-sm text-red-600">
              {actionError}
            </p>
          )}
          <div className="flex justify-end gap-2 mt-5">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => setSelected(null)}
            >
              Close
            </Button>
            <Button
              type="button"
              icon={Download}
              loading={busy}
              onClick={() => void download(selected)}
            >
              Download
            </Button>
          </div>
        </Modal>
      )}
      {remove && (
        <Modal
          isOpen
          onClose={() => {
            if (!busy) setRemove(null)
          }}
          title="Remove attachment?"
          size="sm"
          overlayClassName="z-[150]"
          lockBodyScroll={!nested}
        >
          <p className="text-sm">
            This removes the attachment from the client library. The underlying file is retained for
            recovery; it is no longer available through document downloads.
          </p>
          {actionError && (
            <p role="alert" className="mt-3 text-sm text-red-600">
              {actionError}
            </p>
          )}
          <div className="flex justify-end gap-2 mt-5">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => setRemove(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={busy}
              onClick={async () => {
                setBusy(true)
                setActionError(null)
                try {
                  const result = await removeClientDocumentAction(remove.id, patientId)
                  if (!result.success) {
                    setActionError(result.error)
                    return
                  }
                  setRemove(null)
                  setRefresh((v) => v + 1)
                } catch {
                  setActionError('Unable to confirm the change. Refresh documents before retrying.')
                } finally {
                  setBusy(false)
                }
              }}
            >
              Remove
            </Button>
          </div>
        </Modal>
      )}
    </section>
  )
}
