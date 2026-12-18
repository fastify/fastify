'use strict'

const { test } = require('node:test')
const { kRouteContext } = require('../../lib/symbols')
const Context = require('../../lib/context')

const Fastify = require('../..')

test('context', async context => {
  context.plan(1)

  await context.test('Should not contain undefined as key prop', async t => {
    t.plan(4)
    const app = Fastify()

    app.get('/', (req, reply) => {
      t.assert.ok(req[kRouteContext] instanceof Context)
      t.assert.ok(reply[kRouteContext] instanceof Context)
      t.assert.ok(!('undefined' in reply[kRouteContext]))
      t.assert.ok(!('undefined' in req[kRouteContext]))

      reply.send('hello world!')
    })

    try {
      await app.inject('/')
    } catch (e) {
      t.assert.fail(e)
    }
  })
})

test('route contexts share the same shape whatever schemas they declare', async t => {
  const app = Fastify()
  const schema = { type: 'object', properties: { a: { type: 'string' } } }
  const contexts = []
  const handler = (req, reply) => {
    contexts.push(req[kRouteContext])
    reply.send({ a: 'x' })
  }

  app.get('/none', handler)
  app.get('/querystring', { schema: { querystring: schema } }, handler)
  app.get('/params/:a', { schema: { params: schema } }, handler)
  app.get('/headers', { schema: { headers: schema } }, handler)
  app.post('/body', { schema: { body: schema } }, handler)
  app.post('/body-content', { schema: { body: { content: { 'application/json': { schema } } } } }, handler)
  app.get('/response', { schema: { response: { 200: schema } } }, handler)
  app.get('/hooks', { preParsing: (req, reply, payload, done) => done(null, payload), preValidation: (req, reply, done) => done() }, handler)

  for (const [method, url] of [['GET', '/none'], ['GET', '/querystring'], ['GET', '/params/a'], ['GET', '/headers'], ['POST', '/body'], ['POST', '/body-content'], ['GET', '/response'], ['GET', '/hooks']]) {
    await app.inject({ method, url, payload: method === 'POST' ? { a: 'x' } : undefined })
  }

  // The same own keys in the same order mean the same hidden class, so the
  // per-request property accesses on the context stay monomorphic.
  const expected = Reflect.ownKeys(contexts[0])
  t.assert.strictEqual(contexts.length, 8)
  for (const context of contexts) {
    t.assert.deepStrictEqual(Reflect.ownKeys(context), expected)
  }
})
