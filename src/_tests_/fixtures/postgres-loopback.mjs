// Synthetic PostgreSQL wire bridge. Never consumes environment URLs or credentials.
import { createServer } from 'node:net'
import { PGlite } from '@electric-sql/pglite'
import postgres from 'postgres'

export async function createPostgresLoopback({ fetchTypes = true } = {}) {
  const db = new PGlite()
  await db.waitReady
  const sockets = new Set()
  const faults = []
  function message(type, payload) {
    const header = Buffer.alloc(5)
    header.write(type)
    header.writeInt32BE(payload.length + 4, 1)
    return Buffer.concat([header, payload])
  }
  function startupReply() {
    const integer = n => { const data = Buffer.alloc(4); data.writeInt32BE(n); return data }
    return Buffer.concat([
      message('R', integer(0)),
      ...[['server_version', '17.0'], ['client_encoding', 'UTF8'], ['standard_conforming_strings', 'on']]
        .map(([key, value]) => message('S', Buffer.from(`${key}\0${value}\0`))),
      message('K', Buffer.concat([integer(123), integer(456)])),
      message('Z', Buffer.from('I')),
    ])
  }
  const server = createServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    let buffer = Buffer.alloc(0), started = false, queue = Promise.resolve()
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk])
      while (buffer.length >= (started ? 5 : 4)) {
        const length = started ? buffer.readInt32BE(1) + 1 : buffer.readInt32BE(0)
        if (buffer.length < length) break
        const packet = buffer.subarray(0, length)
        buffer = buffer.subarray(length)
        if (!started) { started = true; socket.write(startupReply()); continue }
        if (packet[0] === 88) { socket.end(); continue }
        queue = queue.then(async () => { socket.write(await db.execProtocolRaw(packet)) })
          .catch(error => { faults.push(error); socket.destroy() })
      }
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const client = postgres({
    host: '127.0.0.1', port: server.address().port, user: 'synthetic', database: 'synthetic',
    ssl: false, max: 1, prepare: false, fetch_types: fetchTypes, connect_timeout: 5, onnotice: () => {},
  })
  return {
    db, client, faults,
    async close() {
      await client.end({ timeout: 1 })
      for (const socket of sockets) socket.destroy()
      await new Promise(resolve => server.close(resolve))
      await db.close()
    },
  }
}
