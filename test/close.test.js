'use strict'

const net = require('node:net')
const http = require('node:http')
const { test } = require('node:test')
const Fastify = require('..')
const { Client } = require('undici')
const split = require('split2')
const { sleep } = require('./helper')

test('close callback', (t, testDone) => {
  t.plan(7)
  const fastify = Fastify()
  fastify.addHook('onClose', onClose)
  function onClose (instance, done) {
    t.assert.ok(typeof fastify === typeof this)
    t.assert.ok(typeof fastify === typeof instance)
    t.assert.strictEqual(fastify, this)
    t.assert.strictEqual(fastify, instance)
    done()
  }

  fastify.listen({ port: 0 }, err => {
    t.assert.ifError(err)

    fastify.close((err) => {
      t.assert.ifError(err)
      t.assert.ok('close callback')
      testDone()
    })
  })
})

test('inside register', (t, done) => {
  t.plan(5)
  const fastify = Fastify()
  fastify.register(function (f, opts, done) {
    f.addHook('onClose', onClose)
    function onClose (instance, done) {
      t.assert.ok(instance.prototype === fastify.prototype)
      t.assert.strictEqual(instance, f)
      done()
    }

    done()
  })

  fastify.listen({ port: 0 }, err => {
    t.assert.ifError(err)

    fastify.close((err) => {
      t.assert.ifError(err)
      t.assert.ok('close callback')
      done()
    })
  })
})

test('close order', (t, done) => {
  t.plan(5)
  const fastify = Fastify()
  const order = [1, 2, 3]

  fastify.register(function (f, opts, done) {
    f.addHook('onClose', (instance, done) => {
      t.assert.strictEqual(order.shift(), 1)
      done()
    })

    done()
  })

  fastify.addHook('onClose', (instance, done) => {
    t.assert.strictEqual(order.shift(), 2)
    done()
  })

  fastify.listen({ port: 0 }, err => {
    t.assert.ifError(err)

    fastify.close((err) => {
      t.assert.ifError(err)
      t.assert.strictEqual(order.shift(), 3)
      done()
    })
  })
})

test('close order - async', async t => {
  t.plan(3)
  const fastify = Fastify()
  const order = [1, 2, 3]

  fastify.register(function (f, opts, done) {
    f.addHook('onClose', async instance => {
      t.assert.strictEqual(order.shift(), 1)
    })

    done()
  })

  fastify.addHook('onClose', () => {
    t.assert.strictEqual(order.shift(), 2)
  })

  await fastify.listen({ port: 0 })
  await fastify.close()

  t.assert.strictEqual(order.shift(), 3)
})

test('should not throw an error if the server is not listening', (t, done) => {
  t.plan(2)
  const fastify = Fastify()
  fastify.addHook('onClose', onClose)
  function onClose (instance, done) {
    t.assert.ok(instance.prototype === fastify.prototype)
    done()
  }

  fastify.close((err) => {
    t.assert.ifError(err)
    done()
  })
})

test('onClose should keep the context', (t, done) => {
  t.plan(4)
  const fastify = Fastify()
  fastify.register(plugin)

  function plugin (instance, opts, done) {
    instance.decorate('test', true)
    instance.addHook('onClose', onClose)
    t.assert.ok(instance.prototype === fastify.prototype)

    function onClose (i, done) {
      t.assert.ok(i.test)
      t.assert.strictEqual(i, instance)
      done()
    }

    done()
  }

  fastify.close((err) => {
    t.assert.ifError(err)
    done()
  })
})

test('Should return error while closing (promise) - injection', (t, done) => {
  t.plan(4)
  const fastify = Fastify()

  fastify.addHook('onClose', (instance, done) => { done() })

  fastify.get('/', (req, reply) => {
    reply.send({ hello: 'world' })
  })

  fastify.inject({
    method: 'GET',
    url: '/'
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 200)
    fastify.close()

    process.nextTick(() => {
      fastify.inject({
        method: 'GET',
        url: '/'
      }).catch(err => {
        t.assert.ok(err)
        t.assert.strictEqual(err.code, 'FST_ERR_REOPENED_CLOSE_SERVER')
        done()
      })
    }, 100)
  })
})

