'use strict'

const stream = require('node:stream')
const http = require('node:http')
const { ReadableStream } = require('node:stream/web')
const split = require('split2')
const { test } = require('node:test')
const Fastify = require('..')
const createError = require('@fastify/error')

test("HEAD route should handle stream.on('error')", (t, done) => {
  t.plan(6)

  const resStream = stream.Readable.from('Hello with error!')
  const logStream = split(JSON.parse)
  const expectedError = new Error('Hello!')
  const fastify = Fastify({
    logger: {
      stream: logStream,
      level: 'error'
    }
  })

  fastify.route({
    method: 'GET',
    path: '/more-coffee',
    exposeHeadRoute: true,
    handler: (req, reply) => {
      process.nextTick(() => resStream.emit('error', expectedError))
      return resStream
    }
  })

  logStream.once('data', line => {
    const { message, stack } = expectedError
    t.assert.deepStrictEqual(line.err, { type: 'Error', message, stack })
    t.assert.strictEqual(line.msg, 'Error on Stream found for HEAD route')
    t.assert.strictEqual(line.level, 50)
  })

  fastify.inject({
    method: 'HEAD',
    url: '/more-coffee'
  }, (error, res) => {
    t.assert.ifError(error)
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.strictEqual(res.headers['content-type'], undefined)
    done()
  })
})

test('HEAD route should handle ReadableStream.cancel() error', (t, done) => {
  t.plan(7)

  const logStream = split(JSON.parse)
  const expectedError = new Error('Cancel error!')
  const fastify = Fastify({
    logger: {
      stream: logStream,
      level: 'error'
    }
  })

  fastify.route({
    method: 'GET',
    path: '/web-stream',
    exposeHeadRoute: true,
    handler: (req, reply) => {
      const webStream = new ReadableStream({
        start (controller) {
          controller.enqueue('Hello from web stream!')
        },
        cancel (reason) {
          t.assert.strictEqual(reason, 'Stream cancelled by HEAD route')
          throw expectedError
        }
      })
      return webStream
    }
  })

  logStream.once('data', line => {
    const { message, stack } = expectedError
    t.assert.deepStrictEqual(line.err, { type: 'Error', message, stack })
    t.assert.strictEqual(line.msg, 'Error on Stream found for HEAD route')
    t.assert.strictEqual(line.level, 50)
  })

  fastify.inject({
    method: 'HEAD',
    url: '/web-stream'
  }, (error, res) => {
    t.assert.ifError(error)
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.strictEqual(res.headers['content-type'], undefined)
    done()
  })
})

test('HEAD route mirrors status and headers of a web Response returned by GET', async t => {
  t.plan(6)

  const fastify = Fastify()

  fastify.get('/web-response', (req, reply) => {
    reply.send(new Response('hello world', {
      status: 201,
      headers: { 'x-demo': 'yes', 'content-type': 'text/plain' }
    }))
  })

  const getRes = await fastify.inject({ method: 'GET', url: '/web-response' })
  t.assert.strictEqual(getRes.statusCode, 201)
  t.assert.strictEqual(getRes.body, 'hello world')

  const headRes = await fastify.inject({ method: 'HEAD', url: '/web-response' })
  t.assert.strictEqual(headRes.statusCode, 201)
  t.assert.strictEqual(headRes.headers['x-demo'], 'yes')
  t.assert.strictEqual(headRes.headers['content-type'], 'text/plain')
  t.assert.strictEqual(headRes.body, '')
})

test('HEAD route cancels the body stream of a web Response', (t, done) => {
  t.plan(3)

  const fastify = Fastify()

  fastify.get('/web-response-stream', (req, reply) => {
    return new Response(new ReadableStream({
      start (controller) {
        controller.enqueue('hi')
      },
      cancel (reason) {
        t.assert.strictEqual(reason, 'Stream cancelled by HEAD route')
      }
    }), { status: 200 })
  })

  fastify.inject({
    method: 'HEAD',
    url: '/web-response-stream'
  }, (error, res) => {
    t.assert.ifError(error)
    t.assert.strictEqual(res.statusCode, 200)
    done()
  })
})

