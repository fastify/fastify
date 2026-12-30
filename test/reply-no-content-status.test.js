'use strict'

const { test } = require('node:test')
const Fastify = require('..')

// RFC 9110 §8.6: a server must not send Content-Length (or Content-Type) in a
// 1xx or 204 response. A bodyless reply must drop these headers even when they
// were set by the handler, a hook, or a forwarded Response, just as a reply
// with a body already does.

test('204 drops a content-length set by the handler', async t => {
  t.plan(3)

  const fastify = Fastify()
  fastify.get('/', (req, reply) => {
    reply.code(204).header('content-length', '5').send()
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 204)
  t.assert.strictEqual(res.headers['content-length'], undefined)
  t.assert.strictEqual(res.headers['content-type'], undefined)
})

test('204 drops a content-type set by the handler', async t => {
  t.plan(3)

  const fastify = Fastify()
  fastify.get('/', (req, reply) => {
    reply.code(204).header('content-type', 'application/json').send()
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 204)
  t.assert.strictEqual(res.headers['content-type'], undefined)
  t.assert.strictEqual(res.headers['content-length'], undefined)
})

test('204 drops a content-length set by an onSend hook', async t => {
  t.plan(2)

  const fastify = Fastify()
  fastify.addHook('onSend', (req, reply, payload, done) => {
    reply.header('content-length', '10')
    done(null, payload)
  })
  fastify.get('/', (req, reply) => {
    reply.code(204).send()
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 204)
  t.assert.strictEqual(res.headers['content-length'], undefined)
})

test('204 drops a content-length copied from a forwarded Response', async t => {
  t.plan(3)

  const fastify = Fastify()
  fastify.get('/', () => {
    return new Response(null, { status: 204, headers: { 'content-length': '0' } })
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 204)
  t.assert.strictEqual(res.headers['content-length'], undefined)
  t.assert.strictEqual(res.headers['content-type'], undefined)
})

test('304 keeps a content-length set by the handler (RFC 9110 allows it)', async t => {
  t.plan(2)

  const fastify = Fastify()
  fastify.get('/', (req, reply) => {
    reply.code(304).header('content-length', '10').send()
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 304)
  t.assert.strictEqual(res.headers['content-length'], '10')
})

test('a bodyless 200 still declares content-length: 0', async t => {
  t.plan(2)

  const fastify = Fastify()
  fastify.get('/', (req, reply) => {
    reply.code(200).send()
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 200)
  t.assert.strictEqual(res.headers['content-length'], '0')
})

test('a bodyless 205 still declares content-length: 0', async t => {
  t.plan(2)

  const fastify = Fastify()
  fastify.get('/', (req, reply) => {
    reply.code(205).send()
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 205)
  t.assert.strictEqual(res.headers['content-length'], '0')
})
