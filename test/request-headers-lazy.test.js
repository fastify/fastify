'use strict'

const { test } = require('node:test')
const http = require('node:http')
const Fastify = require('..')

// Node.js builds `req.headers` on first access. Fastify must not read it on
// its own, so that routes that never look at the headers do not pay for it.
function buildWithHeadersCounter () {
  const counter = { reads: 0, insideFastify: false }

  class CountingIncomingMessage extends http.IncomingMessage {
    get headers () {
      if (counter.insideFastify) counter.reads++
      return super.headers
    }

    set headers (value) {
      super.headers = value
    }
  }

  const fastify = Fastify({
    serverFactory: (handler) => {
      return http.createServer({ IncomingMessage: CountingIncomingMessage }, (req, res) => {
        // Node.js may read the headers before handing the request over,
        // only the reads made while Fastify handles it are counted.
        counter.insideFastify = true
        try {
          handler(req, res)
        } finally {
          counter.insideFastify = false
        }
      })
    }
  })

  return { fastify, counter }
}

test('does not read the request headers for a route that does not use them', async t => {
  t.plan(3)

  const { fastify, counter } = buildWithHeadersCounter()
  t.after(() => fastify.close())

  fastify.get('/', (request, reply) => {
    reply.send({ hello: 'world' })
  })

  await fastify.listen({ port: 0, host: '127.0.0.1' })

  const response = await fetch('http://127.0.0.1:' + fastify.server.address().port)
  t.assert.strictEqual(response.status, 200)
  t.assert.deepStrictEqual(await response.json(), { hello: 'world' })
  t.assert.strictEqual(counter.reads, 0)
})

test('reads the request headers when a route uses them', async t => {
  t.plan(3)

  const { fastify, counter } = buildWithHeadersCounter()
  t.after(() => fastify.close())

  fastify.get('/', (request, reply) => {
    reply.send({ host: request.headers.host })
  })

  await fastify.listen({ port: 0, host: '127.0.0.1' })

  const host = '127.0.0.1:' + fastify.server.address().port
  const response = await fetch('http://' + host)
  t.assert.strictEqual(response.status, 200)
  t.assert.deepStrictEqual(await response.json(), { host })
  t.assert.ok(counter.reads > 0)
})
