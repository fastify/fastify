'use strict'

const { test } = require('node:test')
const Fastify = require('../fastify')
const { LogController } = Fastify
const fs = require('node:fs')
const { Readable } = require('node:stream')
const { fetch: undiciFetch } = require('undici')
const http = require('node:http')
const http2 = require('node:http2')
const { setTimeout: sleep } = require('node:timers/promises')

test('should response with a ReadableStream', async (t) => {
  t.plan(2)

  const fastify = Fastify()

  fastify.get('/', function (request, reply) {
    const stream = fs.createReadStream(__filename)
    reply.code(200).send(Readable.toWeb(stream))
  })

  const {
    statusCode,
    body
  } = await fastify.inject({ method: 'GET', path: '/' })

  const expected = await fs.promises.readFile(__filename)

  t.assert.strictEqual(statusCode, 200)
  t.assert.strictEqual(expected.toString(), body.toString())
})

test('should response with a Response', async (t) => {
  t.plan(3)

  const fastify = Fastify()

  fastify.get('/', function (request, reply) {
    const stream = fs.createReadStream(__filename)
    reply.send(new Response(Readable.toWeb(stream), {
      status: 200,
      headers: {
        hello: 'world'
      }
    }))
  })

  const {
    statusCode,
    headers,
    body
  } = await fastify.inject({ method: 'GET', path: '/' })

  const expected = await fs.promises.readFile(__filename)

  t.assert.strictEqual(statusCode, 200)
  t.assert.strictEqual(expected.toString(), body.toString())
  t.assert.strictEqual(headers.hello, 'world')
})

test('should response with a Response 204', async (t) => {
  t.plan(3)

  const fastify = Fastify()

  fastify.get('/', function (request, reply) {
    reply.send(new Response(null, {
      status: 204,
      headers: {
        hello: 'world'
      }
    }))
  })

  const {
    statusCode,
    headers,
    body
  } = await fastify.inject({ method: 'GET', path: '/' })

  t.assert.strictEqual(statusCode, 204)
  t.assert.strictEqual(body, '')
  t.assert.strictEqual(headers.hello, 'world')
})

test('should response with a Response 304', async (t) => {
  t.plan(3)

  const fastify = Fastify()

  fastify.get('/', function (request, reply) {
    reply.send(new Response(null, {
      status: 304,
      headers: {
        hello: 'world'
      }
    }))
  })

  const {
    statusCode,
    headers,
    body
  } = await fastify.inject({ method: 'GET', path: '/' })

  t.assert.strictEqual(statusCode, 304)
  t.assert.strictEqual(body, '')
  t.assert.strictEqual(headers.hello, 'world')
})

test('should response with a Response without body', async (t) => {
  t.plan(3)

  const fastify = Fastify()

  fastify.get('/', function (request, reply) {
    reply.send(new Response(null, {
      status: 200,
      headers: {
        hello: 'world'
      }
    }))
  })

  const {
    statusCode,
    headers,
    body
  } = await fastify.inject({ method: 'GET', path: '/' })

  t.assert.strictEqual(statusCode, 200)
  t.assert.strictEqual(body, '')
  t.assert.strictEqual(headers.hello, 'world')
})

test('able to use in onSend hook - ReadableStream', async (t) => {
  t.plan(4)

  const fastify = Fastify()

  fastify.get('/', function (request, reply) {
    const stream = fs.createReadStream(__filename)
    reply.code(500).send(Readable.toWeb(stream))
  })

  fastify.addHook('onSend', (request, reply, payload, done) => {
    t.assert.strictEqual(Object.prototype.toString.call(payload), '[object ReadableStream]')
    done(null, new Response(payload, {
      status: 200,
      headers: {
        hello: 'world'
      }
    }))
  })

  const {
    statusCode,
    headers,
    body
  } = await fastify.inject({ method: 'GET', path: '/' })

  const expected = await fs.promises.readFile(__filename)

  t.assert.strictEqual(statusCode, 200)
  t.assert.strictEqual(expected.toString(), body.toString())
  t.assert.strictEqual(headers.hello, 'world')
})

test('able to use in onSend hook - Response', async (t) => {
  t.plan(4)

  const fastify = Fastify()

  fastify.get('/', function (request, reply) {
    const stream = fs.createReadStream(__filename)
    reply.send(new Response(Readable.toWeb(stream), {
      status: 500,
      headers: {
        hello: 'world'
      }
    }))
  })

  fastify.addHook('onSend', (request, reply, payload, done) => {
    t.assert.strictEqual(Object.prototype.toString.call(payload), '[object Response]')
    done(null, new Response(payload.body, {
      status: 200,
      headers: payload.headers
    }))
  })

  const {
    statusCode,
    headers,
    body
  } = await fastify.inject({ method: 'GET', path: '/' })

  const expected = await fs.promises.readFile(__filename)

  t.assert.strictEqual(statusCode, 200)
  t.assert.strictEqual(expected.toString(), body.toString())
  t.assert.strictEqual(headers.hello, 'world')
})