test('Should return error while closing (callback) - injection', (t, done) => {
  t.plan(4)
  const fastify = Fastify()

  fastify.addHook('onClose', (instance, done) => {
    setTimeout(done, 150)
  })

  fastify.get('/', (req, reply) => {
    reply.send({ hello: 'world' })
  })

  fastify.inject({
    method: 'GET',
    url: '/'
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 200)
    fastify.close()

    setTimeout(() => {
      fastify.inject({
        method: 'GET',
        url: '/'
      }, (err, res) => {
        t.assert.ok(err)
        t.assert.strictEqual(err.code, 'FST_ERR_REOPENED_CLOSE_SERVER')
        done()
      })
    }, 100)
  })
})

test('Current opened connection should NOT continue to work after closing and return "connection: close" header - return503OnClosing: false', (t, done) => {
  t.plan(4)
  const fastify = Fastify({
    return503OnClosing: false,
    forceCloseConnections: false
  })

  fastify.get('/', (req, reply) => {
    fastify.close()
    reply.send({ hello: 'world' })
  })

  fastify.listen({ port: 0 }, err => {
    t.assert.ifError(err)

    const port = fastify.server.address().port
    const client = net.createConnection({ port }, () => {
      client.write('GET / HTTP/1.1\r\nHost: fastify.test\r\n\r\n')

      client.on('error', function () {
        // Depending on the Operating System
        // the socket could error or not.
        // However, it will always be closed.
      })

      client.on('close', function () {
        t.assert.ok(true)
        done()
      })

      client.once('data', data => {
        t.assert.match(data.toString(), /Connection:\s*keep-alive/i)
        t.assert.match(data.toString(), /200 OK/i)

        client.write('GET / HTTP/1.1\r\nHost: fastify.test\r\n\r\n')
      })
    })
  })
})

test('Current opened connection should not accept new incoming connections', (t, done) => {
  t.plan(3)
  const fastify = Fastify({ forceCloseConnections: false })
  fastify.get('/', (req, reply) => {
    fastify.close()
    setTimeout(() => {
      reply.send({ hello: 'world' })
    }, 250)
  })

  fastify.listen({ port: 0 }, async err => {
    t.assert.ifError(err)
    const instance = new Client('http://localhost:' + fastify.server.address().port)
    let response = await instance.request({ path: '/', method: 'GET' })
    t.assert.strictEqual(response.statusCode, 200)

    response = await instance.request({ path: '/', method: 'GET' })
    t.assert.strictEqual(response.statusCode, 503)

    done()
  })
})

test('rejected incoming connections should be logged', (t, done) => {
  t.plan(2)
  const stream = split(JSON.parse)
  const fastify = Fastify({
    forceCloseConnections: false,
    logger: {
      stream,
      level: 'info'
    }
  })

  const messages = []
  stream.on('data', message => {
    messages.push(message)
  })
  fastify.get('/', (req, reply) => {
    fastify.close()
    setTimeout(() => {
      reply.send({ hello: 'world' })
    }, 250)
  })

  fastify.listen({ port: 0 }, err => {
    t.assert.ifError(err)
    const instance = new Client('http://localhost:' + fastify.server.address().port)
    // initial request to trigger close
    instance.request({ path: '/', method: 'GET' })
    // subsequent request should be rejected
    instance.request({ path: '/', method: 'GET' }).then(() => {
      t.assert.ok(messages.find(message => message.msg.includes('request aborted')))
      done()
    })
  })
})

test('Cannot be reopened the closed server without listen callback', async t => {
  t.plan(2)
  const fastify = Fastify()

  await fastify.listen({ port: 0 })
  await fastify.close()

  try {
    await fastify.listen({ port: 0 })
  } catch (err) {
    t.assert.ok(err)
    t.assert.strictEqual(err.code, 'FST_ERR_REOPENED_CLOSE_SERVER')
  }
})

test('Cannot be reopened the closed server has listen callback', async t => {
  t.plan(2)
  const fastify = Fastify()

  await fastify.listen({ port: 0 })
  await fastify.close()

  await new Promise((resolve, reject) => {
    fastify.listen({ port: 0 }, err => {
      reject(err)
    })
  }).catch(err => {
    t.assert.strictEqual(err.code, 'FST_ERR_REOPENED_CLOSE_SERVER')
    t.assert.ok(err)
  })
})

const server = http.createServer()
const noSupport = typeof server.closeAllConnections !== 'function'

