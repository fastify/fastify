'use strict'

const { test } = require('node:test')
const { once } = require('node:events')
const http2 = require('node:http2')
const { Readable } = require('node:stream')
const Fastify = require('../..')

// An error after the headers are sent must reset the HTTP/2 stream with an
// error code, otherwise the client takes the truncated body as complete.

const chunk = Buffer.from('partial body')

function createNodeStream (failed) {
  const stream = new Readable({ read () {} })
  stream.push(chunk)
  failed.then(() => stream.destroy(new Error('kaboom')))
  return stream
}

function createWebStream (failed) {
  return new ReadableStream({
    start (controller) {
      controller.enqueue(chunk)
      failed.then(() => controller.error(new Error('kaboom')))
    }
  })
}

for (const [name, createPayload] of [['node', createNodeStream], ['web', createWebStream]]) {
  test(`resets the http2 stream when a ${name} stream fails after the headers are sent`, async (t) => {
    const fastify = Fastify({ http2: true })
    t.after(() => fastify.close())

    let fail
    const failed = new Promise((resolve) => { fail = resolve })
    fastify.get('/', (request, reply) => {
      reply.send(createPayload(failed))
    })

    await fastify.listen({ port: 0 })
    const client = http2.connect(`http://localhost:${fastify.server.address().port}`)
    t.after(() => client.destroy())

    const req = client.request({ ':path': '/' })
    req.on('error', () => {})
    const closed = new Promise((resolve) => req.on('close', resolve))

    const [headers] = await once(req, 'response')
    t.assert.strictEqual(headers[':status'], 200)
    // fail only once the client has received part of the body
    await once(req, 'data')
    fail()
    await closed

    t.assert.strictEqual(req.rstCode, http2.constants.NGHTTP2_INTERNAL_ERROR)
  })
}
