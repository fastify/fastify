'use strict'

const { test } = require('node:test')
const http2 = require('node:http2')
const Fastify = require('../..')
const h2url = require('h2url')
const msg = { hello: 'world' }

test('http2 HEAD test', async (t) => {
  let fastify
  try {
    fastify = Fastify({
      http2: true
    })
    t.assert.ok(true, 'http2 successfully loaded')
  } catch (e) {
    t.assert.fail('http2 loading failed')
  }

  fastify.all('/', function (req, reply) {
    reply.code(200).send(msg)
  })
  t.after(() => { fastify.close() })

  await fastify.listen({ port: 0 })

  await t.test('http HEAD request', async (t) => {
    t.plan(1)

    const url = `http://localhost:${fastify.server.address().port}`
    const res = await h2url.concat({ url, method: 'HEAD' })

    t.assert.strictEqual(res.headers[':status'], 200)
  })
})

test('http2 HEAD request to a GET route replying 204 with a payload', async (t) => {
  t.plan(3)

  const fastify = Fastify({ http2: true })
  fastify.get('/', function (req, reply) {
    reply.code(204).send(msg)
  })
  t.after(() => fastify.close())

  await fastify.listen({ port: 0 })

  // A client resets the stream of a 204 response that has a content-length
  const client = http2.connect(`http://localhost:${fastify.server.address().port}`)
  t.after(() => client.close())

  const headers = await new Promise((resolve, reject) => {
    const req = client.request({ ':method': 'HEAD', ':path': '/' })
    req.on('response', resolve)
    req.on('error', reject)
    req.end()
  })

  t.assert.strictEqual(headers[':status'], 204)
  t.assert.strictEqual(headers['content-length'], undefined)
  t.assert.strictEqual(headers['content-type'], undefined)
})