test('shutsdown while keep-alive connections are active (non-async, native)', { skip: noSupport }, (t, done) => {
  t.plan(5)

  const timeoutTime = 2 * 60 * 1000
  const fastify = Fastify({ forceCloseConnections: true })

  fastify.server.setTimeout(timeoutTime)
  fastify.server.keepAliveTimeout = timeoutTime

  fastify.get('/', (req, reply) => {
    reply.send({ hello: 'world' })
  })

  fastify.listen({ port: 0 }, (err, address) => {
    t.assert.ifError(err)

    const client = new Client(
      'http://localhost:' + fastify.server.address().port,
      { keepAliveTimeout: 1 * 60 * 1000 }
    )
    client.request({ path: '/', method: 'GET' }, (err, response) => {
      t.assert.ifError(err)
      t.assert.strictEqual(client.closed, false)

      fastify.close((err) => {
        t.assert.ifError(err)

        // Due to the nature of the way we reap these keep-alive connections,
        // there hasn't been enough time before the server fully closed in order
        // for the client to have seen the socket get destroyed. The mere fact
        // that we have reached this callback is enough indication that the
        // feature being tested works as designed.
        t.assert.strictEqual(client.closed, false)
        done()
      })
    })
  })
})

test('shutsdown while keep-alive connections are active (non-async, idle, native)', { skip: noSupport }, (t, done) => {
  t.plan(5)

  const timeoutTime = 2 * 60 * 1000
  const fastify = Fastify({ forceCloseConnections: 'idle' })

  fastify.server.setTimeout(timeoutTime)
  fastify.server.keepAliveTimeout = timeoutTime

  fastify.get('/', (req, reply) => {
    reply.send({ hello: 'world' })
  })

  fastify.listen({ port: 0 }, (err, address) => {
    t.assert.ifError(err)

    const client = new Client(
      'http://localhost:' + fastify.server.address().port,
      { keepAliveTimeout: 1 * 60 * 1000 }
    )
    client.request({ path: '/', method: 'GET' }, (err, response) => {
      t.assert.ifError(err)
      t.assert.strictEqual(client.closed, false)

      fastify.close((err) => {
        t.assert.ifError(err)

        // Due to the nature of the way we reap these keep-alive connections,
        // there hasn't been enough time before the server fully closed in order
        // for the client to have seen the socket get destroyed. The mere fact
        // that we have reached this callback is enough indication that the
        // feature being tested works as designed.
        t.assert.strictEqual(client.closed, false)

        done()
      })
    })
  })
})

test('triggers on-close hook in the right order with multiple bindings', async t => {
  const expectedOrder = [1, 2, 3]
  const order = []
  const fastify = Fastify()

  t.plan(1)

  // Follows LIFO
  fastify.addHook('onClose', () => {
    order.push(2)
  })

  fastify.addHook('onClose', () => {
    order.push(1)
  })

  await fastify.listen({ port: 0 })

  await new Promise((resolve, reject) => {
    setTimeout(() => {
      fastify.close(err => {
        order.push(3)
        t.assert.deepEqual(order, expectedOrder)

        if (err) t.assert.ifError(err)
        else resolve()
      })
    }, 2000)
  })
})

test('triggers on-close hook in the right order with multiple bindings (forceCloseConnections - idle)', { skip: noSupport }, async t => {
  const expectedPayload = { hello: 'world' }
  const timeoutTime = 2 * 60 * 1000
  const expectedOrder = [1, 2]
  const order = []
  const fastify = Fastify({ forceCloseConnections: 'idle' })

  fastify.server.setTimeout(timeoutTime)
  fastify.server.keepAliveTimeout = timeoutTime

  fastify.get('/', async (req, reply) => {
    await new Promise((resolve) => {
      setTimeout(resolve, 1000)
    })

    return expectedPayload
  })

  fastify.addHook('onClose', () => {
    order.push(1)
  })

  await fastify.listen({ port: 0 })
  const addresses = fastify.addresses()
  const testPlan = (addresses.length * 2) + 1

  t.plan(testPlan)

  for (const addr of addresses) {
    const { family, address, port } = addr
    const host = family === 'IPv6' ? `[${address}]` : address
    const client = new Client(`http://${host}:${port}`, {
      keepAliveTimeout: 1 * 60 * 1000
    })

    client.request({ path: '/', method: 'GET' })
      .then((res) => res.body.json(), err => t.assert.ifError(err))
      .then(json => {
        t.assert.deepEqual(json, expectedPayload, 'should payload match')
        t.assert.ok(!client.closed, 'should client not be closed')
      }, err => t.assert.ifError(err))
  }

  await new Promise((resolve, reject) => {
    setTimeout(() => {
      fastify.close(err => {
        order.push(2)
        t.assert.deepEqual(order, expectedOrder)

        if (err) t.assert.ifError(err)
        else resolve()
      })
    }, 2000)
  })
})

