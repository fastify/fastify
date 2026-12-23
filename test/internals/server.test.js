'use strict'

const { test } = require('node:test')
const proxyquire = require('proxyquire')

const Fastify = require('../../fastify')
const { createServer } = require('../../lib/server')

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

function createServerWithMultipleBindings (options) {
  // Use a stub so multiple bindings are exercised regardless of how the host
  // resolves localhost in a given environment.
  const { createServer } = proxyquire('../../lib/server', {
    'node:dns': {
      lookup: (hostname, lookupOptions, cb) => {
        cb(null, [
          { address: '::1', family: 6 },
          { address: '127.0.0.1', family: 4 }
        ])
      }
    }
  })
  return createServer(options, handler)
}

test('unref propagates to secondary bindings and closes them', async t => {
  t.plan(1)
  const { server, listen } = createServerWithMultipleBindings({ forceCloseConnections: true })

  await new Promise((resolve, reject) => {
    listen.call(Fastify(), { port: 0, host: 'localhost' }, (err) => {
      if (err) return reject(err)
      server.unref()
      server.close((closeErr) => {
        if (closeErr) return reject(closeErr)
        t.assert.strictEqual(server.listening, false)
        resolve()
      })
    })
  })
})

test('closes secondary HTTP/2 bindings', async t => {
  t.plan(1)
  const { server, listen } = createServerWithMultipleBindings({ http2: true, forceCloseConnections: true })

  await new Promise((resolve, reject) => {
    listen.call(Fastify(), { port: 0, host: 'localhost' }, (err) => {
      if (err) return reject(err)
      server.close((closeErr) => {
        if (closeErr) return reject(closeErr)
        t.assert.strictEqual(server.listening, false)
        resolve()
      })
    })
  })
})
