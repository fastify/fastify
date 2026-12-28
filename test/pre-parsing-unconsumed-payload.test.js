'use strict'

const net = require('node:net')
const zlib = require('node:zlib')
const { PassThrough } = require('node:stream')
const { test } = require('node:test')
const Fastify = require('..')

// The decompression hook from test/body-limit.test.js, guarded by a
// Content-Encoding check so ordinary requests pass through. This is what a real
// application that decompresses request bodies in preParsing looks like.
// The hook follows the pattern Fastify ships in its tests and does not add its
// own 'error' listener.
async function addGunzipHook (app) {
  app.addHook('preParsing', async (request, reply, payload) => {
    if (request.headers['content-encoding'] !== 'gzip') return payload
    const unzip = zlib.createGunzip()
    Object.defineProperty(unzip, 'receivedEncodedLength', {
      get () { return unzip.bytesWritten }
    })
    payload.pipe(unzip)
    return unzip
  })
}

// A second hook that wraps the stream of the previous one. It forwards
// receivedEncodedLength so the body length check still sees the encoded size.
function addPassThroughHook (app) {
  app.addHook('preParsing', async (request, reply, payload) => {
    const stream = new PassThrough()
    Object.defineProperty(stream, 'receivedEncodedLength', {
      get () { return payload.receivedEncodedLength }
    })
    payload.pipe(stream)
    return stream
  })
}

async function buildApp (opts) {
  const app = Fastify(opts)
  await addGunzipHook(app)
  app.post('/', async (request) => ({ body: request.body }))
  app.get('/ok', async () => ({ ok: true }))
  return app
}

// Builds a Buffer from a mix of strings and Buffers so binary request bodies
// are not corrupted by string encoding.
function buildBuffer (parts) {
  if (!Array.isArray(parts)) parts = [parts]
  return Buffer.concat(parts.map(p => Buffer.isBuffer(p) ? p : Buffer.from(p)))
}

// Sends a raw HTTP request over a real socket and resolves with the full raw
// response once the connection ends.
function rawRequest (port, parts) {
  const payload = buildBuffer(parts)
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ port }, () => {
      socket.write(payload)
    })
    let data = ''
    socket.on('data', chunk => { data += chunk.toString() })
    socket.on('error', err => {
      if (data) resolve(data)
      else reject(err)
    })
    socket.on('close', () => resolve(data))
  })
}

function statusOf (raw) {
  const first = raw.split('\r\n')[0]
  const m = first.match(/(\d{3})/)
  return m ? Number(m[1]) : undefined
}

// Sends the attack, then verifies the process is still alive by issuing a
// follow-up request after a short delay (to let a pending stream error fire).
async function attack (t, app, attackParts) {
  await app.listen({ port: 0, host: '127.0.0.1' })
  const port = app.server.address().port
  const response = await rawRequest(port, attackParts)
  // Give any stream error a chance to surface: on vulnerable versions an
  // unhandled 'error' terminates the process here.
  await new Promise(resolve => setTimeout(resolve, 50))
  const followUp = await rawRequest(port, 'GET /ok HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n')
  const stillAlive = statusOf(followUp) === 200
  await app.close()
  return { status: statusOf(response), stillAlive }
}

test('preParsing stream is released when the decoded body exceeds the body limit', async t => {
  const app = await buildApp({ bodyLimit: 1024 })
  t.after(() => app.close())
  // A gzip stream that inflates past the limit and ends with a corrupt trailer.
  const gz = zlib.gzipSync(JSON.stringify({ a: 'x'.repeat(200000) }))
  const body = Buffer.concat([gz.subarray(0, gz.length - 8), Buffer.alloc(64, 0x41)])
  const head = 'POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/json\r\n' +
    `Content-Encoding: gzip\r\nContent-Length: ${body.length}\r\n\r\n`
  const { status, stillAlive } = await attack(t, app, [head, body])
  t.assert.strictEqual(status, 413, 'should answer 413')
  t.assert.strictEqual(stillAlive, true, 'the process must not crash')
})

test('preParsing stream is released when Content-Length exceeds the body limit', async t => {
  const app = await buildApp({ bodyLimit: 1024 })
  t.after(() => app.close())
  const raw = 'POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/json\r\n' +
    'Content-Encoding: gzip\r\nContent-Length: 200000\r\n\r\n' + 'A'.repeat(1024)
  const { status, stillAlive } = await attack(t, app, raw)
  t.assert.strictEqual(status, 413, 'should answer 413')
  t.assert.strictEqual(stillAlive, true, 'the process must not crash')
})

