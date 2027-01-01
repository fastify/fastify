'use strict'

const { test } = require('node:test')
const { request: httpRequest } = require('node:http')
const net = require('node:net')
const http2 = require('node:http2')
const { EventEmitter, once } = require('node:events')
const { setImmediate: immediate, setTimeout: sleep } = require('node:timers/promises')
const Fastify = require('..')
const { PassThrough, Readable } = require('node:stream')
const { kTimeoutTimer, kOnAbort, kRequestSignal } = require('../lib/symbols')
const { setupRequestSignal } = require('../lib/request-signal')

// --- Option validation ---

test('server-level handlerTimeout defaults to 0 in initialConfig', t => {
  t.plan(1)
  const fastify = Fastify()
  t.assert.strictEqual(fastify.initialConfig.handlerTimeout, 0)
})

test('server-level handlerTimeout: 5000 is accepted and exposed in initialConfig', t => {
  t.plan(1)
  const fastify = Fastify({ handlerTimeout: 5000 })
  t.assert.strictEqual(fastify.initialConfig.handlerTimeout, 5000)
})

test('route-level handlerTimeout rejects invalid values', async t => {
  const fastify = Fastify()

  t.assert.throws(() => {
    fastify.get('/a', { handlerTimeout: 'fast' }, async () => 'ok')
  }, { code: 'FST_ERR_ROUTE_HANDLER_TIMEOUT_OPTION_NOT_INT' })

  t.assert.throws(() => {
    fastify.get('/b', { handlerTimeout: -1 }, async () => 'ok')
  }, { code: 'FST_ERR_ROUTE_HANDLER_TIMEOUT_OPTION_NOT_INT' })

  t.assert.throws(() => {
    fastify.get('/c', { handlerTimeout: 1.5 }, async () => 'ok')
  }, { code: 'FST_ERR_ROUTE_HANDLER_TIMEOUT_OPTION_NOT_INT' })

  t.assert.throws(() => {
    fastify.get('/d', { handlerTimeout: 0 }, async () => 'ok')
  }, { code: 'FST_ERR_ROUTE_HANDLER_TIMEOUT_OPTION_NOT_INT' })
})

test('route-level handlerTimeout rejects values above the Node.js timer limit', async t => {
  const fastify = Fastify()

  t.assert.throws(() => {
    fastify.get('/too-long', { handlerTimeout: 2147483648 }, async () => 'ok')
  }, { code: 'FST_ERR_ROUTE_HANDLER_TIMEOUT_OPTION_NOT_INT' })

  fastify.get('/longest', { handlerTimeout: 2147483647 }, async () => 'ok')
  await fastify.ready()
  t.assert.strictEqual(fastify.hasRoute({ method: 'GET', url: '/longest' }), true)
})

test('server-level handlerTimeout rejects values above the Node.js timer limit', t => {
  t.plan(2)
  t.assert.throws(() => Fastify({ handlerTimeout: 2147483648 }), { code: 'FST_ERR_INIT_OPTS_INVALID' })
  t.assert.strictEqual(Fastify({ handlerTimeout: 2147483647 }).initialConfig.handlerTimeout, 2147483647)
})

// --- Lazy signal without handlerTimeout ---

test('when handlerTimeout is 0 (default), request.signal is lazily created', async t => {
  t.plan(3)
  const fastify = Fastify()

  fastify.get('/', async (request) => {
    const signal = request.signal
    t.assert.ok(signal instanceof AbortSignal)
    t.assert.strictEqual(signal.aborted, false)
    return { ok: true }
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 200)
})

test('client disconnect aborts lazily created signal (no handlerTimeout)', async t => {
  t.plan(1)

  const fastify = Fastify()
  let signalAborted = false

  fastify.get('/', async (request) => {
    await new Promise((resolve) => {
      request.signal.addEventListener('abort', () => {
        signalAborted = true
        resolve()
      })
    })
    return 'should not reach'
  })

  await fastify.listen({ port: 0 })
  t.after(() => fastify.close())

  const address = fastify.server.address()
  await new Promise((resolve) => {
    const client = net.connect(address.port, () => {
      client.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n')
      setTimeout(() => {
        client.destroy()
        setTimeout(resolve, 100)
      }, 50)
    })
  })

  t.assert.strictEqual(signalAborted, true)
})

// --- Basic timeout behavior ---

test('lazy request.signal aborts on disconnect during a POST response', { timeout: 3000 }, async t => {
  t.plan(5)

  const fastify = Fastify()
  const stream = new PassThrough()
  const responseClosed = Promise.withResolvers()
  let capturedRequest

  fastify.post('/', async (request, reply) => {
    capturedRequest = request
    const signal = request.signal
    t.assert.strictEqual(request.raw.complete, true)
    t.assert.strictEqual(signal.aborted, false)
    reply.raw.once('close', responseClosed.resolve)
    stream.write('ready\n')
    return reply.send(stream)
  })

  const address = await fastify.listen({ port: 0, host: '127.0.0.1' })
  const client = httpRequest(address, {
    method: 'POST',
    headers: { 'content-type': 'application/json' }
  }, response => {
    response.once('data', () => client.destroy())
  })
  client.on('error', () => {})
  t.after(async () => {
    client.destroy()
    stream.destroy()
    fastify.server.closeAllConnections()
    await fastify.close()
  })
  client.end('{}')

  await responseClosed.promise

  t.assert.strictEqual(capturedRequest.raw.aborted, false)
  t.assert.strictEqual(capturedRequest.signal.aborted, true)
  t.assert.strictEqual(capturedRequest[kOnAbort], null)
})

test('HTTP/2 stream reset aborts the signal independently of request.raw.aborted', t => {
  const request = { raw: new EventEmitter() }
  const response = new EventEmitter()
  response.stream = { closed: false }
  response.writableEnded = false
  response.writableFinished = false

  const active = new AbortController()
  setupRequestSignal(request, response, active)

  // HTTP/2 can report a finished write on reset even though end() was never called.
  response.writableFinished = true
  response.stream.closed = true
  response.emit('close')
  t.assert.strictEqual(active.signal.aborted, true)

  const late = new AbortController()
  setupRequestSignal({ raw: new EventEmitter() }, response, late)
  t.assert.strictEqual(late.signal.aborted, true)
})

for (const { name, reset, late, config } of [
  { name: 'aborts on stream reset', reset: true, late: false },
  { name: 'aborts on stream reset with an onResponse hook', reset: true, late: false, config: 'onResponse' },
  { name: 'aborts on stream reset with handlerTimeout', reset: true, late: false, config: 'handlerTimeout' },
  { name: 'is aborted on first access after stream reset', reset: true, late: true },
  { name: 'stays active on success', reset: false, late: false },
  { name: 'stays active on first access after success', reset: false, late: true }
]) {
  test(`HTTP/2 POST request.signal ${name}`, { timeout: 3000 }, async t => {
    const fastify = Fastify({ http2: true, handlerTimeout: config === 'handlerTimeout' ? 5000 : 0 })
    if (config === 'onResponse') fastify.addHook('onResponse', async () => {})
    const stream = new PassThrough()
    const responseClosed = Promise.withResolvers()
    let capturedRequest
    let capturedReply
    let signal
    let timer

    fastify.post('/', (request, reply) => {
      capturedRequest = request
      capturedReply = reply
      if (config) {
        // Isolate response cleanup when HTTP/2 emits finish before close.
        Object.defineProperty(request.raw, 'aborted', { get: () => false })
        timer = request[kTimeoutTimer]
      }
      if (!late) {
        signal = request.signal
        t.assert.strictEqual(signal.aborted, false)
      }
      reply.raw.once('close', responseClosed.resolve)
      stream.write('ready')
      reply.send(stream)
    })

    const address = await fastify.listen({ port: 0, host: '127.0.0.1' })
    const client = http2.connect(address)
    t.after(async () => {
      client.destroy()
      stream.destroy()
      await fastify.close()
    })

    const req = client.request({ ':method': 'POST', 'content-type': 'application/json' })
    req.end('{}')
    // Wait for the response to start so the reset cannot interrupt the upload.
    const [chunk] = await once(req, 'data')
    t.assert.strictEqual(chunk.toString(), 'ready')
    if (reset) {
      req.close(http2.constants.NGHTTP2_CANCEL)
    } else {
      stream.end()
      await once(req, 'end')
    }

    await responseClosed.promise
    const requestListeners = capturedRequest.raw.listenerCount('close')
    const responseListeners = capturedReply.raw.listenerCount('close')
    if (late) {
      t.assert.strictEqual(capturedRequest[kRequestSignal], undefined)
      signal = capturedRequest.signal
    }
    t.assert.strictEqual(signal.aborted, reset)
    if (config === 'handlerTimeout') t.assert.strictEqual(capturedRequest[kTimeoutTimer], timer)
    t.assert.strictEqual(capturedRequest[kOnAbort], null)
    t.assert.strictEqual(capturedRequest.raw.listenerCount('close'), requestListeners)
    t.assert.strictEqual(capturedReply.raw.listenerCount('close'), responseListeners)
  })
}

test('lazy request.signal aborts when the closed request was aborted', async t => {
  const fastify = Fastify()
  let capturedSignal

  fastify.get('/', async request => {
    capturedSignal = request.signal
    request.raw.aborted = true
    request.raw.emit('close')
    return 'ok'
  })

  const response = await fastify.inject('/')
  t.assert.strictEqual(response.statusCode, 200)
  t.assert.strictEqual(capturedSignal.aborted, true)
})

test('lazy request.signal ignores a completed request close while the response is streaming', { timeout: 3000 }, async t => {
  t.plan(2)

  const fastify = Fastify()
  const stream = new PassThrough()
  const requestClosed = Promise.withResolvers()
  let capturedRequest
  let capturedSignal

  fastify.post('/', async (request, reply) => {
    capturedRequest = request
    capturedSignal = request.signal
    request.raw.once('close', requestClosed.resolve)
    stream.write('ready\n')
    return reply.send(stream)
  })

  const address = await fastify.listen({ port: 0, host: '127.0.0.1' })
  t.after(async () => {
    stream.destroy()
    fastify.server.closeAllConnections()
    await fastify.close()
  })

  const responsePromise = fetch(address, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}'
  }).then(response => response.text())

  await requestClosed.promise
  t.assert.strictEqual(capturedRequest.raw.aborted, false)
  t.assert.strictEqual(capturedSignal.aborted, false)
  stream.end('done')
  await responsePromise
})

