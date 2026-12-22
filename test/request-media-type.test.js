'use strict'

const { test } = require('node:test')
const Fastify = require('..')

test('request.mediaType should match the content-type header', async (t) => {
  t.plan(2)

  const fastify = Fastify()

  fastify.post('/', (request, reply) => {
    t.assert.strictEqual(request.mediaType, 'application/json')
    reply.send({ mediaType: request.mediaType })
  })

  const response = await fastify.inject({
    method: 'POST',
    url: '/',
    body: JSON.stringify({ hello: 'world' }),
    headers: {
      'content-type': 'application/json'
    }
  })
  const body = await response.json()
  t.assert.strictEqual(body.mediaType, 'application/json')
})

test('request.mediaType should strip the charset parameter', async (t) => {
  t.plan(2)

  const fastify = Fastify()

  fastify.post('/', (request, reply) => {
    t.assert.strictEqual(request.mediaType, 'application/json')
    reply.send({ mediaType: request.mediaType })
  })

  const response = await fastify.inject({
    method: 'POST',
    url: '/',
    body: JSON.stringify({ hello: 'world' }),
    headers: {
      'content-type': 'application/json; charset=utf-8'
    }
  })
  const body = await response.json()
  t.assert.strictEqual(body.mediaType, 'application/json')
})

test('request.mediaType should strip the space', async (t) => {
  t.plan(2)

  const fastify = Fastify()

  fastify.post('/', (request, reply) => {
    t.assert.strictEqual(request.mediaType, 'application/json')
    reply.send({ mediaType: request.mediaType })
  })

  const response = await fastify.inject({
    method: 'POST',
    url: '/',
    body: JSON.stringify({ hello: 'world' }),
    headers: {
      'content-type': ' application/json ; charset=utf-8'
    }
  })
  const body = await response.json()
  t.assert.strictEqual(body.mediaType, 'application/json')
})

test('request.mediaType supported in hooks', async (t) => {
  t.plan(5)

  const fastify = Fastify()

  fastify.post('/', {
    preParsing: (request, reply, payload, done) => {
      t.assert.strictEqual(request.mediaType, 'application/json')
      done(null, payload)
    },
    preValidation: (request, reply, done) => {
      t.assert.strictEqual(request.mediaType, 'application/json')
      done()
    },
    preHandler: (request, reply, done) => {
      t.assert.strictEqual(request.mediaType, 'application/json')
      done()
    }
  }, (request, reply) => {
    t.assert.strictEqual(request.mediaType, 'application/json')
    reply.send({ mediaType: request.mediaType })
  })

  const response = await fastify.inject({
    method: 'POST',
    url: '/',
    body: JSON.stringify({ hello: 'world' }),
    headers: {
      'content-type': 'application/json'
    }
  })
  const body = await response.json()
  t.assert.strictEqual(body.mediaType, 'application/json')
})

test('request.mediaType follows a content-type header changed by a hook', async (t) => {
  t.plan(4)

  const fastify = Fastify()

  fastify.addHook('onRequest', async (request) => {
    t.assert.strictEqual(request.mediaType, 'text/plain')
    request.raw.headers['content-type'] = 'application/json'
    t.assert.strictEqual(request.mediaType, 'application/json')
  })

  fastify.post('/', async (request) => ({ mediaType: request.mediaType, body: request.body }))

  const response = await fastify.inject({
    method: 'POST',
    url: '/',
    body: '{"hello":"world"}',
    headers: {
      'content-type': 'text/plain'
    }
  })
  t.assert.strictEqual(response.statusCode, 200)
  t.assert.deepStrictEqual(response.json(), { mediaType: 'application/json', body: { hello: 'world' } })
})

test('a content-type header changed by a hook after request.mediaType is read selects the body schema', async (t) => {
  t.plan(2)

  const fastify = Fastify()

  fastify.addHook('onRequest', async (request) => {
    t.assert.strictEqual(request.mediaType, 'text/plain')
  })
  fastify.addHook('onRequest', async (request) => {
    request.headers = { 'content-type': 'application/json' }
  })

  fastify.post('/', {
    schema: {
      body: {
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: { hello: { type: 'string' } },
              required: ['hello']
            }
          }
        }
      }
    }
  }, async (request) => request.body)

  const response = await fastify.inject({
    method: 'POST',
    url: '/',
    body: '{"hello":"world"}',
    headers: {
      'content-type': 'text/plain'
    }
  })
  t.assert.deepStrictEqual(response.json(), { hello: 'world' })
})

test('a content-type header changed after the body is parsed does not change request.mediaType', async (t) => {
  t.plan(3)

  const fastify = Fastify()

  fastify.post('/', {
    schema: {
      body: {
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: { hello: { type: 'string' } },
              required: ['hello']
            }
          }
        }
      }
    },
    preValidation: async (request) => {
      request.raw.headers['content-type'] = 'text/plain'
      t.assert.strictEqual(request.mediaType, 'application/json')
    }
  }, async () => 'ok')

  const response = await fastify.inject({
    method: 'POST',
    url: '/',
    body: '{}',
    headers: {
      'content-type': 'application/json'
    }
  })
  t.assert.strictEqual(response.statusCode, 400)
  t.assert.strictEqual(response.json().code, 'FST_ERR_VALIDATION')
})