test('Error when Response.bodyUsed', async (t) => {
  t.plan(4)

  const expected = await fs.promises.readFile(__filename)

  const fastify = Fastify()

  fastify.get('/', async function (request, reply) {
    const stream = fs.createReadStream(__filename)
    const response = new Response(Readable.toWeb(stream), {
      status: 200,
      headers: {
        hello: 'world'
      }
    })
    const file = await response.text()
    t.assert.strictEqual(expected.toString(), file)
    t.assert.strictEqual(response.bodyUsed, true)
    return reply.send(response)
  })

  const response = await fastify.inject({ method: 'GET', path: '/' })

  t.assert.strictEqual(response.statusCode, 500)
  const body = response.json()
  t.assert.strictEqual(body.code, 'FST_ERR_REP_RESPONSE_BODY_CONSUMED')
})

test('Error when Response.body.locked', async (t) => {
  t.plan(3)

  const fastify = Fastify()

  fastify.get('/', async function (request, reply) {
    const stream = Readable.toWeb(fs.createReadStream(__filename))
    const response = new Response(stream, {
      status: 200,
      headers: {
        hello: 'world'
      }
    })
    stream.getReader()
    t.assert.strictEqual(stream.locked, true)
    return reply.send(response)
  })

  const response = await fastify.inject({ method: 'GET', path: '/' })

  t.assert.strictEqual(response.statusCode, 500)
  const body = response.json()
  t.assert.strictEqual(body.code, 'FST_ERR_REP_READABLE_STREAM_LOCKED')
})

test('Error when ReadableStream.locked', async (t) => {
  t.plan(3)

  const fastify = Fastify()

  fastify.get('/', async function (request, reply) {
    const stream = Readable.toWeb(fs.createReadStream(__filename))
    stream.getReader()
    t.assert.strictEqual(stream.locked, true)
    return reply.send(stream)
  })

  const response = await fastify.inject({ method: 'GET', path: '/' })

  t.assert.strictEqual(response.statusCode, 500)
  const body = response.json()
  t.assert.strictEqual(body.code, 'FST_ERR_REP_READABLE_STREAM_LOCKED')
})

test('allow to pipe with fetch', async (t) => {
  t.plan(2)
  const abortController = new AbortController()
  const { signal } = abortController

  const fastify = Fastify()
  t.after(() => {
    fastify.close()
    abortController.abort()
  })

  fastify.get('/', function (request, reply) {
    return fetch(`${fastify.listeningOrigin}/fetch`, {
      method: 'GET',
      signal
    })
  })

  fastify.get('/fetch', function async (request, reply) {
    reply.code(200).send({ ok: true })
  })

  await fastify.listen()

  const response = await fastify.inject({ method: 'GET', path: '/' })

  t.assert.strictEqual(response.statusCode, 200)
  t.assert.deepStrictEqual(response.json(), { ok: true })
})

test('allow to pipe with undici.fetch', async (t) => {
  t.plan(2)
  const abortController = new AbortController()
  const { signal } = abortController

  const fastify = Fastify()
  t.after(() => {
    fastify.close()
    abortController.abort()
  })

  fastify.get('/', function (request, reply) {
    return undiciFetch(`${fastify.listeningOrigin}/fetch`, {
      method: 'GET',
      signal
    })
  })

  fastify.get('/fetch', function (request, reply) {
    reply.code(200).send({ ok: true })
  })

  await fastify.listen()

  const response = await fastify.inject({ method: 'GET', path: '/' })

  t.assert.strictEqual(response.statusCode, 200)
  t.assert.deepStrictEqual(response.json(), { ok: true })
})

test('WebStream error before headers sent should trigger error handler', async (t) => {
  t.plan(2)

  const fastify = Fastify()

  fastify.get('/', function (request, reply) {
    const stream = new ReadableStream({
      start (controller) {
        controller.error(new Error('stream error'))
      }
    })
    reply.send(stream)
  })

  const response = await fastify.inject({ method: 'GET', path: '/' })

  t.assert.strictEqual(response.statusCode, 500)
  t.assert.strictEqual(response.json().message, 'stream error')
})

test('WebStream error after headers sent should destroy response', (t, done) => {
  t.plan(2)

  const fastify = Fastify()
  t.after(() => fastify.close())

  fastify.get('/', function (request, reply) {
    const stream = new ReadableStream({
      start (controller) {
        controller.enqueue('hello')
      },
      pull (controller) {
        setTimeout(() => {
          controller.error(new Error('stream error'))
        }, 10)
      }
    })
    reply.header('content-type', 'text/plain').send(stream)
  })

  fastify.listen({ port: 0 }, err => {
    t.assert.ifError(err)

    let finished = false
    http.get(`http://localhost:${fastify.server.address().port}`, (res) => {
      res.on('close', () => {
        if (!finished) {
          finished = true
          t.assert.ok('response closed')
          done()
        }
      })
      res.resume()
    })
  })
})