test('HEAD route keeps GET error when web Response body is locked', async t => {
  t.plan(3)

  const fastify = Fastify()

  fastify.get('/web-response-locked', (req, reply) => {
    const body = new ReadableStream({
      start (controller) {
        controller.enqueue('x')
      }
    })
    const response = new Response(body)
    body.getReader()
    return response
  })

  const getRes = await fastify.inject({ method: 'GET', url: '/web-response-locked' })
  t.assert.strictEqual(getRes.statusCode, 500)
  t.assert.strictEqual(getRes.json().code, 'FST_ERR_REP_READABLE_STREAM_LOCKED')

  const headRes = await fastify.inject({ method: 'HEAD', url: '/web-response-locked' })
  t.assert.strictEqual(headRes.statusCode, 500)
})

test('HEAD route should handle web Response body.cancel() error via logController', (t, done) => {
  t.plan(6)

  const logStream = split(JSON.parse)
  const expectedError = new Error('Response cancel error!')
  const fastify = Fastify({
    logger: {
      stream: logStream,
      level: 'error'
    }
  })

  fastify.get('/web-response-cancel-error', (req, reply) => {
    return new Response(new ReadableStream({
      start (controller) {
        controller.enqueue('hi')
      },
      cancel (reason) {
        t.assert.strictEqual(reason, 'Stream cancelled by HEAD route')
        throw expectedError
      }
    }), { status: 200 })
  })

  logStream.once('data', line => {
    const { message, stack } = expectedError
    t.assert.deepStrictEqual(line.err, { type: 'Error', message, stack })
    t.assert.strictEqual(line.msg, 'Error on Stream found for HEAD route')
    t.assert.strictEqual(line.level, 50)
  })

  fastify.inject({
    method: 'HEAD',
    url: '/web-response-cancel-error'
  }, (error, res) => {
    t.assert.ifError(error)
    t.assert.strictEqual(res.statusCode, 200)
    done()
  })
})

test('HEAD route keeps GET error when web Response body is already consumed', async t => {
  t.plan(4)

  const fastify = Fastify()

  fastify.get('/web-response-consumed', async (req, reply) => {
    const response = new Response('hello world')
    await response.text()
    return response
  })

  const getRes = await fastify.inject({ method: 'GET', url: '/web-response-consumed' })
  t.assert.strictEqual(getRes.statusCode, 500)
  t.assert.strictEqual(getRes.json().code, 'FST_ERR_REP_RESPONSE_BODY_CONSUMED')

  const headRes = await fastify.inject({ method: 'HEAD', url: '/web-response-consumed' })
  t.assert.strictEqual(headRes.statusCode, 500)
  t.assert.strictEqual(headRes.body, '')
})

test('HEAD route mirrors a web Response without a body', async t => {
  t.plan(6)

  const fastify = Fastify()

  fastify.get('/web-response-no-content', (req, reply) => {
    return new Response(null, { status: 204, headers: { 'x-demo': 'yes' } })
  })

  fastify.get('/web-response-redirect', (req, reply) => {
    return Response.redirect('http://example.com/elsewhere', 302)
  })

  const noContent = await fastify.inject({ method: 'HEAD', url: '/web-response-no-content' })
  t.assert.strictEqual(noContent.statusCode, 204)
  t.assert.strictEqual(noContent.headers['x-demo'], 'yes')
  t.assert.strictEqual(noContent.headers['content-length'], undefined)

  const redirect = await fastify.inject({ method: 'HEAD', url: '/web-response-redirect' })
  t.assert.strictEqual(redirect.statusCode, 302)
  t.assert.strictEqual(redirect.headers.location, 'http://example.com/elsewhere')
  t.assert.strictEqual(redirect.body, '')
})

test('HEAD route does not forward hop-by-hop headers of a web Response', async t => {
  t.plan(7)

  const fastify = Fastify()

  fastify.get('/web-response-hop-by-hop', (req, reply) => {
    return new Response('hello world', {
      headers: {
        'transfer-encoding': 'chunked',
        connection: 'close',
        'keep-alive': 'timeout=5',
        'x-demo': 'yes'
      }
    })
  })

  const getRes = await fastify.inject({ method: 'GET', url: '/web-response-hop-by-hop' })
  t.assert.strictEqual(getRes.statusCode, 200)
  t.assert.strictEqual(getRes.headers['keep-alive'], undefined)

  const headRes = await fastify.inject({ method: 'HEAD', url: '/web-response-hop-by-hop' })
  t.assert.strictEqual(headRes.statusCode, 200)
  t.assert.strictEqual(headRes.headers['x-demo'], 'yes')
  t.assert.strictEqual(headRes.headers['transfer-encoding'], undefined)
  t.assert.strictEqual(headRes.headers['keep-alive'], undefined)
  t.assert.notStrictEqual(headRes.headers.connection, 'close')
})