test('preParsing stream is released when no content-type parser matches', async t => {
  const app = await buildApp({ bodyLimit: 1024 })
  t.after(() => app.close())
  const raw = 'POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/xml\r\n' +
    'Content-Encoding: gzip\r\nContent-Length: 200\r\n\r\n' + 'A'.repeat(200)
  const { status, stillAlive } = await attack(t, app, raw)
  t.assert.strictEqual(status, 415, 'should answer 415')
  t.assert.strictEqual(stillAlive, true, 'the process must not crash')
})

test('preParsing stream is released for an unknown URL with no parser', async t => {
  const app = await buildApp({ bodyLimit: 1024 })
  t.after(() => app.close())
  const raw = 'POST /does-not-exist HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/xml\r\n' +
    'Content-Encoding: gzip\r\nContent-Length: 200\r\n\r\n' + 'A'.repeat(200)
  const { status, stillAlive } = await attack(t, app, raw)
  t.assert.strictEqual(status, 404, 'should answer 404')
  t.assert.strictEqual(stillAlive, true, 'the process must not crash')
})

test('preParsing stream is released for an invalid Content-Type', async t => {
  const app = await buildApp({ bodyLimit: 1024 })
  t.after(() => app.close())
  const raw = 'POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: invalid\r\n' +
    'Content-Encoding: gzip\r\nContent-Length: 10\r\n\r\n' + 'A'.repeat(10)
  const { status, stillAlive } = await attack(t, app, raw)
  t.assert.strictEqual(status, 415, 'should answer 415')
  t.assert.strictEqual(stillAlive, true, 'the process must not crash')
})

test('preParsing stream is released for a bodyless method without a body', async t => {
  const app = await buildApp({ bodyLimit: 1024 })
  t.after(() => app.close())
  const raw = 'GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Encoding: gzip\r\n\r\n'
  const { status, stillAlive } = await attack(t, app, raw)
  t.assert.strictEqual(status, 404, 'should answer 404 for an unknown URL')
  t.assert.strictEqual(stillAlive, true, 'the process must not crash')
})

test('preParsing stream is released for a bodyless method with a body', async t => {
  const app = await buildApp({ bodyLimit: 1024 })
  t.after(() => app.close())
  const raw = 'GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Encoding: gzip\r\nContent-Length: 10\r\n\r\n' +
    'A'.repeat(10)
  const { status, stillAlive } = await attack(t, app, raw)
  t.assert.strictEqual(status, 404, 'should answer 404 for an unknown URL')
  t.assert.strictEqual(stillAlive, true, 'the process must not crash')
})

test('preParsing stream is released for an empty body without a Content-Type', async t => {
  const app = await buildApp({ bodyLimit: 1024 })
  t.after(() => app.close())
  const raw = 'POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Encoding: gzip\r\n\r\n'
  const { status, stillAlive } = await attack(t, app, raw)
  t.assert.strictEqual(status, 200, 'should answer 200')
  t.assert.strictEqual(stillAlive, true, 'the process must not crash')
})

test('preParsing stream is released when a later preParsing hook fails', async t => {
  const app = Fastify({ bodyLimit: 1024 })
  await addGunzipHook(app)
  // Fail only once so the liveness check (follow-up GET /ok) succeeds.
  let failedOnce = false
  app.addHook('preParsing', async () => {
    if (failedOnce) return
    failedOnce = true
    throw new Error('boom')
  })
  app.post('/', async (request) => ({ body: request.body }))
  app.get('/ok', async () => ({ ok: true }))
  t.after(() => app.close())
  const raw = 'POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/json\r\n' +
    'Content-Encoding: gzip\r\nContent-Length: 10\r\n\r\n' + 'A'.repeat(10)
  const { status, stillAlive } = await attack(t, app, raw)
  t.assert.strictEqual(status, 500, 'should answer 500')
  t.assert.strictEqual(stillAlive, true, 'the process must not crash')
})

