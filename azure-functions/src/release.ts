import { readFileSync } from 'node:fs'

/** The deployed package carries the checked-out release rather than the
 * workflow-dispatch head. Local smoke tests and older packages may lack it. */
export function readWorkerRelease(): string | null {
  let release: string | undefined
  try { release=readFileSync(new URL('./release-sha.txt',import.meta.url),'utf8').trim() }
  catch { release=process.env.WEBSITE_COMMIT_SHA?.trim() }
  return release && /^[0-9a-f]{40}$/i.test(release) ? release.toLowerCase() : null
}

export const workerRelease=readWorkerRelease()