test('WebStream should cancel reader when response is destroyed', (t, done) => {
  t.plan(2)

  const fastify = Fastify()
  t.after(() => fastify.close())

  let readerCancelled = false

  fastify.get('/', function (request, reply) {
    const stream = new ReadableStream({
      start (controller) {
        controller.enqueue('hello')
      },
      pull (controller) {
        return new Promise(() => {})
      },
      cancel () {
        readerCancelled = true
      }
    })
    reply.header('content-type', 'text/plain').send(stream)
  })

  fastify.listen({ port: 0 }, err => {
    t.assert.ifError(err)

    const req = http.get(`http://localhost:${fastify.server.address().port}`, (res) => {
      res.once('data', () => {
        req.destroy()
        setTimeout(() => {
          t.assert.strictEqual(readerCancelled, true)
          done()
        }, 50)
      })
    })
  })
})

test('WebStream should respect backpressure', async (t) => {
  t.plan(3)

  const fastify = Fastify()
  t.after(() => fastify.close())

  let drainEmittedAt = 0
  let secondWriteAt = 0
  let resolveSecondWrite
  const secondWrite = new Promise((resolve) => {
    resolveSecondWrite = resolve
  })

  fastify.get('/', function (request, reply) {
    const raw = reply.raw
    const originalWrite = raw.write.bind(raw)
    const bufferedChunks = []
    let wroteFirstChunk = false

    raw.once('drain', () => {
      for (const bufferedChunk of bufferedChunks) {
        originalWrite(bufferedChunk)
      }
    })

    raw.write = function (chunk, encoding, cb) {
      if (!wroteFirstChunk) {
        wroteFirstChunk = true
        bufferedChunks.push(Buffer.from(chunk))
        sleep(100).then(() => {
          drainEmittedAt = Date.now()
          raw.emit('drain')
        })
        if (typeof cb === 'function') {
          cb()
        }
        return false
      }
      if (!secondWriteAt) {
        secondWriteAt = Date.now()
        resolveSecondWrite()
      }
      return originalWrite(chunk, encoding, cb)
    }

    const stream = new ReadableStream({
      start (controller) {
        controller.enqueue(Buffer.from('chunk-1'))
      },
      pull (controller) {
        controller.enqueue(Buffer.from('chunk-2'))
        controller.close()
      }
    })

    reply.header('content-type', 'text/plain').send(stream)
  })

  await fastify.listen({ port: 0 })

  const response = await undiciFetch(`http://localhost:${fastify.server.address().port}/`)
  const bodyPromise = response.text()

  await secondWrite
  await sleep(120)
  const body = await bodyPromise

  t.assert.strictEqual(response.status, 200)
  t.assert.strictEqual(body, 'chunk-1chunk-2')
  t.assert.ok(secondWriteAt >= drainEmittedAt)
})

test('WebStream should stop reading on drain after response destroy', async (t) => {
  t.plan(2)

  const fastify = Fastify()
  t.after(() => fastify.close())

  let cancelCalled = false
  let resolveCancel
  const cancelPromise = new Promise((resolve) => {
    resolveCancel = resolve
  })

  fastify.get('/', function (request, reply) {
    const raw = reply.raw
    const originalWrite = raw.write.bind(raw)
    let firstWrite = true

    raw.write = function (chunk, encoding, cb) {
      if (firstWrite) {
        firstWrite = false
        if (typeof cb === 'function') {
          cb()
        }
        queueMicrotask(() => {
          raw.destroy()
          raw.emit('drain')
        })
        return false
      }
      return originalWrite(chunk, encoding, cb)
    }

    const stream = new ReadableStream({
      start (controller) {
        controller.enqueue(Buffer.from('chunk-1'))
      },
      pull (controller) {
        controller.enqueue(Buffer.from('chunk-2'))
        controller.close()
      },
      cancel () {
        cancelCalled = true
        resolveCancel()
      }
    })

    reply.header('content-type', 'text/plain').send(stream)
  })

  await new Promise((resolve, reject) => {
    fastify.listen({ port: 0 }, err => {
      if (err) return reject(err)
      resolve()
    })
  })

  await new Promise((resolve, reject) => {
    const req = http.get(`http://localhost:${fastify.server.address().port}/`, (res) => {
      res.once('close', resolve)
      res.resume()
    })
    req.once('error', (err) => {
      if (err.code === 'ECONNRESET') {
        resolve()
      } else {
        reject(err)
      }
    })
  })

  await cancelPromise
  t.assert.ok(true, 'response interrupted as expected')
  t.assert.strictEqual(cancelCalled, true)
})

