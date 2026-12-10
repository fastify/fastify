'use strict'

const { test } = require('node:test')
const Fastify = require('../..')
const h2url = require('h2url')

test('http2 does not forward HTTP/1 connection headers from a Response', async (t) => {
  t.plan(3)

  const fastify = Fastify({ http2: true })
  fastify.get('/', () => new Response('hello', {
    headers: {
      'content-type': 'text/plain',
      connection: 'keep-alive',
      'keep-alive': 'timeout=5',
      'transfer-encoding': 'chunked',
      upgrade: 'h2c',
      'proxy-connection': 'keep-alive'
    }
  }))
  t.after(() => fastify.close())

  await fastify.listen({ port: 0 })

  const url = `http://localhost:${fastify.server.address().port}`
  const res = await h2url.concat({ url })

  t.assert.strictEqual(res.headers[':status'], 200)
  t.assert.strictEqual(res.headers['keep-alive'], undefined)
  t.assert.strictEqual(res.body, 'hello')
})
