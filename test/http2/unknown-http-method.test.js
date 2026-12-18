'use strict'

const { test } = require('node:test')
const Fastify = require('../..')
const { LogController } = require('../../lib/log-controller')
const h2url = require('h2url')
const msg = { hello: 'world' }

test('http2 unknown http method', async t => {
  const fastify = Fastify({
    http2: true
  })

  fastify.get('/', function (req, reply) {
    reply.code(200).send(msg)
  })

  t.after(() => { fastify.close() })
  await fastify.listen({ port: 0 })

  await t.test('http UNKNOWN_METHOD request', async (t) => {
    t.plan(2)

    const url = `http://localhost:${fastify.server.address().port}`
    const res = await h2url.concat({ url, method: 'UNKNOWN_METHOD' })

    t.assert.strictEqual(res.headers[':status'], 404)
    t.assert.deepStrictEqual(JSON.parse(res.body), {
      message: 'Route UNKNOWN_METHOD:/ not found',
      error: 'Not Found',
      statusCode: 404
    })
  })
})

test('http2 unknown http method runs the hooks and the matching not-found handler', async t => {
  const calls = []
  const fastify = Fastify({
    http2: true,
    logController: new class extends LogController {
      fourOhFourFallback () {
        calls.push('fourOhFourFallback')
      }
    }()
  })

  fastify.addHook('onRequest', async (req) => { calls.push(`onRequest ${req.method}`) })
  fastify.addHook('onResponse', async () => { calls.push('onResponse') })
  fastify.setNotFoundHandler((req, reply) => {
    reply.code(404).send('root not found')
  })
  fastify.register(async (instance) => {
    instance.setNotFoundHandler((req, reply) => {
      reply.code(404).send('prefix not found')
    })
  }, { prefix: '/prefix' })

  t.after(() => { fastify.close() })
  await fastify.listen({ port: 0 })

  const url = `http://localhost:${fastify.server.address().port}`

  await t.test('root not-found handler', async (t) => {
    calls.length = 0
    const res = await h2url.concat({ url: `${url}/missing?foo=bar`, method: 'UNKNOWN_METHOD' })

    t.assert.strictEqual(res.headers[':status'], 404)
    t.assert.strictEqual(res.body, 'root not found')
    t.assert.deepStrictEqual(calls, ['onRequest UNKNOWN_METHOD', 'onResponse'])
  })

  await t.test('encapsulated not-found handler', async (t) => {
    calls.length = 0
    const res = await h2url.concat({ url: `${url}/prefix/missing`, method: 'UNKNOWN_METHOD' })

    t.assert.strictEqual(res.headers[':status'], 404)
    t.assert.strictEqual(res.body, 'prefix not found')
    t.assert.deepStrictEqual(calls, ['onRequest UNKNOWN_METHOD', 'onResponse'])
  })
})