test('WebStream should warn when headers already sent', async (t) => {
  t.plan(2)

  let warnCalled = false
  const spyLogger = {
    level: 'warn',
    fatal: () => { },
    error: () => { },
    warn: (msg) => {
      if (typeof msg === 'string' && msg.includes('use res.writeHead in stream mode')) {
        warnCalled = true
      }
    },
    info: () => { },
    debug: () => { },
    trace: () => { },
    child: () => spyLogger
  }

  const fastify = Fastify({ loggerInstance: spyLogger })
  t.after(() => fastify.close())

  fastify.get('/', function (request, reply) {
    reply.raw.writeHead(200, { 'content-type': 'text/plain' })
    const stream = new ReadableStream({
      start (controller) {
        controller.enqueue('hello')
        controller.close()
      }
    })
    reply.send(stream)
  })

  await fastify.listen({ port: 0 })

  const response = await fetch(`http://localhost:${fastify.server.address().port}/`)
  t.assert.strictEqual(response.status, 200)
  t.assert.strictEqual(warnCalled, true)
})

function getOnce (agent, port, path) {
  return new Promise((resolve, reject) => {
    const req = http.get({ agent, port, host: '127.0.0.1', path }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks).toString() }))
      res.on('error', reject)
    })
    req.on('error', reject)
  })
}

test('does not forward the content-length of a compressed upstream fetched with fetch()', { timeout: 10000 }, async (t) => {
  const zlib = require('node:zlib')
  const decoded = 'A'.repeat(1000) + 'HTTP/1.1 200 OK\r\ncontent-length: 4\r\n\r\nevil'
  const encoded = zlib.gzipSync(decoded)

  const upstream = http.createServer((req, res) => {
    res.writeHead(200, {
      'content-type': 'text/plain',
      'content-encoding': 'gzip',
      'content-length': encoded.length
    })
    res.end(encoded)
  })
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  t.after(() => upstream.close())

  const fastify = Fastify()
  fastify.get('/proxy', () => undiciFetch(`http://127.0.0.1:${upstream.address().port}/`))
  fastify.get('/next', (request, reply) => reply.type('text/plain').send('next'))
  await fastify.listen({ port: 0, host: '127.0.0.1' })
  t.after(() => fastify.close())

  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
  t.after(() => agent.destroy())
  const port = fastify.server.address().port

  const proxied = await getOnce(agent, port, '/proxy')
  t.assert.strictEqual(proxied.headers['content-length'], undefined)
  t.assert.strictEqual(proxied.headers['transfer-encoding'], 'chunked')
  t.assert.strictEqual(proxied.body, decoded)

  const next = await getOnce(agent, port, '/next')
  t.assert.strictEqual(next.body, 'next')
})

test('does not forward hop-by-hop headers from a Response', { timeout: 10000 }, async (t) => {
  const fastify = Fastify()
  fastify.get('/proxy', () => new Response('hello', {
    headers: {
      'content-type': 'text/plain',
      'transfer-encoding': 'gzip',
      connection: 'keep-alive',
      'keep-alive': 'timeout=1000',
      'proxy-connection': 'keep-alive',
      te: 'trailers',
      upgrade: 'h2c',
      hello: 'world'
    }
  }))
  fastify.get('/next', (request, reply) => reply.type('text/plain').send('next'))
  await fastify.listen({ port: 0, host: '127.0.0.1' })
  t.after(() => fastify.close())

  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
  t.after(() => agent.destroy())
  const port = fastify.server.address().port

  const proxied = await getOnce(agent, port, '/proxy')
  t.assert.strictEqual(proxied.headers['transfer-encoding'], 'chunked')
  t.assert.notStrictEqual(proxied.headers['keep-alive'], 'timeout=1000')
  t.assert.strictEqual(proxied.headers['proxy-connection'], undefined)
  t.assert.strictEqual(proxied.headers.te, undefined)
  t.assert.strictEqual(proxied.headers.upgrade, undefined)
  t.assert.strictEqual(proxied.headers.hello, 'world')
  t.assert.strictEqual(proxied.body, 'hello')

  const next = await getOnce(agent, port, '/next')
  t.assert.strictEqual(next.body, 'next')
})

test('keeps the content-length of an uncompressed Response', async (t) => {
  t.plan(2)
  const fastify = Fastify()
  fastify.get('/', () => new Response('hello', { headers: { 'content-length': '5' } }))

  const res = await fastify.inject('/')
  t.assert.strictEqual(res.headers['content-length'], '5')
  t.assert.strictEqual(res.body, 'hello')
})

test('keeps the content-length of a compressed Response without a body', async (t) => {
  t.plan(1)
  const fastify = Fastify()
  fastify.head('/', () => new Response(null, {
    headers: { 'content-encoding': 'gzip', 'content-length': '42' }
  }))

  const res = await fastify.inject({ method: 'HEAD', url: '/' })
  t.assert.strictEqual(res.headers['content-length'], '42')
})