test('the next request on a keep-alive connection is answered after a preParsing stream is discarded', async t => {
  const app = await buildApp({ bodyLimit: 1024 })
  t.after(() => app.close())
  await app.listen({ port: 0, host: '127.0.0.1' })
  const port = app.server.address().port
  // The invalid Content-Type path rejects before reading the body, so the raw
  // request still holds the unread gzip body. The stream must be released and
  // the raw request drained so the following request on the same keep-alive
  // connection is answered normally.
  const attack = 'POST / HTTP/1.1\r\nHost: x\r\nContent-Type: invalid\r\n' +
    'Content-Encoding: gzip\r\nContent-Length: 200\r\n\r\n' + 'A'.repeat(200)
  const second = 'GET /ok HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'
  const response = await rawRequest(port, [attack, second])
  const statuses = response.split('HTTP/1.1 ').slice(1).map(s => s.split(' ')[0])
  t.assert.strictEqual(statuses[0], '415', 'first request answers 415')
  t.assert.strictEqual(statuses[1], '200', 'the next request on the same connection is answered')
})

test('preParsing stream is released when the body media type is not allowed by the route schema', async t => {
  const app = Fastify({ bodyLimit: 1024 })
  await addGunzipHook(app)
  app.post('/', {
    schema: { body: { content: { 'application/json': { schema: { type: 'object' } } } } }
  }, async (request) => ({ body: request.body }))
  app.get('/ok', async () => ({ ok: true }))
  t.after(() => app.close())
  // The body's media type is not in `schema.body.content`, so it is rejected
  // before parsing; a `preParsing` stream must be released, not abandoned.
  const raw = 'POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/xml\r\n' +
    'Content-Encoding: gzip\r\nContent-Length: 200\r\n\r\n' + 'A'.repeat(200)
  const { status, stillAlive } = await attack(t, app, raw)
  t.assert.strictEqual(status, 415, 'should answer 415')
  t.assert.strictEqual(stillAlive, true, 'the process must not crash')
})

test('preParsing stream is released when a body with no Content-Type cannot match the route schema', async t => {
  const app = Fastify({ bodyLimit: 1024 })
  await addGunzipHook(app)
  app.post('/', {
    schema: { body: { content: { 'application/json': { schema: { type: 'object' } } } } }
  }, async (request) => ({ body: request.body }))
  app.get('/ok', async () => ({ ok: true }))
  t.after(() => app.close())
  // A body without a Content-Type cannot match the `content` map, so it is
  // rejected before parsing; a `preParsing` stream must be released.
  const raw = 'POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n' +
    'Content-Encoding: gzip\r\nContent-Length: 200\r\n\r\n' + 'A'.repeat(200)
  const { status, stillAlive } = await attack(t, app, raw)
  t.assert.strictEqual(status, 415, 'should answer 415')
  t.assert.strictEqual(stillAlive, true, 'the process must not crash')
})

test('a preParsing stream within the body limit is still read', async t => {
  const app = await buildApp({ bodyLimit: 1024 })
  t.after(() => app.close())
  await app.listen({ port: 0, host: '127.0.0.1' })
  const port = app.server.address().port
  const gzBody = zlib.gzipSync(JSON.stringify({ b: 'x'.repeat(10) }))
  const head = 'POST / HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n' +
    `Content-Encoding: gzip\r\nContent-Length: ${gzBody.length}\r\n\r\n`
  const response = await rawRequest(port, [head, gzBody,
    'GET /ok HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'])
  t.assert.strictEqual(statusOf(response), 200, 'should answer 200')
  t.assert.match(response, /"body":\{"b":"x{10}"\}/, 'the decoded body must be read from the hook stream')
  await app.close()
})

test('preParsing stream is released when a later preParsing hook sends the reply', async t => {
  const app = Fastify({ bodyLimit: 1024 })
  await addGunzipHook(app)
  // Reply only once so the liveness check (follow-up GET /ok) succeeds.
  let repliedOnce = false
  app.addHook('preParsing', async (request, reply) => {
    if (repliedOnce) return
    repliedOnce = true
    return reply.code(401).send({ error: 'unauthorized' })
  })
  app.post('/', async (request) => ({ body: request.body }))
  app.get('/ok', async () => ({ ok: true }))
  t.after(() => app.close())
  const raw = 'POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/json\r\n' +
    'Content-Encoding: gzip\r\nContent-Length: 200\r\n\r\n' + 'A'.repeat(200)
  const { status, stillAlive } = await attack(t, app, raw)
  t.assert.strictEqual(status, 401, 'should answer 401')
  t.assert.strictEqual(stillAlive, true, 'the process must not crash')
})

