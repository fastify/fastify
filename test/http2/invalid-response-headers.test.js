'use strict'

const { test } = require('node:test')
const Fastify = require('../..')
const h2url = require('h2url')

// An HTTP/2 response keeps the headers given to writeHead() even when Node.js
// throws on one of them. The error fallback retries writeHead() without the
// reply headers, so it has to remove them first, or the retry throws again and
// the exception escapes.

test('http2 answers with an error when a reply header is not allowed', async (t) => {
  t.plan(3)

  const fastify = Fastify({ http2: true })
  fastify.get('/', (request, reply) => {
    reply.header('keep-alive', 'timeout=5')
    reply.send({ hello: 'world' })
  })
  t.after(() => fastify.close())

  await fastify.listen({ port: 0 })

  const url = `http://localhost:${fastify.server.address().port}`
  const res = await h2url.concat({ url })

  t.assert.strictEqual(res.headers[':status'], 500)
  t.assert.strictEqual(res.headers['keep-alive'], undefined)
  t.assert.strictEqual(JSON.parse(res.body).code, 'ERR_HTTP2_INVALID_CONNECTION_HEADERS')
})

test('http2 answers with an error when the headers of an error are not allowed', async (t) => {
  t.plan(3)

  const fastify = Fastify({ http2: true })
  fastify.get('/', async () => {
    // for example an undici ResponseError, which holds the upstream headers
    const error = new Error('upstream failed')
    error.statusCode = 502
    error.headers = { connection: 'keep-alive', 'keep-alive': 'timeout=5' }
    throw error
  })
  t.after(() => fastify.close())

  await fastify.listen({ port: 0 })

  const url = `http://localhost:${fastify.server.address().port}`
  const res = await h2url.concat({ url })

  t.assert.strictEqual(res.headers[':status'], 502)
  t.assert.strictEqual(res.headers['keep-alive'], undefined)
  t.assert.strictEqual(JSON.parse(res.body).code, 'ERR_HTTP2_INVALID_CONNECTION_HEADERS')
})

test('http2 answers with an error when a reply header has several values', async (t) => {
  t.plan(2)

  const fastify = Fastify({ http2: true })
  fastify.get('/', (request, reply) => {
    // a single-value header with several values, as an upstream can send
    reply.header('age', ['1', '2'])
    reply.send({ hello: 'world' })
  })
  t.after(() => fastify.close())

  await fastify.listen({ port: 0 })

  const url = `http://localhost:${fastify.server.address().port}`
  const res = await h2url.concat({ url })

  t.assert.strictEqual(res.headers[':status'], 500)
  t.assert.strictEqual(JSON.parse(res.body).code, 'ERR_HTTP2_HEADER_SINGLE_VALUE')
})
