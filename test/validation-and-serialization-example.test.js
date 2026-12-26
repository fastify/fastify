'use strict'

const { test } = require('node:test')
const build = require('../examples/validation-and-serialization')

test('valid request returns only the fields listed in the response schema', async (t) => {
  const fastify = build()
  t.after(() => fastify.close())

  const res = await fastify.inject({
    method: 'POST',
    url: '/users?greeting=Hi',
    payload: { name: 'Ada', email: 'ada@example.com' }
  })

  t.assert.strictEqual(res.statusCode, 200)
  t.assert.deepStrictEqual(res.json(), { id: 1, name: 'Ada', greeting: 'Hi, Ada!' })
  t.assert.ok(!('email' in res.json()))
  t.assert.ok(!res.payload.includes('hash-that-must-not-leak'))
})

test('greeting defaults to Hello when the querystring is omitted', async (t) => {
  const fastify = build()
  t.after(() => fastify.close())

  const res = await fastify.inject({
    method: 'POST',
    url: '/users',
    payload: { name: 'Grace', email: 'grace@example.com' }
  })

  t.assert.strictEqual(res.statusCode, 200)
  t.assert.deepStrictEqual(res.json(), { id: 1, name: 'Grace', greeting: 'Hello, Grace!' })
})

test('missing required body field returns 400 and names the field', async (t) => {
  const fastify = build()
  t.after(() => fastify.close())

  const res = await fastify.inject({
    method: 'POST',
    url: '/users',
    payload: { name: 'Ada' }
  })

  t.assert.strictEqual(res.statusCode, 400)
  t.assert.deepStrictEqual(res.json(), {
    statusCode: 400,
    code: 'FST_ERR_VALIDATION',
    error: 'Bad Request',
    message: "body must have required property 'email'"
  })
})

test('body field with the wrong type returns 400', async (t) => {
  const fastify = build()
  t.after(() => fastify.close())

  const res = await fastify.inject({
    method: 'POST',
    url: '/users',
    payload: { name: 'Ada', email: 'ada@example.com', age: 'old' }
  })

  t.assert.strictEqual(res.statusCode, 400)
  t.assert.strictEqual(res.json().code, 'FST_ERR_VALIDATION')
  t.assert.strictEqual(res.json().message, 'body/age must be integer')
})

test('invalid querystring returns 400', async (t) => {
  const fastify = build()
  t.after(() => fastify.close())

  const res = await fastify.inject({
    method: 'POST',
    url: '/users?greeting=' + 'x'.repeat(41),
    payload: { name: 'Ada', email: 'ada@example.com' }
  })

  t.assert.strictEqual(res.statusCode, 400)
  t.assert.strictEqual(res.json().code, 'FST_ERR_VALIDATION')
  t.assert.strictEqual(res.json().message, 'querystring/greeting must NOT have more than 40 characters')
})