test('triggers on-close hook in the right order with multiple bindings (forceCloseConnections - true)', { skip: noSupport }, async t => {
  const expectedPayload = { hello: 'world' }
  const timeoutTime = 2 * 60 * 1000
  const expectedOrder = [1, 2]
  const order = []
  const fastify = Fastify({ forceCloseConnections: true })

  fastify.server.setTimeout(timeoutTime)
  fastify.server.keepAliveTimeout = timeoutTime

  fastify.get('/', async (req, reply) => {
    await new Promise((resolve) => {
      setTimeout(resolve, 1000)
    })

    return expectedPayload
  })

  fastify.addHook('onClose', () => {
    order.push(1)
  })

  await fastify.listen({ port: 0 })
  const addresses = fastify.addresses()
  const testPlan = (addresses.length * 2) + 1

  t.plan(testPlan)

  for (const addr of addresses) {
    const { family, address, port } = addr
    const host = family === 'IPv6' ? `[${address}]` : address
    const client = new Client(`http://${host}:${port}`, {
      keepAliveTimeout: 1 * 60 * 1000
    })

    client.request({ path: '/', method: 'GET' })
      .then((res) => res.body.json(), err => t.assert.ifError(err))
      .then(json => {
        t.assert.deepEqual(json, expectedPayload, 'should payload match')
        t.assert.ok(!client.closed, 'should client not be closed')
      }, err => t.assert.ifError(err))
  }

  await new Promise((resolve, reject) => {
    setTimeout(() => {
      fastify.close(err => {
        order.push(2)
        t.assert.deepEqual(order, expectedOrder)

        if (err) t.assert.ifError(err)
        else resolve()
      })
    }, 2000)
  })
})

test('shutsdown while keep-alive connections are active (non-async, custom)', (t, done) => {
  t.plan(5)

  const timeoutTime = 2 * 60 * 1000
  const fastify = Fastify({
    forceCloseConnections: true,
    serverFactory (handler) {
      const server = http.createServer(handler)

      server.closeAllConnections = null

      return server
    }
  })

  fastify.server.setTimeout(timeoutTime)
  fastify.server.keepAliveTimeout = timeoutTime

  fastify.get('/', (req, reply) => {
    reply.send({ hello: 'world' })
  })

  fastify.listen({ port: 0 }, (err, address) => {
    t.assert.ifError(err)

    const client = new Client(
      'http://localhost:' + fastify.server.address().port,
      { keepAliveTimeout: 1 * 60 * 1000 }
    )
    client.request({ path: '/', method: 'GET' }, (err, response) => {
      t.assert.ifError(err)
      t.assert.strictEqual(client.closed, false)

      fastify.close((err) => {
        t.assert.ifError(err)

        // Due to the nature of the way we reap these keep-alive connections,
        // there hasn't been enough time before the server fully closed in order
        // for the client to have seen the socket get destroyed. The mere fact
        // that we have reached this callback is enough indication that the
        // feature being tested works as designed.
        t.assert.strictEqual(client.closed, false)

        done()
      })
    })
  })
})

test('preClose callback', (t, done) => {
  t.plan(5)
  const fastify = Fastify()
  fastify.addHook('onClose', onClose)
  let preCloseCalled = false
  function onClose (instance, done) {
    t.assert.strictEqual(preCloseCalled, true)
    done()
  }
  fastify.addHook('preClose', preClose)

  function preClose (done) {
    t.assert.ok(typeof this === typeof fastify)
    preCloseCalled = true
    done()
  }

  fastify.listen({ port: 0 }, err => {
    t.assert.ifError(err)

    fastify.close((err) => {
      t.assert.ifError(err)
      t.assert.ok('close callback')
      done()
    })
  })
})

test('preClose async', async t => {
  t.plan(2)
  const fastify = Fastify()
  fastify.addHook('onClose', onClose)
  let preCloseCalled = false
  async function onClose () {
    t.assert.strictEqual(preCloseCalled, true)
  }
  fastify.addHook('preClose', preClose)

  async function preClose () {
    preCloseCalled = true
    t.assert.ok(typeof this === typeof fastify)
  }

  await fastify.listen({ port: 0 })

  await fastify.close()
})

test('preClose runs exactly once with a child plugin', async t => {
  t.plan(1)
  const fastify = Fastify()
  let count = 0

  fastify.register(async (child) => {
    child.get('/x', async () => 'ok')
  })
  fastify.addHook('preClose', async () => { count++ })

  await fastify.ready()
  await fastify.close()

  t.assert.strictEqual(count, 1)
})

