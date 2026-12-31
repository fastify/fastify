'use strict'

const { test } = require('node:test')
const Fastify = require('../..')

test('invalid onProtoPoisoning option throws', async (t) => {
  t.plan(1)
  t.assert.throws(() => Fastify({ onProtoPoisoning: 'errror' }), /FST_ERR_INIT_OPTS_INVALID|invalid/i)
})

test('invalid onConstructorPoisoning option throws', async (t) => {
  t.plan(1)
  t.assert.throws(() => Fastify({ onConstructorPoisoning: 'ignoree' }), /FST_ERR_INIT_OPTS_INVALID|invalid/i)
})