test('lazy request.signal cleans up after a successful POST response', async t => {
  t.plan(5)

  const fastify = Fastify()
  const responseClosed = Promise.withResolvers()
  let capturedRequest
  let capturedReply
  let requestCloseListeners
  let responseCloseListeners

  fastify.post('/', async (request, reply) => {
    capturedRequest = request
    capturedReply = reply
    requestCloseListeners = request.raw.listenerCount('close')
    responseCloseListeners = reply.raw.listenerCount('close')
    t.assert.strictEqual(request.signal.aborted, false)
    reply.raw.once('close', responseClosed.resolve)
    return 'ok'
  })

  const address = await fastify.listen({ port: 0, host: '127.0.0.1' })
  t.after(() => fastify.close())
  const response = await fetch(address, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}'
  })
  await response.text()
  await responseClosed.promise

  t.assert.strictEqual(capturedRequest.signal.aborted, false)
  t.assert.strictEqual(capturedRequest[kOnAbort], null)
  t.assert.strictEqual(capturedRequest.raw.listenerCount('close'), requestCloseListeners)
  t.assert.strictEqual(capturedReply.raw.listenerCount('close'), responseCloseListeners)
})

test('hijacking removes lazy request.signal listeners', async t => {
  t.plan(6)

  const fastify = Fastify()
  t.after(() => fastify.close())
  fastify.get('/', async (request, reply) => {
    const requestCloseListeners = request.raw.listenerCount('close')
    const responseCloseListeners = reply.raw.listenerCount('close')
    const signal = request.signal
    t.assert.strictEqual(request.raw.listenerCount('close'), requestCloseListeners + 1)
    t.assert.strictEqual(reply.raw.listenerCount('close'), responseCloseListeners + 1)
    reply.hijack()
    t.assert.strictEqual(request.raw.listenerCount('close'), requestCloseListeners)
    t.assert.strictEqual(reply.raw.listenerCount('close'), responseCloseListeners)
    t.assert.strictEqual(signal.aborted, false)
    reply.raw.end('ok')
  })

  const response = await fastify.inject('/')
  t.assert.strictEqual(response.payload, 'ok')
})

test('lazy request.signal handles a response that already disconnected', { timeout: 3000 }, async t => {
  t.plan(7)

  const fastify = Fastify()
  const stream = new PassThrough()
  const responseClosed = Promise.withResolvers()
  let capturedRequest
  let capturedReply

  fastify.post('/', async (request, reply) => {
    capturedRequest = request
    capturedReply = reply
    t.assert.strictEqual(request.raw.complete, true)
    reply.raw.once('close', responseClosed.resolve)
    stream.write('ready\n')
    return reply.send(stream)
  })

  const address = await fastify.listen({ port: 0, host: '127.0.0.1' })
  const client = httpRequest(address, {
    method: 'POST',
    headers: { 'content-type': 'application/json' }
  }, response => {
    response.once('data', () => client.destroy())
  })
  client.on('error', () => {})
  t.after(async () => {
    client.destroy()
    stream.destroy()
    fastify.server.closeAllConnections()
    await fastify.close()
  })
  client.end('{}')

  await responseClosed.promise
  const requestCloseListeners = capturedRequest.raw.listenerCount('close')
  const responseCloseListeners = capturedReply.raw.listenerCount('close')

  t.assert.strictEqual(capturedReply.raw.writableFinished, false)
  t.assert.strictEqual(capturedRequest.raw.aborted, false)
  t.assert.strictEqual(capturedRequest.signal.aborted, true)
  t.assert.strictEqual(capturedRequest[kOnAbort], null)
  t.assert.strictEqual(capturedRequest.raw.listenerCount('close'), requestCloseListeners)
  t.assert.strictEqual(capturedReply.raw.listenerCount('close'), responseCloseListeners)
})

