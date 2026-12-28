'use strict'

const { test } = require('node:test')
const proxyquire = require('proxyquire')
const fs = require('node:fs')
const resolve = require('node:path').resolve
const zlib = require('node:zlib')
const { pipeline, PassThrough } = require('node:stream')
const Fastify = require('..')
const { waitForCb } = require('./helper')

test('onSend hook stream', t => {
  t.plan(4)
  const fastify = Fastify()

  fastify.get('/', function (req, reply) {
    reply.send({ hello: 'world' })
  })

  const { stepIn, patience } = waitForCb({ steps: 2 })

  fastify.addHook('onSend', (req, reply, payload, done) => {
    const gzStream = zlib.createGzip()

    reply.header('Content-Encoding', 'gzip')
    pipeline(
      fs.createReadStream(resolve(__filename), 'utf8'),
      gzStream,
      (err) => {
        t.assert.ifError(err)
        stepIn()
      }
    )
    done(null, gzStream)
  })

  fastify.inject({
    url: '/',
    method: 'GET'
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.headers['content-encoding'], 'gzip')
    const file = fs.readFileSync(resolve(__filename), 'utf8')
    const payload = zlib.gunzipSync(res.rawPayload)
    t.assert.strictEqual(payload.toString('utf-8'), file)
    fastify.close()
    stepIn()
  })

  return patience
})

test('onSend hook stream should work even if payload is not a proper stream', (t, testDone) => {
  t.plan(1)

  const reply = proxyquire('../lib/reply', {
    'node:stream': {
      finished: (...args) => {
        if (args.length === 2) { args[1](new Error('test-error')) }
      }
    }
  })
  const Fastify = proxyquire('..', {
    './lib/reply.js': reply
  })
  const spyLogger = {
    fatal: () => { },
    error: () => { },
    warn: (message) => {
      t.assert.strictEqual(message, 'stream payload does not end properly')
      fastify.close()
      testDone()
    },
    info: () => { },
    debug: () => { },
    trace: () => { },
    child: () => { return spyLogger }
  }

  const fastify = Fastify({ loggerInstance: spyLogger })
  fastify.get('/', function (req, reply) {
    reply.send({ hello: 'world' })
  })
  fastify.addHook('onSend', (req, reply, payload, done) => {
    const fakeStream = { pipe: () => { } }
    done(null, fakeStream)
  })

  fastify.inject({
    url: '/',
    method: 'GET'
  })
})

test('onSend hook stream should work on payload with "close" ending function', (t, testDone) => {
  t.plan(1)

  const reply = proxyquire('../lib/reply', {
    'node:stream': {
      finished: (...args) => {
        if (args.length === 2) { args[1](new Error('test-error')) }
      }
    }
  })
  const Fastify = proxyquire('..', {
    './lib/reply.js': reply
  })

  const fastify = Fastify({ logger: false })
  fastify.get('/', function (req, reply) {
    reply.send({ hello: 'world' })
  })
  fastify.addHook('onSend', (req, reply, payload, done) => {
    const fakeStream = {
      pipe: () => { },
      close: (cb) => {
        cb()
        t.assert.ok('close callback called')
        testDone()
      }
    }
    done(null, fakeStream)
  })

  fastify.inject({
    url: '/',
    method: 'GET'
  })
})

test('stream erroring while an async onSend hook is pending is handled, not uncaught', async (t) => {
  t.plan(2)

  const fastify = Fastify()

  fastify.get('/', function (req, reply) {
    // A missing file makes the ReadStream emit 'error' on its own, without
    // needing to be consumed. When a pending async onSend hook holds the
    // stream open, the error used to be left unhandled and terminate the
    // process. GHSA-p4q2-m325-wvgw.
    reply.send(fs.createReadStream('/this-file-does-not-exist'))
  })

  fastify.get('/ok', function (req, reply) {
    reply.send('fine')
  })

  fastify.addHook('onSend', async (req, reply, payload) => {
    await new Promise((resolve) => setTimeout(resolve, 50))
  })

  // The stream error must be routed through the response error path (500)
  // instead of crashing the process with an unhandled 'error' event.
  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 500)

  // The server is still alive and can serve a subsequent request.
  const ok = await fastify.inject({ method: 'GET', url: '/ok' })
  t.assert.strictEqual(ok.statusCode, 200)
})