test('preParsing stream is released when a later callback-style preParsing hook sends the reply', async t => {
  const app = Fastify({ bodyLimit: 1024 })
  await addGunzipHook(app)
  let repliedOnce = false
  app.addHook('preParsing', (request, reply, payload, done) => {
    if (repliedOnce) return done(null, payload)
    repliedOnce = true
    reply.code(401).send({ error: 'unauthorized' })
    done(null, payload)
  })
  app.post('/', async (request) => ({ body: request.body }))
  app.get('/ok', async () => ({ ok: true }))
  t.after(() => app.close())
  const raw = 'POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/json\r\n' +
    'Content-Encoding: gzip\r\nContent-Length: 200\r\n\r\n' + 'A'.repeat(200)
  const { status, stillAlive } = await attack(t, app, raw)
  t.assert.strictEqual(status, 401, 'should answer 401')
  t.assert.strictEqual(stillAlive, true, 'the process must not crash')
})

test('preParsing stream is released when a custom content-type parser fails without reading it', async t => {
  const app = Fastify({ bodyLimit: 1024 })
  await addGunzipHook(app)
  app.addContentTypeParser('application/x-custom', (request, payload, done) => {
    const err = new Error('rejected by the parser')
    err.statusCode = 400
    done(err)
  })
  app.post('/', async (request) => ({ body: request.body }))
  app.get('/ok', async () => ({ ok: true }))
  t.after(() => app.close())
  const raw = 'POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/x-custom\r\n' +
    'Content-Encoding: gzip\r\nContent-Length: 200\r\n\r\n' + 'A'.repeat(200)
  const { status, stillAlive } = await attack(t, app, raw)
  t.assert.strictEqual(status, 400, 'should answer 400')
  t.assert.strictEqual(stillAlive, true, 'the process must not crash')
})

test('preParsing stream is not released when a later preParsing hook hijacks the reply', async t => {
  const app = Fastify({ bodyLimit: 1024 })
  await addGunzipHook(app)
  // The hook takes over the response and keeps reading the decompressed body:
  // the stream belongs to the application from now on and must stay usable.
  app.addHook('preParsing', async (request, reply, payload) => {
    reply.hijack()
    const chunks = []
    payload.on('data', chunk => chunks.push(chunk))
    payload.on('end', () => {
      reply.raw.writeHead(200, { 'content-type': 'text/plain', connection: 'close' })
      reply.raw.end(`hijacked: ${Buffer.concat(chunks).toString()}`)
    })
    return payload
  })
  app.post('/', async (request) => ({ body: request.body }))
  t.after(() => app.close())
  await app.listen({ port: 0, host: '127.0.0.1' })
  const gzBody = zlib.gzipSync('hello world')
  const head = 'POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: text/plain\r\n' +
    `Content-Encoding: gzip\r\nContent-Length: ${gzBody.length}\r\n\r\n`
  const response = await rawRequest(app.server.address().port, [head, gzBody])
  t.assert.strictEqual(statusOf(response), 200, 'should answer 200')
  t.assert.match(response, /hijacked: hello world/, 'the hijacking hook must still read the decoded body')
})

test('every stream of a chain of preParsing hooks is released', async t => {
  const app = Fastify({ bodyLimit: 1024 })
  await addGunzipHook(app)
  // Two more hooks wrap the gunzip stream. Releasing only the last stream
  // would leave the gunzip stream fed by the request with no error listener.
  addPassThroughHook(app)
  addPassThroughHook(app)
  app.post('/', async (request) => ({ body: request.body }))
  app.get('/ok', async () => ({ ok: true }))
  t.after(() => app.close())
  const raw = 'POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/xml\r\n' +
    'Content-Encoding: gzip\r\nContent-Length: 200\r\n\r\n' + 'A'.repeat(200)
  const { status, stillAlive } = await attack(t, app, raw)
  t.assert.strictEqual(status, 415, 'should answer 415')
  t.assert.strictEqual(stillAlive, true, 'the process must not crash')
})

test('a chain of preParsing hooks within the body limit is still read', async t => {
  const app = Fastify({ bodyLimit: 1024 })
  await addGunzipHook(app)
  addPassThroughHook(app)
  app.post('/', async (request) => ({ body: request.body }))
  t.after(() => app.close())
  await app.listen({ port: 0, host: '127.0.0.1' })
  const gzBody = zlib.gzipSync(JSON.stringify({ b: 'x'.repeat(10) }))
  const head = 'POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/json\r\n' +
    `Content-Encoding: gzip\r\nContent-Length: ${gzBody.length}\r\n\r\n`
  const response = await rawRequest(app.server.address().port, [head, gzBody])
  t.assert.strictEqual(statusOf(response), 200, 'should answer 200')
  t.assert.match(response, /"body":\{"b":"x{10}"\}/, 'the decoded body must be read through the whole chain')
})
