'use strict'

const { test } = require('node:test')
const Fastify = require('../fastify')

process.removeAllListeners('warning')

test('contentTypeParser should add a custom async parser', async t => {
  t.plan(2)
  const fastify = Fastify()

  fastify.post('/', (req, reply) => {
    reply.send(req.body)
  })

  fastify.options('/', (req, reply) => {
    reply.send(req.body)
  })

  fastify.addContentTypeParser('application/jsoff', async function (req, payload) {
    const res = await new Promise((resolve, reject) => resolve(payload))
    return res
  })

  t.after(() => fastify.close())
  const fastifyServer = await fastify.listen({ port: 0 })

  await t.test('in POST', async t => {
    t.plan(3)

    const result = await fetch(fastifyServer, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/jsoff'
      },
      body: '{"hello":"world"}'
    })

    t.assert.ok(result.ok)
    t.assert.strictEqual(result.status, 200)
    t.assert.deepStrictEqual(await result.json(), { hello: 'world' })
  })

  await t.test('in OPTIONS', async t => {
    t.plan(3)

    const result = await fetch(fastifyServer, {
      method: 'OPTIONS',
      headers: {
        'Content-Type': 'application/jsoff'
      },
      body: '{"hello":"world"}'
    })

    t.assert.ok(result.ok)
    t.assert.strictEqual(result.status, 200)
    t.assert.deepStrictEqual(await result.json(), { hello: 'world' })
  })
})

test('a content type parser that fails without an error does not run the handler', async t => {
  const parsers = {
    'async, undefined': () => Promise.reject(), // eslint-disable-line prefer-promise-reject-errors
    'async, null': () => Promise.reject(null), // eslint-disable-line prefer-promise-reject-errors
    'sync, undefined': () => { throw undefined }, // eslint-disable-line no-throw-literal
    'sync, null': () => { throw null } // eslint-disable-line no-throw-literal
  }

  for (const [name, parser] of Object.entries(parsers)) {
    for (const parseAs of [undefined, 'string', 'buffer']) {
      await t.test(`${name}, parseAs ${parseAs}`, async t => {
        t.plan(2)
        const fastify = Fastify()

        fastify.addContentTypeParser('application/jsoff', { parseAs }, parser)
        fastify.post('/', async () => { t.assert.fail('handler must not run') })

        const response = await fastify.inject({
          method: 'POST',
          url: '/',
          headers: { 'content-type': 'application/jsoff' },
          payload: '{}'
        })
        t.assert.strictEqual(response.statusCode, 500)
        t.assert.strictEqual(response.json().code, 'FST_ERR_SEND_UNDEFINED_ERR')
      })
    }
  }
})