test('keeps the content-length of a Response with identity content-encoding', async (t) => {
  t.plan(1)
  const fastify = Fastify()
  fastify.get('/', () => new Response('hello', {
    headers: { 'content-encoding': 'identity', 'content-length': '5' }
  }))

  const res = await fastify.inject('/')
  t.assert.strictEqual(res.headers['content-length'], '5')
})

test('WebStream invalid chunk before headers sent triggers error handler and cancels stream', async (t) => {
  t.plan(4)

  let cancelReason = null
  const { promise: cancelPromise, resolve: resolveCancel } = Promise.withResolvers()
  const fastify = Fastify()

  fastify.get('/', function (request, reply) {
    const stream = new ReadableStream({
      start (controller) {
        controller.enqueue({ invalid: true })
      },
      cancel (reason) {
        cancelReason = reason
        resolveCancel()
      }
    })
    reply.send(stream)
  })

  const response = await fastify.inject({ method: 'GET', path: '/' })
  await cancelPromise

  t.assert.strictEqual(response.statusCode, 500)
  t.assert.strictEqual(response.json().code, 'ERR_INVALID_ARG_TYPE')
  t.assert.ok(cancelReason instanceof TypeError)
  t.assert.strictEqual(cancelReason.code, 'ERR_INVALID_ARG_TYPE')
})

test('Response wrapping WebStream with invalid first chunk returns 500 and cancels stream', async (t) => {
  t.plan(3)

  let cancelReason = null
  const { promise: cancelPromise, resolve: resolveCancel } = Promise.withResolvers()
  const fastify = Fastify()

  fastify.get('/', function () {
    const stream = new ReadableStream({
      start (controller) {
        controller.enqueue({ invalid: true })
      },
      cancel (reason) {
        cancelReason = reason
        resolveCancel()
      }
    })
    return new Response(stream, {
      status: 201,
      headers: { 'content-type': 'text/plain' }
    })
  })

  const response = await fastify.inject({ method: 'GET', path: '/' })
  await cancelPromise

  t.assert.strictEqual(response.statusCode, 500)
  t.assert.strictEqual(response.json().code, 'ERR_INVALID_ARG_TYPE')
  t.assert.strictEqual(cancelReason.code, 'ERR_INVALID_ARG_TYPE')
})

test('WebStream invalid chunk after headers sent logs error, cancels stream, and destroys response', async (t) => {
  t.plan(5)

  let loggedError = null
  let cancelReason = null
  const { promise: logPromise, resolve: resolveLog } = Promise.withResolvers()
  const { promise: cancelPromise, resolve: resolveCancel } = Promise.withResolvers()

  const fastify = Fastify({
    logController: new class extends LogController {
      streamError (error) {
        loggedError = error
        resolveLog()
      }
    }()
  })
  t.after(() => fastify.close())

  fastify.get('/stream', function (request, reply) {
    let count = 0
    const stream = new ReadableStream({
      pull (controller) {
        if (count++ === 0) {
          controller.enqueue('chunk-1')
        } else {
          controller.enqueue({ invalid: true })
        }
      },
      cancel (reason) {
        cancelReason = reason
        resolveCancel()
      }
    })
    reply.header('content-type', 'text/plain').send(stream)
  })

  fastify.get('/after', async () => ({ ok: true }))

  await fastify.listen({ port: 0, host: '127.0.0.1' })

  const baseUrl = `http://127.0.0.1:${fastify.server.address().port}`
  const closed = await new Promise((resolve, reject) => {
    const req = http.get(`${baseUrl}/stream`, (res) => {
      res.resume()
      res.on('close', () => resolve(true))
    })
    req.on('error', () => resolve(true))
    const timer = setTimeout(() => reject(new Error('response hung')), 2000)
    t.after(() => clearTimeout(timer))
  })

  await Promise.all([logPromise, cancelPromise])

  t.assert.strictEqual(closed, true)
  t.assert.strictEqual(loggedError.code, 'ERR_INVALID_ARG_TYPE')
  t.assert.strictEqual(cancelReason.code, 'ERR_INVALID_ARG_TYPE')

  const afterRes = await fetch(`${baseUrl}/after`)
  t.assert.strictEqual(afterRes.status, 200)
  t.assert.deepStrictEqual(await afterRes.json(), { ok: true })
})

