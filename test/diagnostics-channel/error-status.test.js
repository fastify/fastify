'use strict'

const { test } = require('node:test')
const Fastify = require('../..')
const statusCodes = require('node:http').STATUS_CODES
const diagnostics = require('node:diagnostics_channel')

test('diagnostics channel error event should report correct status code', async (t) => {
  t.plan(3)
  const fastify = Fastify()
  t.after(() => fastify.close())

  let diagnosticsStatusCode

  const channel = diagnostics.channel('tracing:fastify.request.handler:error')
  const handler = (msg) => {
    diagnosticsStatusCode = msg.reply.statusCode
  }
  channel.subscribe(handler)
  t.after(() => channel.unsubscribe(handler))

  fastify.get('/', async () => {
    const err = new Error('test error')
    err.statusCode = 503
    throw err
  })

  const res = await fastify.inject('/')

  t.assert.strictEqual(res.statusCode, 503)
  t.assert.strictEqual(diagnosticsStatusCode, 503, 'diagnostics channel should report correct status code')
  t.assert.strictEqual(diagnosticsStatusCode, res.statusCode, 'diagnostics status should match response status')
})

test('diagnostics channel error event should report 500 for errors without status', async (t) => {
  t.plan(3)
  const fastify = Fastify()
  t.after(() => fastify.close())

  let diagnosticsStatusCode

  const channel = diagnostics.channel('tracing:fastify.request.handler:error')
  const handler = (msg) => {
    diagnosticsStatusCode = msg.reply.statusCode
  }
  channel.subscribe(handler)
  t.after(() => channel.unsubscribe(handler))

  fastify.get('/', async () => {
    throw new Error('plain error without status')
  })

  const res = await fastify.inject('/')

  t.assert.strictEqual(res.statusCode, 500)
  t.assert.strictEqual(diagnosticsStatusCode, 500, 'diagnostics channel should report 500 for plain errors')
  t.assert.strictEqual(diagnosticsStatusCode, res.statusCode, 'diagnostics status should match response status')
})

test('diagnostics channel error event should report correct status with custom error handler', async (t) => {
  t.plan(3)
  const fastify = Fastify()
  t.after(() => fastify.close())

  let diagnosticsStatusCode

  const channel = diagnostics.channel('tracing:fastify.request.handler:error')
  const handler = (msg) => {
    diagnosticsStatusCode = msg.reply.statusCode
  }
  channel.subscribe(handler)
  t.after(() => channel.unsubscribe(handler))

  fastify.setErrorHandler((error, request, reply) => {
    reply.status(503).send({ error: error.message })
  })

  fastify.get('/', async () => {
    throw new Error('handler error')
  })

  const res = await fastify.inject('/')

  // Note: The diagnostics channel fires before the custom error handler runs,
  // so it reports 500 (default) rather than 503 (set by custom handler).
  // This is expected behavior - the error channel reports the initial error state.
  t.assert.strictEqual(res.statusCode, 503)
  t.assert.strictEqual(diagnosticsStatusCode, 500, 'diagnostics channel reports status before custom handler')
  t.assert.notStrictEqual(diagnosticsStatusCode, res.statusCode, 'custom handler can change status after diagnostics')
})

test('Error.status property support', (t, done) => {
  t.plan(4)
  const fastify = Fastify()
  t.after(() => fastify.close())
  const err = new Error('winter is coming')
  err.status = 418

  const channel = diagnostics.channel('tracing:fastify.request.handler:error')
  const handler = (msg) => {
    t.assert.strictEqual(msg.error.message, 'winter is coming')
  }
  channel.subscribe(handler)
  t.after(() => channel.unsubscribe(handler))

  fastify.get('/', () => {
    return Promise.reject(err)
  })

  fastify.inject({
    method: 'GET',
    url: '/'
  }, (error, res) => {
    t.assert.ifError(error)
    t.assert.strictEqual(res.statusCode, 418)
    t.assert.deepStrictEqual(
      {
        error: statusCodes['418'],
        message: err.message,
        statusCode: 418
      },
      JSON.parse(res.payload)
    )
    done()
  })
})

test('diagnostics channel error event should report 500 for error with statusCode >= 600', async (t) => {
  t.plan(4)
  const fastify = Fastify()
  t.after(() => fastify.close())

  let diagnosticsStatusCode
  let diagnosticsError

  const channel = diagnostics.channel('tracing:fastify.request.handler:error')
  const handler = (msg) => {
    diagnosticsStatusCode = msg.reply.statusCode
    diagnosticsError = msg.error
  }
  channel.subscribe(handler)
  t.after(() => channel.unsubscribe(handler))

  fastify.get('/', async () => {
    const err = new Error('custom invalid status')
    err.statusCode = 600
    throw err
  })

  const res = await fastify.inject('/')

  t.assert.strictEqual(res.statusCode, 500)
  t.assert.strictEqual(diagnosticsStatusCode, 500, 'diagnostics channel should report 500 when statusCode >= 600')
  t.assert.strictEqual(diagnosticsStatusCode, res.statusCode, 'diagnostics status should match response status')
  t.assert.strictEqual(diagnosticsError.message, 'custom invalid status')
})

test('a subscriber does not change the status a custom error handler sends', async (t) => {
  const statusInChannel = []
  const channel = diagnostics.channel('tracing:fastify.request.handler:error')
  const handler = (msg) => { statusInChannel.push(msg.reply.statusCode) }

  const build = () => {
    const fastify = Fastify()
    // a custom error handler that does not set a status code
    fastify.setErrorHandler((error, request, reply) => {
      reply.send({ message: error.message, statusInHandler: reply.statusCode })
    })
    const notFound = () => Object.assign(new Error('not found'), { statusCode: 404 })
    fastify.get('/sync', () => { throw notFound() })
    fastify.get('/async', async () => { throw notFound() })
    fastify.get('/hook', { preHandler: async () => { throw notFound() } }, async () => 'ok')
    return fastify
  }

  const withoutSubscriber = build()
  t.after(() => withoutSubscriber.close())
  const withSubscriber = build()
  t.after(() => withSubscriber.close())

  for (const url of ['/sync', '/async', '/hook']) {
    const expected = await withoutSubscriber.inject(url)

    channel.subscribe(handler)
    const res = await withSubscriber.inject(url)
    channel.unsubscribe(handler)

    t.assert.strictEqual(res.statusCode, expected.statusCode, url)
    t.assert.deepStrictEqual(res.json(), expected.json(), url)
  }

  // subscribers still see the status the default error handler would use
  t.assert.deepStrictEqual(statusInChannel, [404, 404, 404])
})
