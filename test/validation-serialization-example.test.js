'use strict'

const { test } = require('node:test')
const fastify = require('../examples/validation-serialization')

test('valid request returns only schema fields', async (t) => {
  t.plan(3)

  const response = await fastify.inject({
    method: 'POST',
    url: '/user',
    payload: {
      name: 'Alice',
      age: 30
    }
  })

  t.assert.strictEqual(response.statusCode, 200)
  const body = JSON.parse(response.payload)
  t.assert.deepStrictEqual(body, {
    message: 'Hello, Alice!',
    name: 'Alice'
  })
  // Verify that `secret` field was stripped by response schema
  t.assert.strictEqual(body.secret, undefined)
})

test('valid request with querystring parameter', async (t) => {
  t.plan(2)

  const response = await fastify.inject({
    method: 'POST',
    url: '/user?greeting=Hi',
    payload: {
      name: 'Bob',
      age: 25
    }
  })

  t.assert.strictEqual(response.statusCode, 200)
  t.assert.deepStrictEqual(JSON.parse(response.payload), {
    message: 'Hi, Bob!',
    name: 'Bob'
  })
})

test('invalid request - missing required field returns 400', async (t) => {
  t.plan(2)

  const response = await fastify.inject({
    method: 'POST',
    url: '/user',
    payload: {
      name: 'Charlie'
      // missing required `age` field
    }
  })

  t.assert.strictEqual(response.statusCode, 400)
  const body = JSON.parse(response.payload)
  t.assert.ok(body.message.includes('age'))
})

test('invalid request - wrong type returns 400', async (t) => {
  t.plan(2)

  const response = await fastify.inject({
    method: 'POST',
    url: '/user',
    payload: {
      name: 'Dave',
      age: 'not-a-number'
    }
  })

  t.assert.strictEqual(response.statusCode, 400)
  const body = JSON.parse(response.payload)
  t.assert.ok(body.message.includes('age'))
})

test('additional body properties are stripped by default', async (t) => {
  t.plan(3)

  const response = await fastify.inject({
    method: 'POST',
    url: '/user',
    payload: {
      name: 'Eve',
      age: 28,
      extra: 'field'
    }
  })

  t.assert.strictEqual(response.statusCode, 200)
  const body = JSON.parse(response.payload)
  t.assert.deepStrictEqual(body, {
    message: 'Hello, Eve!',
    name: 'Eve'
  })
  // Verify that `extra` field was stripped from request body by Ajv
  t.assert.strictEqual(body.extra, undefined)
})
