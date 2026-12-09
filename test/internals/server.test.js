'use strict'

const { test } = require('node:test')
const proxyquire = require('proxyquire')

const Fastify = require('../../fastify')
const { createServer } = require('../../lib/server')
const { kState } = require('../../lib/symbols')

const handler = (req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ data: 'Hello World!' }))
}

test('start listening', async t => {
  t.plan(1)
  const { server, listen } = createServer({}, handler)
  t.after(() => server.close())
  await listen.call(Fastify(), { port: 0, host: 'localhost' })
  t.assert.ok(server.listening, 'the server is listening')
})

test('DNS errors does not stop the main server on localhost - promise interface', async t => {
  t.plan(1)
  const { createServer } = proxyquire('../../lib/server', {
    'node:dns': {
      lookup: (hostname, options, cb) => {
        cb(new Error('DNS error'))
      }
    }
  })
  const { server, listen } = createServer({}, handler)
  t.after(() => server.close())
  await listen.call(Fastify(), { port: 0, host: 'localhost' })
  t.assert.ok(server.listening, 'the DNS error did not stop the server listening')
})

test('DNS errors does not stop the main server on localhost - callback interface', (t, done) => {
  t.plan(2)
  const { createServer } = proxyquire('../../lib/server', {
    'node:dns': {
      lookup: (hostname, options, cb) => {
        cb(new Error('DNS error'))
      }
    }
  })
  const { server, listen } = createServer({}, handler)
  listen.call(Fastify(), { port: 0, host: 'localhost' }, (err) => {
    t.assert.ifError(err)
    server.close()
    t.assert.ok(true, 'server started')
    done()
  })
})

test('DNS returns empty binding', (t, done) => {
  t.plan(2)
  const { createServer } = proxyquire('../../lib/server', {
    'node:dns': {
      lookup: (hostname, options, cb) => {
        cb(null, [])
      }
    }
  })
  const { server, listen } = createServer({}, handler)
  listen.call(Fastify(), { port: 0, host: 'localhost' }, (err) => {
    t.assert.ifError(err)
    server.close()
    t.assert.ok(true, 'server started')
    done()
  })
})

test('DNS returns more than two binding', (t, done) => {
  t.plan(2)
  const { createServer } = proxyquire('../../lib/server', {
    'node:dns': {
      lookup: (hostname, options, cb) => {
        cb(null, [
          { address: '::1', family: 6 },
          { address: '127.0.0.1', family: 4 },
          { address: '0.0.0.0', family: 4 }
        ])
      }
    }
  })
  const { server, listen } = createServer({}, handler)
  listen.call(Fastify(), { port: 0, host: 'localhost' }, (err) => {
    t.assert.ifError(err)
    server.close()
    t.assert.ok(true, 'server started')
    done()
  })
})

test('close during DNS lookup after the main server closed does not throw', async t => {
  t.plan(1)
  const fastify = Fastify()
  const { createServer } = proxyquire('../../lib/server', {
    'node:dns': {
      lookup: (hostname, options, cb) => {
        created.server.close()
        cb(null, [
          { address: '::1', family: 6 },
          { address: '127.0.0.1', family: 4 }
        ])
      }
    }
  })
  const created = createServer({}, handler)
  await created.listen.call(fastify, { port: 0, host: 'localhost' })
  t.assert.strictEqual(created.server.listening, false)
})

test('close during DNS lookup while the main server is bound does not hang listen', async t => {
  t.plan(1)
  const fastify = Fastify()
  const { createServer } = proxyquire('../../lib/server', {
    'node:dns': {
      lookup: (hostname, options, cb) => {
        fastify[kState].closing = true
        cb(null, [
          { address: '::1', family: 6 },
          { address: '127.0.0.1', family: 4 }
        ])
      }
    }
  })
  const { server, listen } = createServer({}, handler)
  t.after(() => server.close())
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, 1000, 'timeout')
  })
  const result = await Promise.race([
    listen.call(fastify, { port: 0, host: 'localhost' }).then(() => 'listened'),
    timeout
  ])
  clearTimeout(timer)
  t.assert.strictEqual(result, 'listened')
})

test('close during DNS lookup skips onListen hooks - promise interface', async t => {
  t.plan(3)
  const fastify = Fastify()
  let hookCalled = false
  fastify.addHook('onListen', function (done) {
    hookCalled = true
    done()
  })
  const { createServer } = proxyquire('../../lib/server', {
    'node:dns': {
      lookup: (hostname, options, cb) => {
        fastify[kState].closing = true
        cb(null, [
          { address: '::1', family: 6 },
          { address: '127.0.0.1', family: 4 }
        ])
      }
    }
  })
  const { server, listen } = createServer({}, handler)
  t.after(() => server.close())
  await listen.call(fastify, { port: 0, host: 'localhost' })
  await new Promise((resolve) => setImmediate(resolve))
  t.assert.strictEqual(hookCalled, false)
  t.assert.strictEqual(fastify[kState].listening, true)
  await t.assert.rejects(
    listen.call(fastify, { port: 0, host: 'localhost' }),
    { code: 'FST_ERR_REOPENED_CLOSE_SERVER' }
  )
})

test('close during DNS lookup skips onListen hooks - callback interface', (t, done) => {
  t.plan(3)
  const fastify = Fastify()
  let hookCalled = false
  fastify.addHook('onListen', function (hookDone) {
    hookCalled = true
    hookDone()
  })
  const { createServer } = proxyquire('../../lib/server', {
    'node:dns': {
      lookup: (hostname, options, cb) => {
        fastify[kState].closing = true
        cb(null, [
          { address: '::1', family: 6 },
          { address: '127.0.0.1', family: 4 }
        ])
      }
    }
  })
  const { server, listen } = createServer({}, handler)
  t.after(() => server.close())
  listen.call(fastify, { port: 0, host: 'localhost' }, (err) => {
    t.assert.ifError(err)
    setImmediate(() => {
      t.assert.strictEqual(hookCalled, false)
      t.assert.strictEqual(fastify[kState].listening, true)
      done()
    })
  })
})