test('onSend hook that replaces a stream payload with another payload still works', async (t) => {
  t.plan(2)

  const fastify = Fastify()

  fastify.get('/', function (req, reply) {
    reply.send(fs.createReadStream('/this-file-does-not-exist'))
  })

  fastify.addHook('onSend', async (req, reply, payload) => {
    await new Promise((resolve) => setTimeout(resolve, 50))
    return 'replacement'
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 200)
  t.assert.strictEqual(res.payload, 'replacement')
})

test('onSend hook error with a stream payload is handled, not uncaught', async (t) => {
  t.plan(2)

  const fastify = Fastify()

  fastify.get('/', function (req, reply) {
    reply.send(fs.createReadStream('/this-file-does-not-exist'))
  })

  fastify.get('/ok', function (req, reply) {
    reply.send('fine')
  })

  fastify.addHook('onSend', async (req, reply, payload) => {
    if (req.url === '/') {
      throw new Error('onSend boom')
    }
  })

  // The onSend error is returned and the observed stream is released instead
  // of crashing the process.
  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 500)

  // The server is still alive and can serve a subsequent request.
  const ok = await fastify.inject({ method: 'GET', url: '/ok' })
  t.assert.strictEqual(ok.statusCode, 200)
})

test('a piped payload that is not an event emitter is handled, not uncaught', async (t) => {
  t.plan(1)

  const fastify = Fastify()

  fastify.get('/', function (req, reply) {
    // An object with a `pipe` method but no `once`/EventEmitter interface is
    // not a real node:stream, so it is not observed. It must still fail
    // through the response error path instead of crashing.
    reply.send({ pipe: () => {} })
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 500)
})

test('onSend hook that wraps the stream payload still sends its data', async (t) => {
  t.plan(2)

  const fastify = Fastify()
  t.after(() => fastify.close())

  fastify.get('/', function (req, reply) {
    reply.send(fs.createReadStream(__filename))
  })

  // Same pattern as @fastify/compress: the new payload reads from the
  // original stream, so the original must not be destroyed.
  fastify.addHook('onSend', async (req, reply, payload) => {
    return payload.pipe(new PassThrough())
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 200)
  t.assert.strictEqual(res.payload, fs.readFileSync(__filename, 'utf8'))
})

test('a stream payload that an onSend hook drops without reading is released', async (t) => {
  t.plan(3)

  const fastify = Fastify()
  t.after(() => fastify.close())

  let stream
  fastify.get('/', function (req, reply) {
    stream = fs.createReadStream(__filename)
    reply.send(stream)
  })

  fastify.addHook('onSend', async () => 'replacement')

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 200)
  t.assert.strictEqual(res.payload, 'replacement')
  t.assert.strictEqual(stream.destroyed, true, 'the dropped stream must be released')
})

test('a stream handed on by an onSend hook that errors while the next hook is pending is handled, not uncaught', async (t) => {
  t.plan(2)

  const fastify = Fastify()
  t.after(() => fastify.close())

  fastify.get('/', async () => 'text')
  fastify.get('/ok', async () => 'fine')

  fastify.addHook('onSend', async (req, reply, payload) => {
    if (req.url === '/') return fs.createReadStream('/this-file-does-not-exist')
  })
  fastify.addHook('onSend', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 500)

  const ok = await fastify.inject({ method: 'GET', url: '/ok' })
  t.assert.strictEqual(ok.statusCode, 200)
})

test('every stream payload of a failed onSend chain is released', async (t) => {
  t.plan(3)

  const fastify = Fastify()
  t.after(() => fastify.close())

  let original
  let wrapper
  fastify.get('/', function (req, reply) {
    original = fs.createReadStream(__filename)
    reply.send(original)
  })

  fastify.addHook('onSend', async (req, reply, payload) => {
    wrapper = payload.pipe(new PassThrough())
    return wrapper
  })
  fastify.addHook('onSend', async () => {
    throw new Error('onSend boom')
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 500)
  t.assert.strictEqual(original.destroyed, true, 'the original stream must be released')
  t.assert.strictEqual(wrapper.destroyed, true, 'the stream a hook handed on must be released')
})

test('a web stream payload of a failed onSend chain is cancelled', async (t) => {
  t.plan(2)

  const fastify = Fastify()
  t.after(() => fastify.close())

  let cancelled = false
  fastify.get('/', function (req, reply) {
    reply.send(new ReadableStream({ cancel () { cancelled = true } }))
  })

  fastify.addHook('onSend', async () => {
    throw new Error('onSend boom')
  })

  const res = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(res.statusCode, 500)
  t.assert.strictEqual(cancelled, true, 'the web stream must be cancelled')
})