test('preClose runs exactly once with nested child plugins', async t => {
  t.plan(1)
  const fastify = Fastify()
  let count = 0

  fastify.register(async (child) => {
    child.register(async (grandchild) => {
      grandchild.get('/y', async () => 'ok')
    })
  })
  fastify.addHook('preClose', async () => { count++ })

  await fastify.ready()
  await fastify.close()

  t.assert.strictEqual(count, 1)
})

test('preClose execution order', (t, done) => {
  t.plan(4)
  const fastify = Fastify()
  const order = []
  fastify.addHook('onClose', onClose)
  function onClose (instance, done) {
    t.assert.deepStrictEqual(order, [1, 2, 3])
    done()
  }

  fastify.addHook('preClose', (done) => {
    setTimeout(function () {
      order.push(1)
      done()
    }, 200)
  })

  fastify.addHook('preClose', async () => {
    await sleep(100)
    order.push(2)
  })

  fastify.addHook('preClose', (done) => {
    setTimeout(function () {
      order.push(3)
      done()
    }, 100)
  })

  fastify.listen({ port: 0 }, err => {
    t.assert.ifError(err)

    fastify.close((err) => {
      t.assert.ifError(err)
      t.assert.ok('close callback')
      done()
    })
  })
})

test('preClose hooks all run when one of them fails', async t => {
  const fastify = Fastify()
  const order = []

  fastify.addHook('preClose', async () => {
    order.push('first')
    throw new Error('first preClose failed')
  })
  fastify.addHook('preClose', async () => {
    order.push('second')
  })
  fastify.register(async (child) => {
    child.addHook('preClose', async () => {
      order.push('child')
    })
  })
  fastify.addHook('onClose', async () => {
    order.push('onClose')
  })

  await fastify.ready()
  await t.assert.rejects(fastify.close(), { message: 'first preClose failed' })
  t.assert.deepStrictEqual(order, ['first', 'second', 'child', 'onClose'])
})

test('preClose hooks all run when a callback hook reports an error', async t => {
  const fastify = Fastify()
  const order = []

  fastify.addHook('preClose', (done) => {
    order.push('first')
    done(new Error('callback preClose failed'))
  })
  fastify.addHook('preClose', (done) => {
    order.push('second')
    done()
  })

  await fastify.ready()
  await t.assert.rejects(fastify.close(), { message: 'callback preClose failed' })
  t.assert.deepStrictEqual(order, ['first', 'second'])
})

test('preClose failure in a child scope does not skip other scopes', async t => {
  const fastify = Fastify()
  const order = []

  fastify.register(async (child) => {
    child.addHook('preClose', async () => {
      order.push('child first')
      throw new Error('child preClose failed')
    })
    child.addHook('preClose', async () => {
      order.push('child second')
    })
  })
  fastify.register(async (child) => {
    child.addHook('preClose', async () => {
      order.push('sibling')
    })
  })

  await fastify.ready()
  await t.assert.rejects(fastify.close(), { message: 'child preClose failed' })
  t.assert.deepStrictEqual(order, ['child first', 'child second', 'sibling'])
})

test('preClose hook after a timed out hook still runs', async t => {
  const fastify = Fastify({ pluginTimeout: 100 })
  const order = []

  fastify.addHook('preClose', function hangingFirst (done) {
    order.push('hangingFirst')
  })
  fastify.addHook('preClose', async function innocentSecond () {
    order.push('innocentSecond')
  })
  fastify.addHook('preClose', async function thirdHook () {
    order.push('thirdHook')
  })

  await fastify.ready()
  await t.assert.rejects(fastify.close(), {
    code: 'FST_ERR_HOOK_TIMEOUT',
    message: 'A callback for \'preClose\' hook "hangingFirst" timed out. You may have forgotten to call \'done\' function or to resolve a Promise'
  })
  t.assert.deepStrictEqual(order, ['hangingFirst', 'innocentSecond', 'thirdHook'])
})

test('child preClose hooks still run when a parent hook times out', async t => {
  const fastify = Fastify({ pluginTimeout: 100 })
  const order = []

  fastify.addHook('preClose', function parentHanging (done) {
    order.push('parentHanging')
  })
  fastify.register(async (child) => {
    child.addHook('preClose', async function childFirst () {
      order.push('childFirst')
    })
    child.addHook('preClose', async function childSecond () {
      order.push('childSecond')
    })
  })

  await fastify.ready()
  await t.assert.rejects(fastify.close(), {
    code: 'FST_ERR_HOOK_TIMEOUT',
    message: 'A callback for \'preClose\' hook "parentHanging" timed out. You may have forgotten to call \'done\' function or to resolve a Promise'
  })
  t.assert.deepStrictEqual(order, ['parentHanging', 'childFirst', 'childSecond'])
})

