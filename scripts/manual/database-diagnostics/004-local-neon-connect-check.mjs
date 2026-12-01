// Operator-only network probe. No environment files, credentials, TLS, SQL or row reads.
import { lookup as systemLookup } from 'node:dns/promises'
import net from 'node:net'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const codes = new Set([
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
])
const safeCode = (error) => {
  try {
    const value = Object.getOwnPropertyDescriptor(error, 'code')?.value
    return codes.has(value) ? value : 'UNCLASSIFIED'
  } catch {
    return 'UNCLASSIFIED'
  }
}
class ProbeError extends Error {
  constructor(stage, code) {
    super('Connection inspection stopped.')
    this.stage = stage
    this.code = code
  }
}
const elapsed = (start) =>
  Math.max(0, Math.min(3600000, Math.round(performance.now() - start)))

function connectAddress(address, family) {
  return new Promise((resolveResult) => {
    const socket = new net.Socket(),
      started = performance.now()
    let finished = false
    const finish = (ok, code) => {
      if (finished) return
      finished = true
      socket.destroy()
      resolveResult({ ok, code, durationMs: elapsed(started) })
    }
    socket.once('connect', () => finish(true))
    socket.once('error', (error) => finish(false, safeCode(error)))
    socket.setTimeout(3000, () => finish(false, 'ETIMEDOUT'))
    try {
      socket.connect({ host: address, port: 5432, family })
    } catch (error) {
      finish(false, safeCode(error))
    }
  })
}

export async function inspectLocalNeonConnection(
  hostname,
  { lookup = systemLookup, connect = connectAddress } = {}
) {
  if (
    typeof hostname !== 'string' ||
    hostname.length > 253 ||
    !/^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$/i.test(hostname.trim())
  ) {
    throw new ProbeError('hostname-input', 'NEON_HOSTNAME_ONLY_REQUIRED')
  }
  const host = hostname.trim().toLowerCase(),
    started = performance.now()
  let timer, addresses
  try {
    addresses = await Promise.race([
      lookup(host, { all: true, verbatim: true }),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new ProbeError('dns-lookup', 'ETIMEDOUT')),
          5000
        )
      }),
    ])
  } catch (error) {
    throw new ProbeError('dns-lookup', safeCode(error))
  } finally {
    clearTimeout(timer)
  }
  const lookupMs = elapsed(started),
    seen = new Set(),
    counts = { 4: 0, 6: 0 },
    attempts = []
  for (const candidate of addresses) {
    const { address, family } = candidate
    if (
      ![4, 6].includes(family) ||
      typeof address !== 'string' ||
      seen.has(address) ||
      counts[family] >= 2
    )
      continue
    seen.add(address)
    counts[family]++
    try {
      const result = await connect(address, family)
      attempts.push({
        family: family === 4 ? 'IPv4' : 'IPv6',
        ok: result.ok === true,
        durationMs: Math.max(
          0,
          Math.min(3600000, Math.round(Number(result.durationMs) || 0))
        ),
        ...(result.ok === true
          ? {}
          : { code: codes.has(result.code) ? result.code : 'UNCLASSIFIED' }),
      })
    } catch (error) {
      attempts.push({
        family: family === 4 ? 'IPv4' : 'IPv6',
        ok: false,
        code: safeCode(error),
      })
    }
  }
  return {
    status: 'inspected',
    mode: 'local-network-only',
    credentialsUsed: false,
    sqlExecuted: false,
    observedUtc: new Date().toISOString(),
    nodeVersion: process.versions.node,
    poolerHostname: host.split('.')[0].endsWith('-pooler'),
    autoSelectFamily: net.getDefaultAutoSelectFamily?.() ?? null,
    dnsLookupMs: lookupMs,
    dnsAddresses: {
      IPv4: addresses.filter((a) => a.family === 4).length,
      IPv6: addresses.filter((a) => a.family === 6).length,
    },
    attempts,
    tcpReachable: attempts.some((a) => a.ok),
    tlsAndDatabaseNotTested: true,
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const input = createInterface({
    input: process.stdin,
    output: process.stdout,
  })
  try {
    const hostname = await input.question(
      'Local Development Neon hostname only (no URL or password): '
    )
    console.log(JSON.stringify(await inspectLocalNeonConnection(hostname)))
  } catch (error) {
    console.log(
      JSON.stringify({
        status: 'stopped',
        stage: error instanceof ProbeError ? error.stage : 'network-inspection',
        code: error instanceof ProbeError ? error.code : safeCode(error),
        credentialsUsed: false,
        sqlExecuted: false,
      })
    )
    process.exitCode = 1
  } finally {
    input.close()
  }
}