test('HEAD route drops the content-length of an encoded web Response like GET', async t => {
  t.plan(4)

  const fastify = Fastify()

  fastify.get('/', () => new Response('hello world', {
    headers: { 'content-encoding': 'gzip', 'content-length': '41' }
  }))

  fastify.get('/identity', () => new Response('hello world', {
    headers: { 'content-encoding': 'identity', 'content-length': '11' }
  }))

  const getRes = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(getRes.headers['content-length'], undefined)

  const headRes = await fastify.inject({ method: 'HEAD', url: '/' })
  t.assert.strictEqual(headRes.headers['content-length'], undefined)

  const getIdentity = await fastify.inject({ method: 'GET', url: '/identity' })
  t.assert.strictEqual(getIdentity.headers['content-length'], '11')

  const headIdentity = await fastify.inject({ method: 'HEAD', url: '/identity' })
  t.assert.strictEqual(headIdentity.headers['content-length'], '11')
})

test('HEAD route should be exposed by default', async t => {
  t.plan(5)

  const resStream = stream.Readable.from('Hello with error!')
  const resJson = { hello: 'world' }
  const fastify = Fastify()

  fastify.route({
    method: 'GET',
    path: '/without-flag',
    handler: (req, reply) => {
      return resStream
    }
  })

  fastify.route({
    exposeHeadRoute: true,
    method: 'GET',
    path: '/with-flag',
    handler: (req, reply) => {
      return resJson
    }
  })

  let res = await fastify.inject({
    method: 'HEAD',
    url: '/without-flag'
  })
  t.assert.strictEqual(res.statusCode, 200)

  res = await fastify.inject({
    method: 'HEAD',
    url: '/with-flag'
  })
  t.assert.strictEqual(res.statusCode, 200)
  t.assert.strictEqual(res.headers['content-type'], 'application/json; charset=utf-8')
  t.assert.strictEqual(res.headers['content-length'], `${Buffer.byteLength(JSON.stringify(resJson))}`)
  t.assert.strictEqual(res.body, '')
})

test('HEAD route should be exposed if route exposeHeadRoute is set', async t => {
  t.plan(5)

  const resBuffer = Buffer.from('I am a coffee!')
  const resJson = { hello: 'world' }
  const fastify = Fastify({ exposeHeadRoutes: false })

  fastify.route({
    exposeHeadRoute: true,
    method: 'GET',
    path: '/one',
    handler: (req, reply) => {
      return resBuffer
    }
  })

  fastify.route({
    method: 'GET',
    path: '/two',
    handler: (req, reply) => {
      return resJson
    }
  })

  let res = await fastify.inject({
    method: 'HEAD',
    url: '/one'
  })
  t.assert.strictEqual(res.statusCode, 200)
  t.assert.strictEqual(res.headers['content-type'], 'application/octet-stream')
  t.assert.strictEqual(res.headers['content-length'], `${resBuffer.byteLength}`)
  t.assert.strictEqual(res.body, '')

  res = await fastify.inject({
    method: 'HEAD',
    url: '/two'
  })
  t.assert.strictEqual(res.statusCode, 404)
})

test('Set a custom HEAD route before GET one without disabling exposeHeadRoutes (global)', (t, done) => {
  t.plan(6)

  const resBuffer = Buffer.from('I am a coffee!')
  const fastify = Fastify({
    exposeHeadRoutes: true
  })

  fastify.route({
    method: 'HEAD',
    path: '/one',
    handler: (req, reply) => {
      reply.header('content-type', 'application/pdf')
      reply.header('content-length', `${resBuffer.byteLength}`)
      reply.header('x-custom-header', 'some-custom-header')
      reply.send()
    }
  })

  fastify.route({
    method: 'GET',
    path: '/one',
    handler: (req, reply) => {
      return resBuffer
    }
  })

  fastify.inject({
    method: 'HEAD',
    url: '/one'
  }, (error, res) => {
    t.assert.ifError(error)
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.strictEqual(res.headers['content-type'], 'application/pdf')
    t.assert.strictEqual(res.headers['content-length'], `${resBuffer.byteLength}`)
    t.assert.strictEqual(res.headers['x-custom-header'], 'some-custom-header')
    t.assert.strictEqual(res.body, '')
    done()
  })
})

