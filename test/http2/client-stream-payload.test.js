'use strict'

const { test } = require('node:test')
const { once } = require('node:events')
const http = require('node:http')
const http2 = require('node:http2')
const { Readable } = require('node:stream')
const { setImmediate: immediate } = require('node:timers/promises')
const Fastify = require('../..')

// Once the upstream has sent its whole response, `closed` is true on the
// ClientHttp2Stream even if nothing has read the body yet.

const BODY = 'x'.repeat(30000)

function respond (stream) {
  stream.respond({ ':status': 200 })
  stream.end(BODY)
}

async function closed (stream) {
  while (!stream.closed) {
    await immediate()
  }
}

// Returns a function that requests the upstream and resolves with the
// ClientHttp2Stream once the response headers are received.
async function startUpstream (t, onStream) {
  const upstream = http2.createServer()
  upstream.on('stream', onStream)
  upstream.listen(0, 'localhost')
  await once(upstream, 'listening')

  const client = http2.connect(`http://localhost:${upstream.address().port}`)
  t.after(() => {
    client.destroy()
    upstream.close()
  })

  return async function request () {
    const stream = client.request({ ':path': '/' })
    await once(stream, 'response')
    return stream
  }
}

test('sends a http2 client stream that closed while an async onSend hook was pending', async (t) => {
  const request = await startUpstream(t, respond)
  const fastify = Fastify()
  t.after(() => fastify.close())

  fastify.addHook('onSend', async (req, reply, payload) => {
    await closed(payload)
    return payload
  })
  fastify.get('/', async () => request())

  const response = await fetch(await fastify.listen({ port: 0 }))
  t.assert.strictEqual(response.status, 200)
  t.assert.strictEqual(await response.text(), BODY)
})

test('sends a http2 client stream that closed before reply.send', async (t) => {
  const request = await startUpstream(t, respond)
  const fastify = Fastify()
  t.after(() => fastify.close())

  let stream
  fastify.get('/', async (req, reply) => {
    stream = await request()
    await closed(stream)
    return reply.send(stream)
  })

  const response = await fetch(await fastify.listen({ port: 0 }))
  t.assert.strictEqual(response.status, 200)
  t.assert.strictEqual(await response.text(), BODY)
  t.assert.strictEqual(stream.destroyed, true)
})

test('sends the trailers after a http2 client stream that closed before reply.send', async (t) => {
  const request = await startUpstream(t, respond)
  const fastify = Fastify()
  t.after(() => fastify.close())

  fastify.get('/', async (req, reply) => {
    const stream = await request()
    await closed(stream)
    reply.trailer('x-trailer', async () => 'done')
    return reply.send(stream)
  })

  const response = await fastify.inject('/')
  t.assert.strictEqual(response.statusCode, 200)
  t.assert.strictEqual(response.body, BODY)
  t.assert.strictEqual(response.trailers['x-trailer'], 'done')
})

test('replies with a 500 when the http2 client stream is reset while an async onSend hook is pending', async (t) => {
  const request = await startUpstream(t, (stream) => {
    stream.on('error', () => {})
    stream.respond({ ':status': 200 })
    stream.write('partial')
    stream.destroy(new Error('kaboom'))
  })
  const fastify = Fastify()
  t.after(() => fastify.close())

  fastify.addHook('onSend', async (req, reply, payload) => {
    if (typeof payload.pipe === 'function') {
      await t.assert.rejects(once(payload, 'close'), { code: 'ERR_HTTP2_STREAM_ERROR' })
    }
    return payload
  })
  fastify.get('/', async () => request())

  const response = await fetch(await fastify.listen({ port: 0 }))
  t.assert.strictEqual(response.status, 500)
  t.assert.strictEqual((await response.json()).code, 'ERR_HTTP2_STREAM_ERROR')
})

test('replies with a 500 when a closed http2 client stream is destroyed before reply.send', async (t) => {
  const request = await startUpstream(t, respond)
  const fastify = Fastify()
  t.after(() => fastify.close())

  fastify.get('/', async (req, reply) => {
    const stream = await request()
    await closed(stream)
    stream.destroy(new Error('kaboom'))
    return reply.send(stream)
  })

  const response = await fetch(await fastify.listen({ port: 0 }))
  t.assert.strictEqual(response.status, 500)
  t.assert.strictEqual((await response.json()).message, 'kaboom')
})

test('aborts the response when a closed http2 client stream is destroyed while its body is sent', async (t) => {
  const request = await startUpstream(t, respond)
  const fastify = Fastify()
  t.after(() => fastify.close())

  fastify.get('/', async (req, reply) => {
    const stream = await request()
    await closed(stream)
    reply.raw.once('pipe', () => {
      stream.once('data', () => stream.destroy(new Error('kaboom')))
    })
    return reply.send(stream)
  })

  const response = await fetch(await fastify.listen({ port: 0 }))
  t.assert.strictEqual(response.status, 200)
  await t.assert.rejects(response.text())
})

test('releases a closed http2 client stream when the client disconnects', async (t) => {
  const request = await startUpstream(t, respond)
  const fastify = Fastify()
  t.after(() => fastify.close())

  const { promise: released, resolve: onRelease } = Promise.withResolvers()
  fastify.get('/', async (req, reply) => {
    const stream = await request()
    stream.once('close', onRelease)
    await closed(stream)
    clientRequest.destroy()
    await once(reply.raw, 'close')
    return reply.send(stream)
  })

  await fastify.listen({ port: 0 })
  const clientRequest = http.get({ port: fastify.server.address().port, host: 'localhost' })
  clientRequest.on('error', () => {})
  await released
})

// Newer versions of Node.js do not report a premature close for the streams
// above. This one does it on every version, as its end is not known yet.
class ClosedStream extends Readable {
  rstCode = 0
  get closed () { return true }
}

test('sends a stream that reports to be closed before its end', async (t) => {
  const fastify = Fastify()
  t.after(() => fastify.close())

  fastify.get('/', async () => new ClosedStream({
    read () {
      setImmediate(() => {
        this.push(BODY)
        this.push(null)
      })
    }
  }))

  const response = await fastify.inject('/')
  t.assert.strictEqual(response.statusCode, 200)
  t.assert.strictEqual(response.body, BODY)
})

test('replies with a 500 when a stream that reports to be closed is destroyed before its end', async (t) => {
  const fastify = Fastify()
  t.after(() => fastify.close())

  fastify.get('/', async () => new ClosedStream({
    read () {
      setImmediate(() => this.destroy())
    }
  }))

  const response = await fastify.inject('/')
  t.assert.strictEqual(response.statusCode, 500)
  t.assert.strictEqual(response.json().code, 'ERR_STREAM_PREMATURE_CLOSE')
})
