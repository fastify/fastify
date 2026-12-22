'use strict'

const assert = require('node:assert/strict')
const net = require('node:net')
const { Readable } = require('node:stream')
const { test } = require('node:test')
const v8 = require('node:v8')
const { runInNewContext } = require('node:vm')

// Bake V8's gc() into the process so the test can measure *retained* memory.
// The body reader's per-byte chunks become unreachable garbage as soon as they
// are coalesced, so we must force a collection before measuring to only account
// for live memory. Without this, the pre-GC heap would count the transient
// allocations regardless of whether they are still referenced.
v8.setFlagsFromString('--expose-gc')
const gc = runInNewContext('gc')

const Fastify = require('..')

// Serialize `data` as a chunked-transfer-encoding body made of one-byte chunks.
// Build the bytes as a Buffer: writing a string would UTF-8 re-encode any byte
// >= 0x80, corrupting the payload.
function chunkedBody (data) {
  const out = Buffer.allocUnsafe(data.length * 6)
  let offset = 0
  for (const byte of data) {
    out[offset++] = 0x31 // '1'
    out[offset++] = 0x0d // '\r'
    out[offset++] = 0x0a // '\n'
    out[offset++] = byte
    out[offset++] = 0x0d // '\r'
    out[offset++] = 0x0a // '\n'
  }
  return out
}

function retainedBytes () {
  gc()
  gc()
  const { heapUsed, external } = process.memoryUsage()
  return heapUsed + external
}

test('chunked body reassembled from one-byte chunks', async t => {
  const app = Fastify()
  app.post('/json', async req => ({ echoed: req.body.p }))
  // A custom parser that consumes the body as a Buffer.
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (req, body, done) => {
    done(null, body)
  })
  app.post('/buffer', (req, reply) => {
    reply.send({ length: req.body.length, payload: req.body.toString('utf8') })
  })
  await app.listen({ port: 0 })
  t.after(() => app.close())

  const port = app.server.address().port

  // Build a payload whose UTF-8 encoding spans chunk boundaries. '€' is 3 bytes,
  // '你好' is 3 bytes each, so splitting the encoded body byte-by-byte exercises
  // the path that must recombine multi-byte characters.
  const value = '€a你好b世界'
  const target = JSON.stringify({ p: value })

  function completeRequest (path) {
    return new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1')
      socket.on('error', reject)
      socket.on('data', chunks => {
        const res = chunks.toString('utf8')
        const marker = '\r\n\r\n'
        const idx = res.indexOf(marker)
        if (idx === -1) return
        resolve({
          status: parseInt(res.slice(9, idx), 10),
          body: res.slice(idx + marker.length)
        })
        socket.destroy()
      })
      socket.write(
        'POST ' + path + ' HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n'
      )
      const out = chunkedBody(Buffer.from(target))
      socket.write(out)
      socket.write('0\r\n\r\n')
    })
  }

  const res = await completeRequest('/json')
  assert.strictEqual(res.status, 200)
  assert.deepStrictEqual(JSON.parse(res.body), { echoed: value })

  const bufferBody = Buffer.alloc(3 * 1024, 0x61)
  const bufferRes = await new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1')
    socket.on('error', reject)
    socket.on('data', chunks => {
      const res = chunks.toString('utf8')
      const marker = '\r\n\r\n'
      const idx = res.indexOf(marker)
      if (idx === -1) return
      resolve({
        status: parseInt(res.slice(9, idx), 10),
        body: res.slice(idx + marker.length)
      })
      socket.destroy()
    })
    socket.write(
      'POST /buffer HTTP/1.1\r\nHost: x\r\nContent-Type: application/octet-stream\r\nTransfer-Encoding: chunked\r\n\r\n'
    )
    socket.write(chunkedBody(bufferBody))
    socket.write('0\r\n\r\n')
  })
  assert.strictEqual(bufferRes.status, 200)
  assert.deepStrictEqual(JSON.parse(bufferRes.body), {
    length: bufferBody.length,
    payload: bufferBody.toString('utf8')
  })
})

test('body reassembled from coalesced batches of one-byte chunks', async t => {
  // Node.js may deliver several chunks of a chunked request in a single 'data'
  // event, so the number of events seen by the body reader depends on the
  // runtime. A preParsing stream emits exactly one event per chunk.
  async function send (length) {
    const app = Fastify()
    t.after(() => app.close())

    const payload = JSON.stringify({ p: 'a'.repeat(length - 8) })
    assert.equal(payload.length, length)

    app.addHook('preParsing', async (request, reply, body) => {
      body.resume()
      return Readable.from(Array.from(Buffer.from(payload), byte => Buffer.from([byte])), { objectMode: false })
    })
    app.post('/json', async req => ({ length: req.body.p.length }))

    const res = await app.inject({
      method: 'POST',
      url: '/json',
      headers: { 'content-type': 'application/json' },
      body: payload
    })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.json(), { length: length - 8 })
  }

  // 256 chunks are coalesced into a single Buffer and nothing is left over
  // when the body ends.
  await send(256)
  // 300 chunks leave 44 of them pending after the first coalesced batch.
  await send(300)
})

test('many tiny chunks do not amplify retained memory', async t => {
  const app = Fastify()
  app.post('/e', async req => ({ ok: !!req.body }))
  await app.listen({ port: 0 })
  t.after(() => app.close())

  const port = app.server.address().port
  // Each body stays under the default 1 MiB bodyLimit.
  const body = Buffer.from(JSON.stringify({ p: 'a'.repeat(64 * 1024) }))
  const chunkedBodyBuffer = chunkedBody(body)
  const connections = 10

  // Exercise the route and let the heap settle so the baseline is stable and
  // every route/parser object has already been allocated.
  await new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(
        'POST /e HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}'
      )
    })
    socket.on('error', reject)
    socket.on('data', data => {
      if (data.toString('utf8').includes('200')) resolve()
    })
  })
  await new Promise(resolve => setTimeout(resolve, 100))
  const before = retainedBytes()

  const sockets = []
  for (let i = 0; i < connections; i++) {
    const socket = net.connect(port, '127.0.0.1')
    sockets.push(socket)
    socket.write(
      'POST /e HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n'
    )
    // Send the whole body as one-byte chunks and deliberately never send the
    // terminal 0-length chunk, so the body stays "pending" forever.
    socket.write(chunkedBodyBuffer)
  }

  // Give the server time to read and retain every chunk.
  await new Promise(resolve => setTimeout(resolve, 500))

  const after = retainedBytes()
  const delta = after - before
  const bodyBytes = body.length * connections

  for (const socket of sockets) socket.destroy()

  const amplification = delta / bodyBytes
  assert.ok(
    delta < bodyBytes * 10,
    'retained ' + delta + ' bytes for ' + bodyBytes + ' bytes of body data ' +
    '(amplification ' + amplification.toFixed(1) + 'x); the body reader must not ' +
    'retain ~1 Buffer per received chunk'
  )
})
