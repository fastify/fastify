'use strict'

const { test } = require('node:test')
const http2 = require('node:http2')
const Fastify = require('../..')

// A stray content-length on a 204 response makes an HTTP/2 client reset the
// stream with NGHTTP2_PROTOCOL_ERROR, so the request fails and no response is
// delivered. The header must be dropped on bodyless 1xx/204 replies.
// See https://www.rfc-editor.org/rfc/rfc9110.html#section-8.6

test('http2 204 with a handler-set content-length does not fail the stream', async t => {
  t.plan(2)

  const fastify = Fastify({ http2: true })
  fastify.get('/', (req, reply) => {
    reply.code(204).header('content-length', '5').send()
  })

  await fastify.listen({ port: 0, host: '127.0.0.1' })
  const client = http2.connect(`http://127.0.0.1:${fastify.server.address().port}`)
  t.after(() => {
    client.close()
    return fastify.close()
  })

  const headers = await new Promise((resolve, reject) => {
    const request = client.request({
      [http2.constants.HTTP2_HEADER_METHOD]: http2.constants.HTTP2_METHOD_GET,
      [http2.constants.HTTP2_HEADER_PATH]: '/'
    })
    request.on('response', resolve)
    request.on('error', reject)
    request.end()
  })

  t.assert.strictEqual(headers[':status'], 204)
  t.assert.strictEqual(headers['content-length'], undefined)
})
