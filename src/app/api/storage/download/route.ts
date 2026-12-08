import { withUserContext } from '@/db'
import { getSession } from '@/lib/auth'
import { attachmentContentDisposition } from '@/lib/download-filename'
import {
  auditStoredObjectAccess,
  authorizeStoredObject,
  authorizeClientDocument,
} from '@/lib/storage/authorization'
import { downloadFile, getFileMetadata } from '@/lib/storage/client'
import { STORAGE_DOWNLOAD_MAX_BYTES } from '@/lib/storage/contracts'
import { reportReadFailure, isMissingStorageRelationError } from '@/lib/storage/diagnostics'
import { CLIENT_DOCUMENT_DATABASE_UPDATE_MESSAGE } from '@/lib/client-documents'

export const runtime = 'nodejs'

async function handleRequest(request: Request, metadataOnly: boolean) {
  let stage: Parameters<typeof reportReadFailure>[0] = 'source-session'
  try {
    const session = await getSession()
    if (!session) return Response.json({ error: 'Unauthorized' }, { status: 401 })

    const { searchParams } = new URL(request.url)
    let bucket = searchParams.get('bucket') ?? ''
    let path = searchParams.get('path') ?? ''
    const documentId = searchParams.get('documentId')

    if (!documentId && (!bucket || !path)) {
      return Response.json({ error: 'Invalid request' }, { status: 400 })
    }

    const context = [
      session.user.id,
      session.profile?.role ?? '',
      session.profile?.agency_id ?? null,
    ] as const
    stage = 'record-authorization'
    const object = await withUserContext(...context, () =>
      documentId ? authorizeClientDocument(documentId) : authorizeStoredObject(bucket, path)
    )
    if (!object) {
      // No foreign resource is disclosed. Keep identifier-only evidence in the actor's scope.
      const validDocumentId =
        documentId &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(documentId)
      stage = 'read-audit'
      await withUserContext(...context, () =>
        auditStoredObjectAccess(
          session.user.id,
          {
            agencyId: session.profile?.agency_id ?? null,
            recordId: validDocumentId ? documentId : session.user.id,
            tableName: validDocumentId ? 'client_document_files' : 'user_profiles',
          },
          'ACCESS_DENIED'
        )
      )
      return Response.json({ error: 'Document not found' }, { status: 404 })
    }
    if ('bucket' in object && 'path' in object) {
      bucket = String(object.bucket)
      path = String(object.path)
    }

    stage = metadataOnly ? 'blob-properties' : 'blob-download'
    const file = metadataOnly
      ? await getFileMetadata(bucket, path, STORAGE_DOWNLOAD_MAX_BYTES).then(
          (metadata) => metadata && { ...metadata, stream: null }
        )
      : await downloadFile(bucket, path, STORAGE_DOWNLOAD_MAX_BYTES)
    if (!file) return Response.json({ error: 'Unable to download document' }, { status: 503 })

    stage = 'read-audit'
    await withUserContext(...context, () =>
      auditStoredObjectAccess(session.user.id, object, metadataOnly ? 'METADATA' : 'DOWNLOAD')
    )

    return new Response(file.stream, {
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Disposition': attachmentContentDisposition(object.downloadFileName ?? 'document'),
        'Content-Length': String(file.contentLength),
        'Content-Type': file.contentType ?? 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    reportReadFailure(stage, error)
    if (isMissingStorageRelationError(error)) {
      return Response.json({ error: CLIENT_DOCUMENT_DATABASE_UPDATE_MESSAGE }, { status: 503 })
    }
    return Response.json({ error: 'Unable to download document' }, { status: 500 })
  }
}

export async function GET(request: Request) {
  return handleRequest(request, false)
}

export async function HEAD(request: Request) {
  const response = await handleRequest(request, true)
  return new Response(null, { status: response.status, headers: response.headers })
}
