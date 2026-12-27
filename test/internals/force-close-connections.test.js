'use strict'

const { test } = require('node:test')
const Fastify = require('../..')

test('forceCloseConnections only accepts "idle" or a boolean', t => {
  t.plan(6)

  t.assert.throws(() => Fastify({ forceCloseConnections: 'not-idle' }), { code: 'FST_ERR_INIT_OPTS_INVALID' })
  t.assert.throws(() => Fastify({ forceCloseConnections: 'false-idle' }), { code: 'FST_ERR_INIT_OPTS_INVALID' })
  t.assert.throws(() => Fastify({ forceCloseConnections: 'idle-timeout' }), { code: 'FST_ERR_INIT_OPTS_INVALID' })
  t.assert.strictEqual(Fastify({ forceCloseConnections: 'idle' }).initialConfig.forceCloseConnections, 'idle')
  t.assert.strictEqual(Fastify({ forceCloseConnections: true }).initialConfig.forceCloseConnections, true)
  t.assert.strictEqual(Fastify({ forceCloseConnections: false }).initialConfig.forceCloseConnections, false)
})