test('a late rejection does not replace the timeout recorded by a child preClose scope', async t => {
  const fastify = Fastify({ pluginTimeout: 100 })
  let rejectParent
  let childFinished = false

  fastify.addHook('preClose', function parentHanging () {
    return new Promise((resolve, reject) => { rejectParent = reject })
  })
  fastify.register(async (child) => {
    child.addHook('preClose', async function childPending () {
      // this hook starts once the parent has timed out: reject the parent now
      // and stay pending while the rejection is handled
      rejectParent(new Error('late failure'))
      await new Promise(resolve => setImmediate(resolve))
      childFinished = true
    })
  })

  await fastify.ready()
  await t.assert.rejects(fastify.close(), {
    code: 'FST_ERR_HOOK_TIMEOUT',
    message: 'A callback for \'preClose\' hook "parentHanging" timed out. You may have forgotten to call \'done\' function or to resolve a Promise'
  })
  t.assert.strictEqual(childFinished, true)
})

test('timed out anonymous preClose hook does not blame the next hook', async t => {
  const fastify = Fastify({ pluginTimeout: 100 })
  const order = []

  fastify.addHook('preClose', (done) => {
    order.push('anonymous')
  })
  fastify.addHook('preClose', async function trailingNamed () {
    order.push('trailingNamed')
  })

  await fastify.ready()
  await t.assert.rejects(fastify.close(), {
    code: 'FST_ERR_HOOK_TIMEOUT',
    message: 'A callback for \'preClose\' hook timed out. You may have forgotten to call \'done\' function or to resolve a Promise'
  })
  t.assert.deepStrictEqual(order, ['anonymous', 'trailingNamed'])
})

for (const value of [null, undefined]) {
  for (const [style, hook] of [
    ['sync', () => { throw value }],
    ['callback', function (_done) { throw value }],
    ['async', async () => { throw value }]
  ]) {
    test(`preClose rejects and remaining hooks run when the ${style} hook throws ${value}`, async t => {
      const fastify = Fastify()
      const nextHook = t.mock.fn()
      fastify.addHook('preClose', hook)
      fastify.addHook('preClose', nextHook)

      await fastify.ready()
      await t.assert.rejects(fastify.close(), { code: 'FST_ERR_SEND_UNDEFINED_ERR' })
      t.assert.strictEqual(nextHook.mock.callCount(), 1)
    })
  }
}

test('preClose callback hook that calls done and then throws fails close', async t => {
  const fastify = Fastify()
  const order = []

  fastify.addHook('preClose', (done) => {
    order.push('first')
    done()
    throw new Error('thrown after done')
  })
  fastify.addHook('preClose', async () => {
    order.push('second')
  })

  await fastify.ready()
  await t.assert.rejects(fastify.close(), { message: 'thrown after done' })
  t.assert.deepStrictEqual(order, ['first', 'second'])
})

test('does not destroy connections with in-flight requests (forceCloseConnections - idle)', { skip: noSupport }, async t => {
  const fastify = Fastify({ forceCloseConnections: 'idle' })

  fastify.get('/', async () => {
    // the server starts closing while this request is still being served
    fastify.close()
    await sleep(200)
    return { hello: 'world' }
  })

  await fastify.listen({ port: 0 })

  const client = new Client('http://localhost:' + fastify.server.address().port)
  t.after(() => client.close())

  const response = await client.request({ path: '/', method: 'GET' })
  t.assert.strictEqual(response.statusCode, 200)
  t.assert.deepStrictEqual(await response.body.json(), { hello: 'world' })
})

test('does not destroy connections with in-flight requests (default options)', async t => {
  const fastify = Fastify()

  fastify.get('/', async () => {
    fastify.close()
    await sleep(200)
    return { hello: 'world' }
  })

  await fastify.listen({ port: 0 })

  const client = new Client('http://localhost:' + fastify.server.address().port)
  t.after(() => client.close())

  const response = await client.request({ path: '/', method: 'GET' })
  t.assert.strictEqual(response.statusCode, 200)
  t.assert.deepStrictEqual(await response.body.json(), { hello: 'world' })
})