test('WebStream sync-throwing trailer before headers sent returns 500 and clears trailer headers', async (t) => {
  t.plan(6)

  let trailerCalls = 0
  const fastify = Fastify()

  fastify.get('/', function (request, reply) {
    reply.trailer('x-boom', function () {
      trailerCalls++
      throw new Error('trailer boom')
    })
    const stream = new ReadableStream({
      start (controller) {
        controller.close()
      }
    })
    reply.send(stream)
  })

  const response = await fastify.inject({ method: 'GET', path: '/' })

  t.assert.strictEqual(response.statusCode, 500)
  t.assert.strictEqual(response.json().message, 'trailer boom')
  t.assert.strictEqual(response.headers['transfer-encoding'], undefined)
  t.assert.strictEqual(response.headers.trailer, undefined)
  t.assert.deepStrictEqual(response.trailers, {})
  t.assert.strictEqual(trailerCalls, 1)
})

test('WebStream sync-throwing trailer after headers sent logs streamError and closes response', async (t) => {
  t.plan(4)

  let loggedError = null
  const { promise: logPromise, resolve: resolveLog } = Promise.withResolvers()

  const fastify = Fastify({
    logController: new class extends LogController {
      streamError (error) {
        loggedError = error
        resolveLog()
      }
    }()
  })
  t.after(() => fastify.close())

  fastify.get('/stream', function (request, reply) {
    reply.trailer('x-boom', function () {
      throw new Error('trailer boom')
    })
    const stream = new ReadableStream({
      start (controller) {
        controller.enqueue('hello')
        controller.close()
      }
    })
    reply.header('content-type', 'text/plain').send(stream)
  })

  fastify.get('/after', async () => ({ ok: true }))

  await fastify.listen({ port: 0, host: '127.0.0.1' })

  const baseUrl = `http://127.0.0.1:${fastify.server.address().port}`
  const closed = await new Promise((resolve, reject) => {
    const req = http.get(`${baseUrl}/stream`, (res) => {
      res.resume()
      res.on('close', () => resolve(true))
      res.on('error', () => resolve(true))
    })
    req.on('error', () => resolve(true))
    const timer = setTimeout(() => reject(new Error('response hung')), 2000)
    t.after(() => clearTimeout(timer))
  })

  await logPromise

  t.assert.strictEqual(closed, true)
  t.assert.strictEqual(loggedError.message, 'trailer boom')

  const afterRes = await fetch(`${baseUrl}/after`)
  t.assert.strictEqual(afterRes.status, 200)
  t.assert.deepStrictEqual(await afterRes.json(), { ok: true })
})

test('WebStream error before headers sent clears trailer state and skips trailer callbacks', async (t) => {
  t.plan(5)

  let trailerCalled = false
  const fastify = Fastify()

  fastify.get('/', function (request, reply) {
    reply.trailer('x-sig', function (reply, payload, done) {
      trailerCalled = true
      done(null, 'sig')
    })
    const stream = new ReadableStream({
      start (controller) {
        controller.error(new Error('stream boom'))
      }
    })
    reply.send(stream)
  })

  const response = await fastify.inject({ method: 'GET', path: '/' })

  t.assert.strictEqual(response.statusCode, 500)
  t.assert.strictEqual(response.json().message, 'stream boom')
  t.assert.strictEqual(trailerCalled, false)
  t.assert.strictEqual(response.headers['transfer-encoding'], undefined)
  t.assert.strictEqual(response.headers.trailer, undefined)
})