test('lazy request.signal handles a response that already finished', { timeout: 3000 }, async t => {
  t.plan(7)

  const fastify = Fastify()
  const responseClosed = Promise.withResolvers()
  let capturedRequest
  let capturedReply

  fastify.post('/', async (request, reply) => {
    capturedRequest = request
    capturedReply = reply
    t.assert.strictEqual(request.raw.complete, true)
    reply.raw.once('close', responseClosed.resolve)
    return 'ok'
  })

  const address = await fastify.listen({ port: 0, host: '127.0.0.1' })
  t.after(async () => {
    fastify.server.closeAllConnections()
    await fastify.close()
  })
  const response = await fetch(address, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}'
  })
  await response.text()
  await responseClosed.promise
  const requestCloseListeners = capturedRequest.raw.listenerCount('close')
  const responseCloseListeners = capturedReply.raw.listenerCount('close')

  t.assert.strictEqual(capturedReply.raw.writableFinished, true)
  t.assert.strictEqual(capturedRequest.raw.aborted, false)
  t.assert.strictEqual(capturedRequest.signal.aborted, false)
  t.assert.strictEqual(capturedRequest[kOnAbort], null)
  t.assert.strictEqual(capturedRequest.raw.listenerCount('close'), requestCloseListeners)
  t.assert.strictEqual(capturedReply.raw.listenerCount('close'), responseCloseListeners)
})

