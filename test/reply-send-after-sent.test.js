'use strict'

const { test } = require('node:test')
const fs = require('node:fs')
const Fastify = require('..')

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('a stream returned by an async handler after reply.send() is released', async (t) => {
  t.plan(3)

  const fastify = Fastify()
  t.after(() => fastify.close())

  let stream
  fastify.get('/', async (request, reply) => {
    reply.send('first')
    stream = fs.createReadStream(__filename)
    return stream
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 200)
  t.assert.strictEqual(res.payload, 'first')
  t.assert.strictEqual(stream.destroyed, true, 'the stream that is not sent must be released')
})

test('a failing stream returned by an async handler after reply.send() does not crash the process', async (t) => {
  t.plan(2)

  const fastify = Fastify()
  t.after(() => fastify.close())

  fastify.get('/', async (request, reply) => {
    reply.send('first')
    // A missing file makes the stream emit 'error' on its own. Nothing is
    // going to read it, so the error used to be left unhandled.
    return fs.createReadStream('/this-file-does-not-exist')
  })
  fastify.get('/ok', async () => 'fine')

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.payload, 'first')

  // Give the stream error a chance to surface before checking the server.
  await wait(50)
  const ok = await fastify.inject({ method: 'GET', url: '/ok' })
  t.assert.strictEqual(ok.statusCode, 200)
})

test('a stream sent with reply.send() after the reply was sent is released', async (t) => {
  t.plan(2)

  const fastify = Fastify()
  t.after(() => fastify.close())

  let stream
  fastify.get('/', function (request, reply) {
    reply.send('first')
    stream = fs.createReadStream(__filename)
    reply.send(stream)
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.payload, 'first')
  t.assert.strictEqual(stream.destroyed, true, 'the stream that is not sent must be released')
})

test('a web stream returned by an async handler after reply.send() is cancelled', async (t) => {
  t.plan(2)

  const fastify = Fastify()
  t.after(() => fastify.close())

  let cancelled = false
  fastify.get('/', async (request, reply) => {
    reply.send('first')
    return new ReadableStream({ cancel () { cancelled = true } })
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.payload, 'first')
  t.assert.strictEqual(cancelled, true, 'the web stream that is not sent must be cancelled')
})

test('a stream sent through a hijacked reply is left to the application', async (t) => {
  t.plan(1)

  const fastify = Fastify()
  t.after(() => fastify.close())

  let stream
  fastify.get('/', function (request, reply) {
    reply.hijack()
    stream = fs.createReadStream(__filename)
    // The application owns a hijacked request and may still use the stream.
    reply.send(stream)
    reply.raw.end('hijacked')
  })

  await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(stream.destroyed, false, 'a hijacked reply must not release the stream')
  stream.destroy()
})