test('WebStream does not run trailer callbacks when response is destroyed while read is pending', async (t) => {
  t.plan(2)

  let trailerCalled = false
  let cancelCalled = false
  const { promise: cancelPromise, resolve: resolveCancel } = Promise.withResolvers()

  const fastify = Fastify()
  t.after(() => fastify.close())

  fastify.get('/', function (request, reply) {
    reply.trailer('x-test', function (reply, payload, done) {
      trailerCalled = true
      done(null, 'val')
    })
    const stream = new ReadableStream({
      start (controller) {
        controller.enqueue('hello')
      },
      pull () {
        return new Promise(() => {})
      },
      cancel () {
        cancelCalled = true
        resolveCancel()
      }
    })
    reply.header('content-type', 'text/plain').send(stream)
  })

  await fastify.listen({ port: 0, host: '127.0.0.1' })

  await new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${fastify.server.address().port}/`, (res) => {
      res.once('data', () => {
        req.destroy()
        resolve()
      })
    })
    req.on('error', () => {})
  })

  await cancelPromise
  await sleep(50)

  t.assert.strictEqual(cancelCalled, true)
  t.assert.strictEqual(trailerCalled, false)
})

test('WebStream cancels reader when response is destroyed synchronously before read resolves', async (t) => {
  t.plan(2)

  let cancelCalled = false
  const { promise: cancelPromise, resolve: resolveCancel } = Promise.withResolvers()
  const fastify = Fastify()

  fastify.get('/', function (request, reply) {
    const stream = new ReadableStream({
      start (controller) {
        controller.enqueue('hello')
      },
      cancel () {
        cancelCalled = true
        resolveCancel()
      }
    })
    reply.send(stream)
    reply.raw.destroy()
  })

  await t.assert.rejects(
    () => fastify.inject({ method: 'GET', path: '/' }),
    { message: 'response destroyed before completion' }
  )
  await cancelPromise

  t.assert.strictEqual(cancelCalled, true)
})

test('WebStream skips trailers when response is destroyed synchronously before closed stream resolves', async (t) => {
  t.plan(2)

  let trailerCalled = false
  const fastify = Fastify()

  fastify.get('/', function (request, reply) {
    reply.trailer('x-test', function (reply, payload, done) {
      trailerCalled = true
      done(null, 'val')
    })
    const stream = new ReadableStream({
      start (controller) {
        controller.close()
      }
    })
    reply.send(stream)
    reply.raw.destroy()
  })

  await t.assert.rejects(
    () => fastify.inject({ method: 'GET', path: '/' }),
    { message: 'response destroyed before completion' }
  )
  await sleep(20)

  t.assert.strictEqual(trailerCalled, false)
})

test('WebStream removes drain listener and cancels stream when response closes under backpressure', async (t) => {
  t.plan(3)

  let cancelCalled = false
  let capturedRaw = null
  let pullCount = 0
  const { promise: writePromise, resolve: resolveWrite } = Promise.withResolvers()
  const { promise: cancelPromise, resolve: resolveCancel } = Promise.withResolvers()

  const fastify = Fastify()
  t.after(() => fastify.close())

  fastify.get('/', function (request, reply) {
    const raw = reply.raw
    capturedRaw = raw
    raw.write = function () {
      resolveWrite()
      return false
    }

    const stream = new ReadableStream({
      pull (controller) {
        pullCount++
        controller.enqueue(Buffer.from(`chunk-${pullCount}`))
      },
      cancel () {
        cancelCalled = true
        resolveCancel()
      }
    }, { highWaterMark: 0 })

    reply.header('content-type', 'text/plain').send(stream)
  })

  await fastify.listen({ port: 0, host: '127.0.0.1' })

  const req = http.get(`http://127.0.0.1:${fastify.server.address().port}/`)
  req.on('error', () => {})

  await writePromise
  req.destroy()
  await cancelPromise

  t.assert.strictEqual(cancelCalled, true)
  t.assert.strictEqual(capturedRaw.listenerCount('drain'), 0)
  t.assert.strictEqual(pullCount, 1)
})

test('WebStream error while waiting for drain logs error, removes drain listener, and destroys response immediately', async (t) => {
  t.plan(5)

  let loggedError = null
  let capturedRaw = null
  let streamController = null
  const { promise: writePromise, resolve: resolveWrite } = Promise.withResolvers()
  const { promise: logPromise, resolve: resolveLog } = Promise.withResolvers()

  const fastify = Fastify({
    logController: new class extends LogController {
      streamError (error) {
        loggedError = error
        resolveLog()
      }
    }()
  })
  t.after(() => fastify.close())

  fastify.get('/stream', function (request, reply) {
    const raw = reply.raw
    capturedRaw = raw
    raw.write = function () {
      raw.flushHeaders()
      resolveWrite()
      return false
    }

    const stream = new ReadableStream({
      start (controller) {
        streamController = controller
        controller.enqueue(Buffer.from('chunk-1'))
      }
    })

    reply.header('content-type', 'text/plain').send(stream)
  })

  fastify.get('/after', async () => ({ ok: true }))

  await fastify.listen({ port: 0, host: '127.0.0.1' })

  const baseUrl = `http://127.0.0.1:${fastify.server.address().port}`
  const closedPromise = new Promise((resolve, reject) => {
    const req = http.get(`${baseUrl}/stream`, (res) => {
      res.resume()
      res.on('close', () => resolve(true))
    })
    req.on('error', () => resolve(true))
    const timer = setTimeout(() => reject(new Error('response hung waiting for drain')), 2000)
    t.after(() => clearTimeout(timer))
  })

  await writePromise
  streamController.error(new Error('mid-drain boom'))

  const [closed] = await Promise.all([closedPromise, logPromise])

  t.assert.strictEqual(closed, true)
  t.assert.strictEqual(loggedError.message, 'mid-drain boom')
  t.assert.strictEqual(capturedRaw.listenerCount('drain'), 0)

  const afterRes = await fetch(`${baseUrl}/after`)
  t.assert.strictEqual(afterRes.status, 200)
  t.assert.deepStrictEqual(await afterRes.json(), { ok: true })
})

test('WebStream falsy error before headers sent normalizes to FST_ERR_SEND_UNDEFINED_ERR', async (t) => {
  t.plan(2)

  const fastify = Fastify()

  fastify.get('/', function (request, reply) {
    const stream = new ReadableStream({
      start (controller) {
        controller.error()
      }
    })
    reply.send(stream)
  })

  const response = await fastify.inject({ method: 'GET', path: '/' })

  t.assert.strictEqual(response.statusCode, 500)
  t.assert.strictEqual(response.json().code, 'FST_ERR_SEND_UNDEFINED_ERR')
})