test('slow handler returns 503 with FST_ERR_HANDLER_TIMEOUT', async t => {
  t.plan(2)
  const fastify = Fastify()

  fastify.get('/', { handlerTimeout: 50 }, async () => {
    await sleep(500)
    return 'too late'
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 503)
  t.assert.strictEqual(JSON.parse(res.payload).code, 'FST_ERR_HANDLER_TIMEOUT')
})

test('fast handler completes normally with 200', async t => {
  t.plan(2)
  const fastify = Fastify()

  fastify.get('/', { handlerTimeout: 5000 }, async () => {
    return { hello: 'world' }
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 200)
  t.assert.deepStrictEqual(JSON.parse(res.payload), { hello: 'world' })
})

// --- Per-route override ---

test('route-level handlerTimeout overrides server default', async t => {
  t.plan(4)
  const fastify = Fastify({ handlerTimeout: 5000 })

  fastify.get('/slow', { handlerTimeout: 50 }, async () => {
    await sleep(500)
    return 'too late'
  })

  fastify.get('/fast', async () => {
    return { ok: true }
  })

  const resSlow = await fastify.inject({ method: 'GET', url: '/slow' })
  t.assert.strictEqual(resSlow.statusCode, 503)
  t.assert.strictEqual(JSON.parse(resSlow.payload).code, 'FST_ERR_HANDLER_TIMEOUT')

  const resFast = await fastify.inject({ method: 'GET', url: '/fast' })
  t.assert.strictEqual(resFast.statusCode, 200)
  t.assert.deepStrictEqual(JSON.parse(resFast.payload), { ok: true })
})

// --- request.signal behavior ---

test('request.signal is an AbortSignal when handlerTimeout > 0', async t => {
  t.plan(2)
  const fastify = Fastify()

  fastify.get('/', { handlerTimeout: 5000 }, async (request) => {
    t.assert.ok(request.signal instanceof AbortSignal)
    t.assert.strictEqual(request.signal.aborted, false)
    return 'ok'
  })

  await fastify.inject({ method: 'GET', url: '/' })
})

test('request.signal aborts when timeout fires with reason', async t => {
  t.plan(2)
  const fastify = Fastify()

  let signalReason = null
  fastify.get('/', { handlerTimeout: 50 }, async (request) => {
    request.signal.addEventListener('abort', () => {
      signalReason = request.signal.reason
    })
    await sleep(500)
    return 'too late'
  })

  await fastify.inject({ method: 'GET', url: '/' })
  t.assert.ok(signalReason !== null)
  t.assert.strictEqual(signalReason.code, 'FST_ERR_HANDLER_TIMEOUT')
})

// --- Streaming response ---

test('streaming response: timer clears when response finishes', async t => {
  t.plan(1)

  const fastify = Fastify()
  fastify.get('/', { handlerTimeout: 5000 }, async (request, reply) => {
    const stream = new Readable({
      read () {
        this.push('hello')
        this.push(null)
      }
    })
    reply.type('text/plain').send(stream)
    return reply
  })

  await fastify.listen({ port: 0 })
  t.after(() => fastify.close())

  const address = fastify.server.address()
  const res = await fetch(`http://localhost:${address.port}/`)
  t.assert.strictEqual(res.status, 200)
})

// Regression test for GHSA-3qgw-9275-xf8w:
// a streaming response that has already transmitted its headers must not
// crash the server when handlerTimeout expires. Instead of trying to send
// an error response (which would raise an uncaught ERR_HTTP_HEADERS_SENT),
// the in-flight response is aborted and the server stays alive.
test('streaming response exceeding handlerTimeout aborts instead of crashing', async t => {
  t.plan(4)

  const fastify = Fastify({ handlerTimeout: 100 })

  // A logical gate (a deferred promise) keeps the stream open. The gateway
  // is only released during teardown, so the stream never ends on its own
  // and the handlerTimeout is what terminates the response. Relying on a
  // wall-clock setTimeout to control the stream would be flaky (it can fire
  // after the stream has already been destroyed).
  let release
  const gate = new Promise((resolve) => { release = resolve })

  fastify.get('/stream', async (request, reply) => {
    let started = false
    const stream = new Readable({
      read () {
        if (started) return
        started = true
        // Emit one chunk so the response headers are transmitted before the
        // handler timeout fires, then hold the stream open on the gate until
        // the timeout aborts the response.
        this.push('first')
        gate.then(() => {
          if (!this.destroyed) this.push(null)
        })
      }
    })
    reply.type('text/plain').send(stream)
    return reply
  })

  fastify.get('/after', async () => ({ ok: true }))

  await fastify.listen({ port: 0 })
  t.after(async () => {
    release()
    await fastify.close()
  })

  const base = `http://127.0.0.1:${fastify.server.address().port}`

  // Headers and the first chunk are transmitted before the timeout expires, so
  // the client observes a 200, but the body is aborted when the timeout fires.
  const res = await fetch(`${base}/stream`)
  t.assert.strictEqual(res.status, 200)
  t.assert.strictEqual(res.headers.get('content-type'), 'text/plain')
  await t.assert.rejects(() => res.text())

  // The server must not have crashed and must still serve other requests.
  const after = await fetch(`${base}/after`)
  t.assert.strictEqual(after.status, 200)
})

// Over HTTP/2, payloads larger than 64 KiB are written in chunks and the
// response is ended only after the last one. A client that never reads the
// body keeps the response open with its headers already sent.
test('HTTP/2 payload still being written when handlerTimeout fires aborts instead of crashing', async t => {
  t.plan(2)

  const fastify = Fastify({ http2: true, handlerTimeout: 100 })
  const big = Buffer.alloc(4 * 1024 * 1024, 'a')

  fastify.get('/big', async (request, reply) => {
    reply.type('text/plain')
    return big
  })

  fastify.get('/after', async () => 'ok')

  await fastify.listen({ port: 0 })

  const client = http2.connect(`http://127.0.0.1:${fastify.server.address().port}`)
  t.after(async () => {
    client.destroy()
    await fastify.close()
  })

  await new Promise((resolve) => {
    const req = client.request({ ':path': '/big' })
    req.on('response', (headers) => {
      t.assert.strictEqual(headers[':status'], 200)
      // Never read the body, so the flow-control window is never replenished.
      req.pause()
    })
    req.on('error', () => {})
    req.on('close', resolve)
    req.end()
  })

  // The server must not have crashed and must still serve other requests.
  const body = await new Promise((resolve, reject) => {
    const req = client.request({ ':path': '/after' })
    let data = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => { data += chunk })
    req.on('end', () => resolve(data))
    req.on('error', reject)
    req.end()
  })
  t.assert.strictEqual(body, 'ok')
})

// Regression test for GHSA-3qgw-9275-xf8w:
// aborting request.signal on timeout runs any application abort listener
// synchronously. If that listener sends the response itself, the timeout path
// must not then destroy it: doing so resets the keep-alive connection (and any
// other in-flight requests on it). The connection must stay usable afterwards.
test('handlerTimeout keeps the connection usable when an abort listener sends the response', async t => {
  t.plan(2)

  const fastify = Fastify({ handlerTimeout: 100 })

  // A deferred gate keeps the handler pending so the timeout is what ends the
  // request, while the abort listener sends a complete 504 response.
  let release
  const gate = new Promise((resolve) => { release = resolve })

  fastify.get('/timeout', async (request, reply) => {
    request.signal.addEventListener('abort', () => {
      reply.code(504).type('text/plain').send('handled by abort listener')
    })
    await gate
  })
  fastify.get('/after', async () => 'ok')

  await fastify.listen({ port: 0 })
  t.after(async () => {
    release()
    await fastify.close()
  })

  const socket = net.connect(fastify.server.address().port, '127.0.0.1')
  t.after(() => socket.destroy())

  const second = await new Promise((resolve, reject) => {
    let buffer = ''
    let reused = false
    socket.setEncoding('utf8')
    socket.on('connect', () => {
      socket.write('GET /timeout HTTP/1.1\r\nHost: localhost\r\nConnection: keep-alive\r\n\r\n')
    })
    socket.on('data', (chunk) => {
      buffer += chunk
      if (!reused && buffer.includes('handled by abort listener')) {
        // The abort listener's response arrived; reuse the same socket.
        reused = true
        buffer = ''
        socket.write('GET /after HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n')
      } else if (reused && buffer.includes('ok')) {
        resolve(buffer)
      }
    })
    socket.on('error', reject)
    // Without the fix the server destroys the socket after the first response,
    // so the follow-up request never completes.
    socket.on('close', () => reject(new Error('connection was reset before the follow-up request completed')))
  })

  t.assert.strictEqual(second.startsWith('HTTP/1.1 200'), true)
  t.assert.strictEqual(second.includes('ok'), true)
})

// A response can be ended (reply.sent === true) while its body is still being
// flushed to a slow client, so 'finish' has not fired and the timer is still
// pending. When it fires it must leave the response and request.signal alone.
// 'finish' is held back explicitly so the test does not depend on how much
// data the OS socket buffers absorb.
test('handlerTimeout firing after the reply ended but before it finished is a no-op', async t => {
  t.plan(4)

  const fastify = Fastify({ handlerTimeout: 50 })

  let signal
  fastify.get('/', async (request, reply) => {
    signal = request.signal
    const res = reply.raw
    const emit = res.emit
    res.emit = function (event, ...args) {
      if (event !== 'finish') return emit.call(this, event, ...args)
      // Emit 'finish' only well after the handlerTimeout has fired.
      setTimeout(() => {
        t.assert.strictEqual(reply.sent, true)
        t.assert.strictEqual(signal.aborted, false)
        emit.call(this, event, ...args)
      }, 200)
      return true
    }
    return 'ok'
  })

  await fastify.listen({ port: 0 })
  t.after(() => fastify.close())

  // A raw keep-alive connection, so nothing but the timer can abort the
  // request while 'finish' is pending.
  const socket = net.connect(fastify.server.address().port, '127.0.0.1')
  t.after(() => socket.destroy())

  const response = await new Promise((resolve, reject) => {
    let buffer = ''
    socket.setEncoding('utf8')
    socket.on('connect', () => {
      socket.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n')
    })
    socket.on('data', (chunk) => {
      buffer += chunk
      if (buffer.endsWith('ok')) resolve(buffer)
    })
    socket.on('error', reject)
  })
  t.assert.strictEqual(response.startsWith('HTTP/1.1 200'), true)

  // Wait for the deferred 'finish', then the request must still not be aborted.
  await new Promise((resolve) => setTimeout(resolve, 300))
  t.assert.strictEqual(signal.aborted, false)
})

// --- SSE with reply.hijack() ---

test('reply.hijack() clears timeout timer', async t => {
  t.plan(1)

  const fastify = Fastify()
  fastify.get('/', { handlerTimeout: 100 }, async (request, reply) => {
    reply.hijack()
    // Write after the original timeout would have fired
    await sleep(200)
    reply.raw.writeHead(200, { 'Content-Type': 'text/plain' })
    reply.raw.end('hijacked response')
  })

  await fastify.listen({ port: 0 })
  t.after(() => fastify.close())

  const address = fastify.server.address()
  const res = await fetch(`http://localhost:${address.port}/`)
  t.assert.strictEqual(res.status, 200)
})

// --- Error handler integration ---

test('route-level errorHandler receives FST_ERR_HANDLER_TIMEOUT', async t => {
  t.plan(3)
  const fastify = Fastify()

  fastify.get('/', {
    handlerTimeout: 50,
    errorHandler: (error, request, reply) => {
      t.assert.strictEqual(error.code, 'FST_ERR_HANDLER_TIMEOUT')
      reply.code(504).send({ custom: 'timeout' })
    }
  }, async () => {
    await sleep(500)
    return 'too late'
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 504)
  t.assert.deepStrictEqual(JSON.parse(res.payload), { custom: 'timeout' })
})

// --- Timer cleanup / no leaks ---

test('timer is cleaned up after fast response (no leak)', async t => {
  t.plan(3)
  const fastify = Fastify()

  let capturedRequest
  fastify.get('/', { handlerTimeout: 60000 }, async (request) => {
    capturedRequest = request
    return 'fast'
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 200)
  // Timer and listener should be cleaned up
  t.assert.strictEqual(capturedRequest[kTimeoutTimer], null)
  t.assert.strictEqual(capturedRequest[kOnAbort], null)
})

// --- routeOptions exposure ---

test('request.routeOptions.handlerTimeout reflects configured value', async t => {
  t.plan(2)
  const fastify = Fastify()

  fastify.get('/', { handlerTimeout: 3000 }, async (request) => {
    t.assert.strictEqual(request.routeOptions.handlerTimeout, 3000)
    return 'ok'
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 200)
})

test('request.routeOptions.handlerTimeout reflects server default', async t => {
  t.plan(2)
  const fastify = Fastify({ handlerTimeout: 7000 })

  fastify.get('/', async (request) => {
    t.assert.strictEqual(request.routeOptions.handlerTimeout, 7000)
    return 'ok'
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 200)
})

// --- Client disconnect aborts signal ---

test('request close aborts signal when raw request is aborted', async t => {
  t.plan(3)

  const fastify = Fastify()
  let capturedRequest

  fastify.get('/', { handlerTimeout: 5000 }, async request => {
    capturedRequest = request
    request.raw.aborted = true
    request.raw.emit('close')
    return 'ok'
  })

  const response = await fastify.inject({ method: 'GET', url: '/' })

  t.assert.strictEqual(response.statusCode, 200)
  t.assert.strictEqual(capturedRequest.signal.aborted, true)
  t.assert.strictEqual(capturedRequest[kTimeoutTimer], null)
})

test('client disconnect while request body is incomplete aborts request.signal', { timeout: 3000 }, async t => {
  t.plan(2)

  const fastify = Fastify({ handlerTimeout: 5000 })
  let capturedRequest
  let timer
  let enterRequest
  let signalAborted
  const requestEntered = new Promise(resolve => { enterRequest = resolve })
  const aborted = new Promise(resolve => { signalAborted = resolve })

  fastify.addHook('onRequest', async request => {
    capturedRequest = request
    timer = request[kTimeoutTimer]
    request.signal.addEventListener('abort', signalAborted, { once: true })
    enterRequest()
  })

  fastify.post('/', async () => 'should not reach')

  await fastify.listen({ port: 0 })
  t.after(() => fastify.close())

  const { port } = fastify.server.address()
  const client = net.connect(port, '127.0.0.1')
  client.on('error', () => {})
  t.after(() => client.destroy())

  client.write([
    'POST / HTTP/1.1',
    'Host: localhost',
    'Content-Type: application/json',
    'Content-Length: 10',
    '',
    '{}'
  ].join('\r\n'))

  await requestEntered
  client.destroy()
  await aborted

  t.assert.strictEqual(capturedRequest.signal.aborted, true)
  t.assert.strictEqual(capturedRequest[kTimeoutTimer], timer)
})

test('client disconnect aborts request.signal', async t => {
  t.plan(1)

  const fastify = Fastify()
  let signalAborted = false

  fastify.get('/', { handlerTimeout: 5000 }, async (request) => {
    await new Promise((resolve) => {
      request.signal.addEventListener('abort', () => {
        signalAborted = true
        resolve()
      })
    })
    return 'should not reach'
  })

  await fastify.listen({ port: 0 })
  t.after(() => fastify.close())

  const address = fastify.server.address()
  await new Promise((resolve) => {
    const client = net.connect(address.port, () => {
      client.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n')
      setTimeout(() => {
        client.destroy()
        // Give the server time to process the close event
        setTimeout(resolve, 100)
      }, 50)
    })
  })

  t.assert.strictEqual(signalAborted, true)
})

test('does not abort when request body stream closes', async t => {
  t.plan(2)

  const fastify = Fastify()

  fastify.post('/', { handlerTimeout: 1000 }, async (request) => {
    t.assert.strictEqual(request.signal.aborted, false)
    await sleep(0, undefined, { signal: request.signal })
    return 'ok'
  })

  await fastify.listen({ port: 0 })
  t.after(() => fastify.close())

  const { port } = fastify.server.address()
  const res = await fetch(`http://127.0.0.1:${port}/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ test: true })
  })

  t.assert.strictEqual(res.status, 200)
})

test('client disconnect after request body completes aborts request.signal', { timeout: 3000 }, async t => {
  t.plan(2)

  const fastify = Fastify({ handlerTimeout: 5000 })
  let capturedRequest
  let timer
  let enterHandler
  let signalAborted
  const handlerEntered = new Promise(resolve => { enterHandler = resolve })
  const aborted = new Promise(resolve => { signalAborted = resolve })

  fastify.post('/', async request => {
    capturedRequest = request
    timer = request[kTimeoutTimer]
    request.signal.addEventListener('abort', signalAborted, { once: true })
    enterHandler()
    await aborted
    return 'client is already gone'
  })

  await fastify.listen({ port: 0 })
  t.after(() => fastify.close())

  const { port } = fastify.server.address()
  const client = net.connect(port, '127.0.0.1')
  client.on('error', () => {})
  t.after(() => client.destroy())

  client.write([
    'POST / HTTP/1.1',
    'Host: localhost',
    'Content-Type: application/json',
    'Content-Length: 2',
    '',
    '{}'
  ].join('\r\n'))

  await handlerEntered
  client.destroy()
  await aborted

  t.assert.strictEqual(capturedRequest.signal.aborted, true)
  t.assert.strictEqual(capturedRequest[kTimeoutTimer], timer)
})

test('client disconnect during onSend lets the remaining hooks run', { timeout: 3000 }, async t => {
  t.plan(2)
  const fastify = Fastify({ handlerTimeout: 5000 })
  t.after(() => fastify.close())

  fastify.addHook('onSend', async (request, reply, payload) => {
    request.raw.aborted = true
    request.raw.emit('close')
    return payload
  })
  fastify.addHook('onSend', async (request, reply, payload) => {
    t.assert.strictEqual(request.signal.aborted, true)
    return payload + ' second'
  })
  fastify.get('/', async () => 'first')

  const response = await fastify.inject('/')
  t.assert.strictEqual(response.payload, 'first second')
})

test('slow handler returns 503 with FST_ERR_HANDLER_TIMEOUT for POST with body', async t => {
  t.plan(2)
  const fastify = Fastify()

  fastify.post('/', { handlerTimeout: 50 }, async () => {
    await sleep(500)
    return 'too late'
  })

  await fastify.listen({ port: 0 })
  t.after(() => fastify.close())

  const { port } = fastify.server.address()
  const res = await fetch(`http://127.0.0.1:${port}/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ test: true })
  })

  t.assert.strictEqual(res.status, 503)
  const payload = await res.json()
  t.assert.strictEqual(payload.code, 'FST_ERR_HANDLER_TIMEOUT')
})

// --- Race: handler completes just as timeout fires ---

test('no double-send when handler completes near timeout boundary', async t => {
  t.plan(2)
  const fastify = Fastify()

  fastify.get('/', { handlerTimeout: 50 }, async (request, reply) => {
    // Respond just before timeout
    await sleep(40)
    reply.send({ ok: true })
    return reply
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  // Should get either 200 or 503 depending on race, but never crash
  t.assert.ok(res.statusCode === 200 || res.statusCode === 503)
  // Verify response is valid JSON regardless of which won the race
  t.assert.ok(JSON.parse(res.payload))
})

// --- Server default inherited by routes ---

test('routes inherit server-level handlerTimeout', async t => {
  t.plan(3)
  const fastify = Fastify({ handlerTimeout: 50 })

  fastify.get('/', async (request) => {
    // Verify the signal is present (inherited from server default)
    t.assert.ok(request.signal instanceof AbortSignal)
    await sleep(500)
    return 'too late'
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 503)
  t.assert.strictEqual(JSON.parse(res.payload).code, 'FST_ERR_HANDLER_TIMEOUT')
})

// --- Hooks still pending when the timeout fires ---

test('handlerTimeout firing while an onError hook is running lets that error respond', async t => {
  t.plan(5)

  const fastify = Fastify({ handlerTimeout: 50 })

  let onErrorCalls = 0
  fastify.get('/', {
    onError: async (request) => {
      onErrorCalls++
      // Keep the hook running until the handler timeout has fired.
      await once(request.signal, 'abort')
      t.assert.strictEqual(request.signal.reason.code, 'FST_ERR_HANDLER_TIMEOUT')
      await immediate()
    }
  }, async () => {
    throw new Error('boom')
  })
  fastify.get('/after', async () => ({ ok: true }))

  // The error that was already being handled produces the response.
  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 500)
  t.assert.strictEqual(res.json().message, 'boom')
  t.assert.strictEqual(onErrorCalls, 1)

  const after = await fastify.inject({ method: 'GET', url: '/after' })
  t.assert.strictEqual(after.statusCode, 200)
})

test('handlerTimeout discards a callback onSend hook chain still pending', async t => {
  t.plan(5)

  const fastify = Fastify({ handlerTimeout: 50 })

  let staleDone
  let stalePayload
  let staleCompleted
  const staleFinished = new Promise(resolve => { staleCompleted = resolve })
  fastify.get('/', {
    onSend: (request, reply, payload, done) => {
      if (staleDone === undefined) {
        // The handler's response: hold it until the timeout has fired.
        staleDone = done
        stalePayload = payload
        return
      }
      // The timeout response: the stale chain completes first, then this one.
      setImmediate(() => {
        staleDone(null, stalePayload)
        staleCompleted()
        setImmediate(() => done(null, payload))
      })
    }
  }, async () => ({ ok: 1 }))
  fastify.get('/after', async () => ({ ok: true }))

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(stalePayload, '{"ok":1}')
  t.assert.strictEqual(res.statusCode, 503)
  const body = res.json()
  t.assert.strictEqual(body.code, 'FST_ERR_HANDLER_TIMEOUT')
  t.assert.strictEqual(body.ok, undefined)

  await staleFinished
  const after = await fastify.inject({ method: 'GET', url: '/after' })
  t.assert.strictEqual(after.statusCode, 200)
})

test('handlerTimeout discards an async onSend hook chain still pending', async t => {
  t.plan(4)

  const fastify = Fastify({ handlerTimeout: 50 })

  let release
  const gate = new Promise(resolve => { release = resolve })
  let calls = 0
  fastify.get('/', {
    onSend: async (request, reply, payload) => {
      if (++calls === 1) {
        // The handler's response: hold it until the timeout has fired.
        await gate
        return payload
      }
      // The timeout response: the stale chain resumes and completes first.
      release()
      await immediate()
      return payload
    }
  }, async () => ({ ok: 1 }))

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(calls, 2)
  t.assert.strictEqual(res.statusCode, 503)
  const body = res.json()
  t.assert.strictEqual(body.code, 'FST_ERR_HANDLER_TIMEOUT')
  t.assert.strictEqual(body.ok, undefined)
})

test('handlerTimeout discards an onSend hook chain that fails after the timeout fired', async t => {
  t.plan(4)

  const fastify = Fastify({ handlerTimeout: 50 })

  let calls = 0
  let staleFailed
  const staleFinished = new Promise(resolve => { staleFailed = resolve })
  const errors = []
  fastify.get('/', {
    onSend: async (request, reply, payload) => {
      if (++calls === 1) {
        // The handler's response: fail once the timeout response is sent.
        await once(request.signal, 'abort')
        await immediate()
        setImmediate(staleFailed)
        throw new Error('stale')
      }
      return payload
    },
    onError: (request, reply, error, done) => {
      errors.push(error.message)
      done()
    }
  }, async () => ({ ok: 1 }))

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 503)
  t.assert.strictEqual(res.json().code, 'FST_ERR_HANDLER_TIMEOUT')

  // The error of the stale chain does not start another error lifecycle.
  await staleFinished
  t.assert.strictEqual(calls, 2)
  t.assert.deepStrictEqual(errors, ["Request timed out after 50 ms on route '/'"])
})

test('handlerTimeout discards a callback preSerialization hook chain completing after the response', async t => {
  t.plan(4)

  const fastify = Fastify({ handlerTimeout: 50 })

  let staleCompleted
  const staleFinished = new Promise(resolve => { staleCompleted = resolve })
  fastify.get('/', {
    preSerialization: (request, reply, payload, done) => {
      // The handler's response: complete it only after the timeout response.
      request.signal.addEventListener('abort', () => {
        setImmediate(() => {
          t.assert.strictEqual(reply.sent, true)
          done(null, payload)
          staleCompleted()
        })
      }, { once: true })
    }
  }, async () => ({ ok: 1 }))
  fastify.get('/after', async () => ({ ok: true }))

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 503)
  t.assert.strictEqual(res.json().code, 'FST_ERR_HANDLER_TIMEOUT')

  await staleFinished
  const after = await fastify.inject({ method: 'GET', url: '/after' })
  t.assert.strictEqual(after.statusCode, 200)
})

// --- Handler completing while the timeout response is being produced ---

test('handlerTimeout discards what the handler sends while the timeout response runs its onSend hooks', async t => {
  t.plan(14)

  const fastify = Fastify({ handlerTimeout: 50 })

  let onSendCalls = 0
  fastify.addHook('onSend', (request, reply, payload, done) => {
    onSendCalls++
    // The timeout response: the handler completes while this hook is pending.
    request.completeHandler()
    setImmediate(done, null, payload)
  })

  function handlerGate (request) {
    return new Promise(resolve => { request.completeHandler = resolve })
  }

  fastify.get('/resolves', async (request) => {
    await handlerGate(request)
    return { ok: 1 }
  })
  fastify.get('/rejects', async (request) => {
    await handlerGate(request)
    throw new Error('late')
  })
  fastify.get('/sends', (request, reply) => {
    handlerGate(request).then(() => reply.send({ ok: 1 }))
  })
  fastify.get('/sends-error', (request, reply) => {
    handlerGate(request).then(() => reply.send(new Error('late')))
  })
  fastify.get('/after', async (request) => {
    request.completeHandler = () => {}
    return { ok: true }
  })

  for (const url of ['/resolves', '/rejects', '/sends', '/sends-error']) {
    onSendCalls = 0
    const res = await fastify.inject({ method: 'GET', url })
    t.assert.strictEqual(res.statusCode, 503, url)
    t.assert.strictEqual(res.json().code, 'FST_ERR_HANDLER_TIMEOUT', url)
    // Only the timeout response went through the hooks.
    t.assert.strictEqual(onSendCalls, 1, url)
  }

  const after = await fastify.inject({ method: 'GET', url: '/after' })
  t.assert.strictEqual(after.statusCode, 200)
  t.assert.deepStrictEqual(after.json(), { ok: true })
})

test('handlerTimeout discards what the handler sends while the onError hooks of the timeout run', async t => {
  t.plan(14)

  const logs = []
  const fastify = Fastify({
    handlerTimeout: 50,
    logger: {
      level: 'warn',
      stream: { write: line => logs.push(JSON.parse(line)) }
    }
  })

  let onErrorCalls = 0
  fastify.addHook('onError', async (request, reply, error) => {
    onErrorCalls++
    t.assert.strictEqual(error.code, 'FST_ERR_HANDLER_TIMEOUT')
    // The handler completes while this hook is running.
    await immediate()
    await immediate()
  })

  // Cooperative cancellation: the handler rejects as soon as the signal aborts.
  fastify.get('/rejects', async (request) => {
    await sleep(60000, null, { signal: request.signal })
  })
  fastify.get('/resolves', async (request) => {
    await once(request.signal, 'abort')
    return { ok: 1 }
  })
  fastify.get('/resolves-undefined', async (request) => {
    await once(request.signal, 'abort')
  })
  fastify.get('/sends', (request, reply) => {
    request.signal.addEventListener('abort', () => {
      process.nextTick(() => reply.send({ ok: 1 }))
    }, { once: true })
  })

  for (const url of ['/rejects', '/resolves', '/resolves-undefined', '/sends']) {
    const res = await fastify.inject({ method: 'GET', url })
    t.assert.strictEqual(res.statusCode, 503, url)
    t.assert.strictEqual(res.json().code, 'FST_ERR_HANDLER_TIMEOUT', url)
  }
  t.assert.strictEqual(onErrorCalls, 4)

  // The error of the handler is not lost.
  const rejection = logs.find(log => log.err?.name === 'AbortError')
  t.assert.strictEqual(rejection.msg, 'Promise errored, but reply.sent = true was set')
})

test('handlerTimeout discards the handler result while an async error handler produces the timeout response', async t => {
  t.plan(4)

  const fastify = Fastify({ handlerTimeout: 50 })

  fastify.setErrorHandler(async (error, request, reply) => {
    // The handler completes while this error handler is running.
    await immediate()
    reply.code(504)
    return { error: 'Gateway Timeout', code: error.code }
  })

  fastify.get('/rejects', async (request) => {
    await sleep(60000, null, { signal: request.signal })
  })
  fastify.get('/resolves', async (request) => {
    await once(request.signal, 'abort')
    return { ok: 1 }
  })

  for (const url of ['/rejects', '/resolves']) {
    const res = await fastify.inject({ method: 'GET', url })
    t.assert.strictEqual(res.statusCode, 504, url)
    t.assert.deepStrictEqual(res.json(), { error: 'Gateway Timeout', code: 'FST_ERR_HANDLER_TIMEOUT' }, url)
  }
})

test('handlerTimeout discards a lifecycle error raised while the onError hooks of the timeout run', async t => {
  t.plan(4)

  const fastify = Fastify({ handlerTimeout: 50 })

  // The discarded error must not make the payload sent by the route error
  // handler look like an error, which would pass it on to this one.
  const forwarded = []
  fastify.setErrorHandler((error, request, reply) => {
    forwarded.push(error)
    reply.send(error)
  })

  let handlerCalled = false
  fastify.get('/', {
    preHandler: (request, reply, done) => {
      // Fail only after the handler timeout has taken over the reply.
      request.signal.addEventListener('abort', () => {
        process.nextTick(done, new Error('late'))
      }, { once: true })
    },
    onError: async () => {
      await immediate()
    },
    errorHandler: (error, request, reply) => {
      reply.code(504).send({ error: 'Gateway Timeout', code: error.code })
    }
  }, async () => {
    handlerCalled = true
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 504)
  t.assert.deepStrictEqual(res.json(), { error: 'Gateway Timeout', code: 'FST_ERR_HANDLER_TIMEOUT' })
  t.assert.deepStrictEqual(forwarded, [])
  t.assert.strictEqual(handlerCalled, false)
})

test('handlerTimeout response can still fail in a hook and reach the next error handler', async t => {
  t.plan(3)

  const fastify = Fastify({ handlerTimeout: 50 })

  let errorHandlerCalls = 0
  fastify.setErrorHandler((error, request, reply) => {
    errorHandlerCalls++
    reply.code(504).send({ error: 'Gateway Timeout', code: error.code })
  })

  fastify.get('/', {
    preSerialization: async () => {
      throw new Error('preSerialization failed')
    }
  }, async (request) => {
    await once(request.signal, 'abort')
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(errorHandlerCalls, 1)
  t.assert.strictEqual(res.statusCode, 504)
  t.assert.strictEqual(res.json().message, 'preSerialization failed')
})

test('handlerTimeout does not send its response once a stream has answered', async t => {
  t.plan(4)

  const fastify = Fastify({ handlerTimeout: 50 })

  // Defers every response, the one of the timeout included.
  fastify.addHook('onSend', (request, reply, payload, done) => {
    setImmediate(done, null, payload)
  })

  // Both streams are piped to the response, but they have written nothing
  // when the timeout fires.
  fastify.get('/fails', (request, reply) => {
    // Fails as soon as the signal aborts: the error is the response.
    reply.send(Readable.from((async function * () {
      await sleep(60000, null, { signal: request.signal })
      yield 'never'
    })()))
  })
  fastify.get('/writes', (request, reply) => {
    const stream = new Readable({ read () {} })
    request.signal.addEventListener('abort', () => {
      // Starts writing before the timeout response is out of its hook.
      process.nextTick(() => {
        stream.push('late')
        setImmediate(() => stream.push(null))
      })
    }, { once: true })
    reply.send(stream)
  })
  fastify.get('/after', async () => ({ ok: true }))

  for (const url of ['/fails', '/writes']) {
    const res = await fastify.inject({ method: 'GET', url })
    t.assert.strictEqual(res.statusCode, 503, url)

    // The onSend hook of the timeout response completes after the answer.
    await immediate()
    const after = await fastify.inject({ method: 'GET', url: '/after' })
    t.assert.strictEqual(after.statusCode, 200, url)
  }
})

test('handlerTimeout does not send its response once the reply is hijacked', async t => {
  t.plan(2)

  const fastify = Fastify({ handlerTimeout: 50 })

  let releaseTimeoutResponse
  fastify.get('/', {
    onSend: (request, reply, payload, done) => {
      // The timeout response: hold it until the handler has hijacked the reply.
      releaseTimeoutResponse = () => done(null, payload)
    }
  }, (request, reply) => {
    request.signal.addEventListener('abort', async () => {
      // Let the timeout response reach its onSend hook first.
      await immediate()
      reply.hijack()
      releaseTimeoutResponse()
      // Nothing was written in between: the hijacked reply is intact.
      await immediate()
      reply.raw.writeHead(200, { 'content-type': 'text/plain' })
      reply.raw.end('hijacked')
    }, { once: true })
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 200)
  t.assert.strictEqual(res.payload, 'hijacked')
})

test('handlerTimeout releases the streams it discards', async t => {
  t.plan(27)

  const fastify = Fastify({ handlerTimeout: 50 })

  const released = []
  function nodeStream (url) {
    // Reports an error when it is destroyed before its end, as the response
    // body of an HTTP client does: nothing else is listening for it.
    return new Readable({
      read () {},
      destroy (err, callback) {
        released.push(url)
        callback(err ?? new Error('aborted'))
      }
    })
  }
  function webStream (url) {
    return new ReadableStream({
      cancel () {
        released.push(url)
      }
    })
  }

  // The stream is still going through the onSend hooks when the timeout fires.
  fastify.get('/in-hooks', {
    onSend: async (request, reply, payload) => {
      if (request.signal.aborted === false) {
        // The response of the handler: complete after the timeout response.
        await once(request.signal, 'abort')
        await immediate()
      }
    }
  }, (request, reply) => {
    reply.send(nodeStream(request.url))
  })

  // An onSend hook replaces the payload with a stream after the timeout fired.
  fastify.get('/from-hooks', {
    onSend: (request, reply, payload, done) => {
      if (request.signal.aborted === true) {
        // The timeout response.
        done(null, payload)
        return
      }
      request.signal.addEventListener('abort', () => {
        setImmediate(() => done(null, nodeStream(request.url)))
      }, { once: true })
    }
  }, async () => 'text')

  // The stream is sent while the onError hooks of the timeout are running.
  fastify.get('/sent', {
    onError: async () => {
      await immediate()
    }
  }, (request, reply) => {
    request.signal.addEventListener('abort', () => {
      process.nextTick(() => reply.send(nodeStream(request.url)))
    }, { once: true })
  })

  // The stream is returned by the handler after the timeout has fired.
  fastify.get('/returned', async (request) => {
    await once(request.signal, 'abort')
    return nodeStream(request.url)
  })
  fastify.get('/returned-web', async (request) => {
    await once(request.signal, 'abort')
    return webStream(request.url)
  })
  fastify.get('/returned-response', async (request) => {
    await once(request.signal, 'abort')
    return new Response(webStream(request.url))
  })

  // Nothing is sent, or a response without a body: there is nothing to release.
  fastify.get('/sent-nothing', {
    onError: async () => {
      await immediate()
    }
  }, (request, reply) => {
    request.signal.addEventListener('abort', () => {
      process.nextTick(() => reply.send())
    }, { once: true })
  })
  fastify.get('/returned-empty-response', async (request) => {
    await once(request.signal, 'abort')
    return new Response(null)
  })

  // Cancelling a locked stream fails: there is nothing to release.
  fastify.get('/returned-locked', async (request) => {
    await once(request.signal, 'abort')
    const stream = webStream(request.url)
    stream.getReader()
    return stream
  })

  const nothingToRelease = ['/sent-nothing', '/returned-empty-response', '/returned-locked']
  const urls = ['/in-hooks', '/from-hooks', '/sent', '/returned', '/returned-web', '/returned-response']
  for (const url of urls.concat(nothingToRelease)) {
    const res = await fastify.inject({ method: 'GET', url })
    t.assert.strictEqual(res.statusCode, 503, url)
    t.assert.strictEqual(res.json().code, 'FST_ERR_HANDLER_TIMEOUT', url)

    // Let the stream be discarded, and report its error if it has one.
    await immediate()
    await immediate()
    t.assert.deepStrictEqual(released.splice(0), nothingToRelease.includes(url) ? [] : [url])
  }
})

test('handlerTimeout discards what the handler sends while the onError hooks of an error sent by an abort listener run', async t => {
  t.plan(7)

  const fastify = Fastify({ handlerTimeout: 50 })

  let onErrorCalls = 0
  fastify.addHook('onError', async () => {
    onErrorCalls++
    // The handler completes while this hook is running.
    await immediate()
    await immediate()
  })

  // The listener answers before the timeout does: its error is the response.
  function sendOnAbort (request, reply) {
    request.signal.addEventListener('abort', () => {
      reply.send(new Error('sent by the abort listener'))
    }, { once: true })
  }

  fastify.get('/rejects', async (request, reply) => {
    sendOnAbort(request, reply)
    await sleep(60000, null, { signal: request.signal })
  })
  fastify.get('/resolves', async (request, reply) => {
    sendOnAbort(request, reply)
    await once(request.signal, 'abort')
    return { ok: 1 }
  })
  fastify.get('/sends', (request, reply) => {
    sendOnAbort(request, reply)
    request.signal.addEventListener('abort', () => {
      process.nextTick(() => reply.send({ ok: 1 }))
    }, { once: true })
  })

  for (const url of ['/rejects', '/resolves', '/sends']) {
    const res = await fastify.inject({ method: 'GET', url })
    t.assert.strictEqual(res.statusCode, 500, url)
    t.assert.strictEqual(res.json().message, 'sent by the abort listener', url)
  }
  t.assert.strictEqual(onErrorCalls, 3)
})

test('handlerTimeout keeps FST_ERR_SEND_INSIDE_ONERR when the client aborted the signal', async t => {
  t.plan(2)

  const fastify = Fastify({ handlerTimeout: 60000 })
  t.after(() => fastify.close())

  let sendCompleted
  const sendResult = new Promise(resolve => { sendCompleted = resolve })
  fastify.addHook('onError', async (request, reply) => {
    try {
      reply.send('sent by the onError hook')
      sendCompleted(null)
    } catch (err) {
      sendCompleted(err)
    }
  })

  fastify.get('/', async (request) => {
    // The client goes away: the signal is aborted, but not by the timeout.
    socket.destroy()
    await once(request.signal, 'abort')
    t.assert.notStrictEqual(request.signal.reason?.code, 'FST_ERR_HANDLER_TIMEOUT')
    throw new Error('the client is gone')
  })

  await fastify.listen({ port: 0 })
  const socket = net.connect(fastify.server.address().port)
  socket.on('error', () => {})
  socket.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n')

  const err = await sendResult
  t.assert.strictEqual(err?.code, 'FST_ERR_SEND_INSIDE_ONERR')
})