test('Set a custom HEAD route before GET one without disabling exposeHeadRoutes (route)', (t, done) => {
  t.plan(6)

  const fastify = Fastify()

  const resBuffer = Buffer.from('I am a coffee!')

  fastify.route({
    method: 'HEAD',
    path: '/one',
    handler: (req, reply) => {
      reply.header('content-type', 'application/pdf')
      reply.header('content-length', `${resBuffer.byteLength}`)
      reply.header('x-custom-header', 'some-custom-header')
      reply.send()
    }
  })

  fastify.route({
    method: 'GET',
    exposeHeadRoute: true,
    path: '/one',
    handler: (req, reply) => {
      return resBuffer
    }
  })

  fastify.inject({
    method: 'HEAD',
    url: '/one'
  }, (error, res) => {
    t.assert.ifError(error)
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.strictEqual(res.headers['content-type'], 'application/pdf')
    t.assert.strictEqual(res.headers['content-length'], `${resBuffer.byteLength}`)
    t.assert.strictEqual(res.headers['x-custom-header'], 'some-custom-header')
    t.assert.strictEqual(res.body, '')
    done()
  })
})

test('HEAD routes properly auto created for GET routes when prefixTrailingSlash: \'no-slash\'', (t, done) => {
  t.plan(2)

  const fastify = Fastify()

  fastify.register(function routes (f, opts, next) {
    f.route({
      method: 'GET',
      url: '/',
      exposeHeadRoute: true,
      prefixTrailingSlash: 'no-slash',
      handler: (req, reply) => {
        reply.send({ hello: 'world' })
      }
    })

    next()
  }, { prefix: '/prefix' })

  fastify.inject({ url: '/prefix/prefix', method: 'HEAD' }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 404)
    done()
  })
})

test('HEAD routes properly auto created for GET routes when prefixTrailingSlash: \'both\'', async t => {
  t.plan(3)

  const fastify = Fastify()

  fastify.register(function routes (f, opts, next) {
    f.route({
      method: 'GET',
      url: '/',
      exposeHeadRoute: true,
      prefixTrailingSlash: 'both',
      handler: (req, reply) => {
        reply.send({ hello: 'world' })
      }
    })

    next()
  }, { prefix: '/prefix' })

  const doublePrefixReply = await fastify.inject({ url: '/prefix/prefix', method: 'HEAD' })
  const trailingSlashReply = await fastify.inject({ url: '/prefix/', method: 'HEAD' })
  const noneTrailingReply = await fastify.inject({ url: '/prefix', method: 'HEAD' })

  t.assert.strictEqual(doublePrefixReply.statusCode, 404)
  t.assert.strictEqual(trailingSlashReply.statusCode, 200)
  t.assert.strictEqual(noneTrailingReply.statusCode, 200)
})

test('HEAD routes declared explicitly follow prefixTrailingSlash: \'both\'', async t => {
  t.plan(2)

  const fastify = Fastify()

  fastify.register(function routes (f, opts, next) {
    f.route({
      method: 'HEAD',
      url: '/',
      prefixTrailingSlash: 'both',
      handler: (req, reply) => {
        reply.send()
      }
    })

    next()
  }, { prefix: '/prefix' })

  const noneTrailingReply = await fastify.inject({ url: '/prefix', method: 'HEAD' })
  const trailingSlashReply = await fastify.inject({ url: '/prefix/', method: 'HEAD' })

  t.assert.strictEqual(noneTrailingReply.statusCode, 200)
  t.assert.strictEqual(trailingSlashReply.statusCode, 200)
})

test('HEAD routes declared explicitly follow prefixTrailingSlash: \'no-slash\'', async t => {
  t.plan(2)

  const fastify = Fastify()

  fastify.register(function routes (f, opts, next) {
    f.route({
      method: 'HEAD',
      url: '/',
      prefixTrailingSlash: 'no-slash',
      handler: (req, reply) => {
        reply.send()
      }
    })

    next()
  }, { prefix: '/prefix' })

  const noneTrailingReply = await fastify.inject({ url: '/prefix', method: 'HEAD' })
  const trailingSlashReply = await fastify.inject({ url: '/prefix/', method: 'HEAD' })

  t.assert.strictEqual(noneTrailingReply.statusCode, 200)
  t.assert.strictEqual(trailingSlashReply.statusCode, 404)
})