test('WebStream falsy error after headers sent normalizes to FST_ERR_SEND_UNDEFINED_ERR', async (t) => {
  t.plan(4)

  let loggedError = null
  const { promise: logPromise, resolve: resolveLog } = Promise.withResolvers()

  const fastify = Fastify({
    logController: new class extends LogController {
      streamError (error) {
        loggedError = error
        resolveLog()
      }
    }()
  })
  t.after(() => fastify.close())

  fastify.get('/stream', function (request, reply) {
    let count = 0
    const stream = new ReadableStream({
      pull (controller) {
        if (count++ === 0) {
          controller.enqueue('hello')
        } else {
          controller.error()
        }
      }
    })
    reply.header('content-type', 'text/plain').send(stream)
  })

  fastify.get('/after', async () => ({ ok: true }))

  await fastify.listen({ port: 0, host: '127.0.0.1' })

  const baseUrl = `http://127.0.0.1:${fastify.server.address().port}`
  const closed = await new Promise((resolve, reject) => {
    const req = http.get(`${baseUrl}/stream`, (res) => {
      res.resume()
      res.on('close', () => resolve(true))
    })
    req.on('error', () => resolve(true))
    const timer = setTimeout(() => reject(new Error('response hung')), 2000)
    t.after(() => clearTimeout(timer))
  })

  await logPromise

  t.assert.strictEqual(closed, true)
  t.assert.strictEqual(loggedError.code, 'FST_ERR_SEND_UNDEFINED_ERR')

  const afterRes = await fetch(`${baseUrl}/after`)
  t.assert.strictEqual(afterRes.status, 200)
  t.assert.deepStrictEqual(await afterRes.json(), { ok: true })
})

test('WebStream error on destroyed response before headers sent skips error handler', async (t) => {
  t.plan(4)

  let errorHandlerCalled = false
  let loggedError = null
  const { promise: logPromise, resolve: resolveLog } = Promise.withResolvers()
  const { promise: gatePromise, reject: rejectGate } = Promise.withResolvers()

  const fastify = Fastify({
    logController: new class extends LogController {
      streamError (error) {
        loggedError = error
        resolveLog()
      }
    }()
  })

  fastify.setErrorHandler(() => {
    errorHandlerCalled = true
  })

  fastify.get('/', function (request, reply) {
    const stream = new ReadableStream({
      pull () {
        return gatePromise
      }
    })
    reply.send(stream)
    reply.raw.destroy()
    rejectGate(new Error('late stream error'))
  })

  await t.assert.rejects(
    () => fastify.inject({ method: 'GET', path: '/' }),
    { message: 'response destroyed before completion' }
  )
  await logPromise

  t.assert.strictEqual(errorHandlerCalled, false)
  t.assert.ok(loggedError instanceof Error)
  t.assert.strictEqual(loggedError.message, 'late stream error')
})

test('WebStream invalid chunk over HTTP/2 closes stream cleanly without breaking session', async (t) => {
  t.plan(3)

  let loggedError = null
  let cancelReason = null
  const { promise: logPromise, resolve: resolveLog } = Promise.withResolvers()
  const { promise: cancelPromise, resolve: resolveCancel } = Promise.withResolvers()

  const fastify = Fastify({
    http2: true,
    logController: new class extends LogController {
      streamError (error) {
        loggedError = error
        resolveLog()
      }
    }()
  })

  fastify.get('/stream', function (request, reply) {
    let count = 0
    const stream = new ReadableStream({
      pull (controller) {
        if (count++ === 0) {
          controller.enqueue('hello')
        } else {
          controller.enqueue({ invalid: true })
        }
      },
      cancel (reason) {
        cancelReason = reason
        resolveCancel()
      }
    })
    reply.header('content-type', 'text/plain').send(stream)
  })

  fastify.get('/after', async () => 'ok')

  await fastify.listen({ port: 0, host: '127.0.0.1' })

  const client = http2.connect(`http://127.0.0.1:${fastify.server.address().port}`)
  t.after(async () => {
    client.destroy()
    await fastify.close()
  })

  await new Promise((resolve) => {
    const req = client.request({ ':path': '/stream' })
    req.resume()
    req.on('error', () => {})
    req.on('close', resolve)
    req.end()
  })

  await Promise.all([logPromise, cancelPromise])

  t.assert.strictEqual(loggedError.code, 'ERR_INVALID_ARG_TYPE')
  t.assert.strictEqual(cancelReason.code, 'ERR_INVALID_ARG_TYPE')

  const afterBody = await new Promise((resolve, reject) => {
    const req = client.request({ ':path': '/after' })
    let data = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => { data += chunk })
    req.on('end', () => resolve(data))
    req.on('error', reject)
    req.end()
  })
  t.assert.strictEqual(afterBody, 'ok')
})
