'use strict'

const http = require('node:http')
const { test } = require('node:test')
const Fastify = require('..')

test('requestTimeout passed to server', t => {
  t.plan(5)

  try {
    Fastify({ requestTimeout: 500.1 })
    t.assert.fail('option must be an integer')
  } catch (err) {
    t.assert.ok(err)
  }

  try {
    Fastify({ requestTimeout: [] })
    t.assert.fail('option must be an integer')
  } catch (err) {
    t.assert.ok(err)
  }

  const httpServer = Fastify({ requestTimeout: 1000 }).server
  t.assert.strictEqual(httpServer.requestTimeout, 1000)

  const httpsServer = Fastify({ requestTimeout: 1000, https: true }).server
  t.assert.strictEqual(httpsServer.requestTimeout, 1000)

  const serverFactory = (handler, _) => {
    const server = http.createServer((req, res) => {
      handler(req, res)
    })
    server.requestTimeout = 5000
    return server
  }
  const customServer = Fastify({ requestTimeout: 4000, serverFactory }).server
  t.assert.strictEqual(customServer.requestTimeout, 5000)
})

test('requestTimeout should be set', async (t) => {
  t.plan(1)

  const initialConfig = Fastify({ requestTimeout: 5000 }).initialConfig
  t.assert.strictEqual(initialConfig.requestTimeout, 5000)
})

test('requestTimeout should report Node default when unset', async (t) => {
  t.plan(1)

  const initialConfig = Fastify().initialConfig
  t.assert.strictEqual(initialConfig.requestTimeout, 300000)
})

test('unset requestTimeout leaves Node default in place on the server', t => {
  t.plan(1)

  const httpServer = Fastify().server
  t.assert.strictEqual(httpServer.requestTimeout, 300000)
})

test('requestTimeout and keepAliveTimeout from http options survive', t => {
  t.plan(3)

  const fastify = Fastify({ http: { requestTimeout: 120000, keepAliveTimeout: 5000 } })
  t.assert.strictEqual(fastify.server.requestTimeout, 120000)
  t.assert.strictEqual(fastify.server.keepAliveTimeout, 5000)
  t.assert.strictEqual(fastify.initialConfig.requestTimeout, 120000)
})

test('explicit requestTimeout wins over http options', t => {
  t.plan(1)

  const httpServer = Fastify({ requestTimeout: 1000, http: { requestTimeout: 120000 } }).server
  t.assert.strictEqual(httpServer.requestTimeout, 1000)
})

test('explicit requestTimeout 0 is the deliberate opt-out and holds a slow body open', async t => {
  const fastify = Fastify({ requestTimeout: 0 })
  fastify.post('/', async () => ({ hello: 'world' }))
  await fastify.listen({ port: 0, host: '127.0.0.1' })

  t.assert.strictEqual(fastify.server.requestTimeout, 0)

  const socket = require('node:net').connect(fastify.server.address().port, '127.0.0.1')
  await new Promise(resolve => socket.once('connect', resolve))
  socket.write('POST / HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 1048576\r\n\r\n' + 'x'.repeat(1024))
  await new Promise(resolve => setTimeout(resolve, 300))
  t.assert.strictEqual(socket.destroyed, false)
  socket.destroy()
  await fastify.close()
})

test('a small explicit requestTimeout is set on the server', async t => {
  const fastify = Fastify({ requestTimeout: 200 })
  fastify.post('/', async () => ({ hello: 'world' }))
  await fastify.listen({ port: 0, host: '127.0.0.1' })
  t.assert.strictEqual(fastify.server.requestTimeout, 200)
  await fastify.close()
})

test('negative timeouts fail config validation', t => {
  t.plan(3)

  t.assert.throws(() => Fastify({ requestTimeout: -1 }))
  t.assert.throws(() => Fastify({ keepAliveTimeout: -1 }))
  t.assert.throws(() => Fastify({ connectionTimeout: -1 }))
})
