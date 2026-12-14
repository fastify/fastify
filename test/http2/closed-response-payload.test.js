'use strict'

const { test } = require('node:test')
const { once } = require('node:events')
const http2 = require('node:http2')
const { Readable } = require('node:stream')
const Fastify = require('../..')

// A client that resets the stream while the handler is still preparing the
// payload leaves `reply.send()` with an already closed Http2ServerResponse.
// `eos(res, ...)` never fires for that response, so the payload would be
// released only when the process exits.

const RELEASE_TIMEOUT = 2000

function settlesWithin (promise) {
  let timer = null
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(false), RELEASE_TIMEOUT)
  })
  return Promise.race([promise.then(() => true), timeout]).finally(() => clearTimeout(timer))
}

function connect (fastify, t) {
  const client = http2.connect(`http://localhost:${fastify.server.address().port}`)
  client.on('error', () => {})
  // destroy the client first: fastify.close() waits for open http2 sessions
  t.after(() => {
    client.destroy()
    return fastify.close()
  })
  return client
}

// Serves a handler that waits until the client has reset the stream and only
// then calls reply.send(payload).
async function sendAfterReset (t, fastify, createPayload) {
  let signalHandlerStarted
  const handlerStarted = new Promise((resolve) => { signalHandlerStarted = resolve })
  const payloads = []

  fastify.get('/', async (request, reply) => {
    const payload = createPayload()
    payloads.push(payload)
    signalHandlerStarted()
    if (!reply.raw.stream.closed) {
      await once(reply.raw.stream, 'close')
    }
    reply.send(payload)
  })

  await fastify.listen({ port: 0 })
  const client = connect(fastify, t)

  const req = client.request({ ':path': '/' })
  req.on('error', () => {})
  await handlerStarted
  req.close(http2.constants.NGHTTP2_CANCEL)

  return payloads
}

test('destroys a stream payload sent after the http2 stream was reset', async (t) => {
  const fastify = Fastify({ http2: true })

  const payloads = await sendAfterReset(t, fastify, () => new Readable({ read () {} }))
  const payload = payloads[0]

  t.assert.strictEqual(await settlesWithin(once(payload, 'close')), true, 'stream payload was not released')
  t.assert.strictEqual(payload.destroyed, true)
})

test('logs an error the released payload emits instead of crashing', async (t) => {
  const errors = []
  let signalLogged
  const logged = new Promise((resolve) => { signalLogged = resolve })

  class TestLogController extends Fastify.LogController {
    streamError (error, request, reply) {
      errors.push(error)
      signalLogged()
    }
  }

  const fastify = Fastify({ http2: true, logController: new TestLogController() })

  await sendAfterReset(t, fastify, () => {
    const payload = new Readable({ read () {} })
    payload._destroy = (error, done) => done(error || new Error('payload failed after release'))
    return payload
  })

  t.assert.strictEqual(await settlesWithin(logged), true, 'payload error was not logged')
  t.assert.strictEqual(errors.length, 1)
  t.assert.strictEqual(errors[0].message, 'payload failed after release')
})

test('cancels a web stream payload sent after the http2 stream was reset', async (t) => {
  const fastify = Fastify({ http2: true })

  let signalCancelled
  const cancelled = new Promise((resolve) => { signalCancelled = resolve })

  await sendAfterReset(t, fastify, () => new ReadableStream({
    start (controller) {
      controller.enqueue(new TextEncoder().encode('hello'))
    },
    cancel () {
      signalCancelled()
    }
  }))

  t.assert.strictEqual(await settlesWithin(cancelled), true, 'web stream payload was not cancelled')
})