test('HEAD routes declared explicitly follow prefixTrailingSlash: \'slash\'', async t => {
  t.plan(2)

  const fastify = Fastify()

  fastify.register(function routes (f, opts, next) {
    f.route({
      method: 'HEAD',
      url: '/',
      prefixTrailingSlash: 'slash',
      handler: (req, reply) => {
        reply.send()
      }
    })

    next()
  }, { prefix: '/prefix' })

  const noneTrailingReply = await fastify.inject({ url: '/prefix', method: 'HEAD' })
  const trailingSlashReply = await fastify.inject({ url: '/prefix/', method: 'HEAD' })

  t.assert.strictEqual(noneTrailingReply.statusCode, 404)
  t.assert.strictEqual(trailingSlashReply.statusCode, 200)
})

test('GET route with body schema should throw', t => {
  t.plan(1)

  const fastify = Fastify()

  t.assert.throws(() => {
    fastify.route({
      method: 'GET',
      path: '/get',
      schema: {
        body: {}
      },
      handler: function (req, reply) {
        reply.send({ hello: 'world' })
      }
    })
  }, createError('FST_ERR_ROUTE_BODY_VALIDATION_SCHEMA_NOT_SUPPORTED', 'Body validation schema for GET:/get route is not supported!')())
})

test('HEAD route with body schema should throw', t => {
  t.plan(1)

  const fastify = Fastify()

  t.assert.throws(() => {
    fastify.route({
      method: 'HEAD',
      path: '/shouldThrow',
      schema: {
        body: {}
      },
      handler: function (req, reply) {
        reply.send({ hello: 'world' })
      }
    })
  }, createError('FST_ERR_ROUTE_BODY_VALIDATION_SCHEMA_NOT_SUPPORTED', 'Body validation schema for HEAD:/shouldThrow route is not supported!')())
})

test('[HEAD, GET] route with body schema should throw', t => {
  t.plan(1)

  const fastify = Fastify()

  t.assert.throws(() => {
    fastify.route({
      method: ['HEAD', 'GET'],
      path: '/shouldThrowHead',
      schema: {
        body: {}
      },
      handler: function (req, reply) {
        reply.send({ hello: 'world' })
      }
    })
  }, createError('FST_ERR_ROUTE_BODY_VALIDATION_SCHEMA_NOT_SUPPORTED', 'Body validation schema for HEAD:/shouldThrowHead route is not supported!')())
})

test('GET route with body schema should throw - shorthand', t => {
  t.plan(1)

  const fastify = Fastify()

  t.assert.throws(() => {
    fastify.get('/shouldThrow', {
      schema: {
        body: {}
      }
    },
    function (req, reply) {
      reply.send({ hello: 'world' })
    }
    )
  }, createError('FST_ERR_ROUTE_BODY_VALIDATION_SCHEMA_NOT_SUPPORTED', 'Body validation schema for GET:/shouldThrow route is not supported!')())
})

test('HEAD route with body schema should throw - shorthand', t => {
  t.plan(1)

  const fastify = Fastify()

  t.assert.throws(() => {
    fastify.head('/shouldThrow2', {
      schema: {
        body: {}
      }
    },
    function (req, reply) {
      reply.send({ hello: 'world' })
    }
    )
  }, createError('FST_ERR_ROUTE_BODY_VALIDATION_SCHEMA_NOT_SUPPORTED', 'Body validation schema for HEAD:/shouldThrow2 route is not supported!')())
})

test('GET web stream logs ReadableStream.cancel() error when the response is destroyed', (t, done) => {
  const logStream = split(JSON.parse)
  const fastify = Fastify({
    logger: {
      stream: logStream,
      level: 'warn'
    }
  })

  fastify.get('/web-stream', (req, reply) => {
    const webStream = new ReadableStream({
      start (controller) {
        controller.enqueue(new TextEncoder().encode('first chunk'))
      },
      cancel () {
        throw new Error('cancel failed')
      }
    })
    setTimeout(() => reply.raw.destroy(), 50)
    return webStream
  })

  let logged = false
  logStream.on('data', line => {
    if (line.msg === 'response terminated with an error with headers already sent') {
      logged = true
      t.assert.strictEqual(line.err.message, 'cancel failed')
      t.assert.strictEqual(line.level, 40)
      setImmediate(() => {
        t.assert.ok(logged)
        fastify.close().then(() => done())
      })
    }
  })

  fastify.listen({ port: 0 }, (err, address) => {
    t.assert.ifError(err)
    const url = new URL(address)
    const req = http.request({ hostname: url.hostname, port: url.port, path: '/web-stream' }, res => {
      res.resume()
    })
    req.on('error', () => {})
    req.end()
  })
})
