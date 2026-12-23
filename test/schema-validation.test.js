'use strict'

const { test } = require('node:test')
const Fastify = require('..')

const AJV = require('ajv')
const Schema = require('fluent-json-schema')
const { waitForCb } = require('./helper')
const { kRequestContentType } = require('../lib/symbols')
const { spyWarning } = require('process-warning')
const { FSTSEC002, FSTSEC003 } = require('../lib/warnings')

const customSchemaCompilers = {
  body: new AJV({
    coerceTypes: false
  }),
  params: new AJV({
    coerceTypes: true
  }),
  querystring: new AJV({
    coerceTypes: true
  })
}

const customValidatorCompiler = req => {
  if (!req.httpPart) {
    throw new Error('Missing httpPart')
  }

  const compiler = customSchemaCompilers[req.httpPart]

  if (!compiler) {
    throw new Error(`Missing compiler for ${req.httpPart}`)
  }

  return compiler.compile(req.schema)
}

const schemaA = {
  $id: 'urn:schema:foo',
  type: 'object',
  definitions: {
    foo: { type: 'integer' }
  },
  properties: {
    foo: { $ref: '#/definitions/foo' }
  }
}
const schemaBRefToA = {
  $id: 'urn:schema:response',
  type: 'object',
  required: ['foo'],
  properties: {
    foo: { $ref: 'urn:schema:foo#/definitions/foo' }
  }
}

const schemaCRefToB = {
  $id: 'urn:schema:request',
  type: 'object',
  required: ['foo'],
  properties: {
    foo: { $ref: 'urn:schema:response#/properties/foo' }
  }
}

const schemaArtist = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    work: { type: 'string' }
  },
  required: ['name', 'work']
}

test('Basic validation test', (t, testDone) => {
  t.plan(6)

  const fastify = Fastify()
  fastify.post('/', {
    schema: {
      body: schemaArtist
    }
  }, function (req, reply) {
    reply.code(200).send(req.body.name)
  })

  const completion = waitForCb({ steps: 2 })
  fastify.inject({
    method: 'POST',
    payload: {
      name: 'michelangelo',
      work: 'sculptor, painter, architect and poet'
    },
    url: '/'
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.deepStrictEqual(res.payload, 'michelangelo')
    t.assert.strictEqual(res.statusCode, 200)
    completion.stepIn()
  })
  fastify.inject({
    method: 'POST',
    payload: { name: 'michelangelo' },
    url: '/'
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.deepStrictEqual(res.json(), { statusCode: 400, code: 'FST_ERR_VALIDATION', error: 'Bad Request', message: "body must have required property 'work'" })
    t.assert.strictEqual(res.statusCode, 400)
    completion.stepIn()
  })
  completion.patience.then(testDone)
})

test('Different schema per content type', (t, testDone) => {
  t.plan(12)

  const fastify = Fastify()
  fastify.addContentTypeParser('application/octet-stream', {
    parseAs: 'buffer'
  }, async function (_, payload) {
    return payload
  })
  fastify.post('/', {
    schema: {
      body: {
        content: {
          'application/json': {
            schema: schemaArtist
          },
          'application/octet-stream': {
            schema: {} // Skip validation
          },
          'text/plain': {
            schema: { type: 'string' }
          }
        }
      }
    }
  }, async function (req, reply) {
    return reply.send(req.body)
  })

  const completion = waitForCb({ steps: 4 })
  fastify.inject({
    url: '/',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: {
      name: 'michelangelo',
      work: 'sculptor, painter, architect and poet'
    }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.deepStrictEqual(JSON.parse(res.payload).name, 'michelangelo')
    t.assert.strictEqual(res.statusCode, 200)
    completion.stepIn()
  })
  fastify.inject({
    url: '/',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { name: 'michelangelo' }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.deepStrictEqual(res.json(), { statusCode: 400, code: 'FST_ERR_VALIDATION', error: 'Bad Request', message: "body must have required property 'work'" })
    t.assert.strictEqual(res.statusCode, 400)
    completion.stepIn()
  })
  fastify.inject({
    url: '/',
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: Buffer.from('AAAAAAAA')
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.deepStrictEqual(res.payload, 'AAAAAAAA')
    t.assert.strictEqual(res.statusCode, 200)
    completion.stepIn()
  })
  fastify.inject({
    url: '/',
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: 'AAAAAAAA'
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.deepStrictEqual(res.payload, 'AAAAAAAA')
    t.assert.strictEqual(res.statusCode, 200)
    completion.stepIn()
  })
  completion.patience.then(testDone)
})

test('A body schema without content validates every parsed media type', async t => {
  const fastify = Fastify()

  const jsonParser = (_request, body, done) => {
    done(null, JSON.parse(body))
  }
  fastify.addContentTypeParser(/^application\/.+\+json$/, { parseAs: 'string' }, jsonParser)
  fastify.addContentTypeParser('*', { parseAs: 'string' }, jsonParser)

  fastify.post('/', {
    schema: { body: schemaArtist }
  }, async function (req, reply) {
    return reply.send(req.body)
  })

  for (const contentType of ['application/vnd.api+json', 'application/x-custom']) {
    const response = await fastify.inject({
      url: '/',
      method: 'POST',
      headers: { 'content-type': contentType },
      payload: JSON.stringify({ name: 'michelangelo' })
    })

    t.assert.strictEqual(response.statusCode, 400)
    t.assert.strictEqual(response.json().code, 'FST_ERR_VALIDATION')
  }
})

test('Reject content type if no schema is defined for it', (t, testDone) => {
  t.plan(3)

  const fastify = Fastify()
  fastify.post('/', {
    schema: {
      body: {
        content: {
          'application/json': {
            schema: schemaArtist
          }
          // No schema for 'text/plain'
        }
      }
    }
  }, async function (req, reply) {
    return reply.send(req.body)
  })
  fastify.inject({
    url: '/',
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: 'AAAAAAAA'
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.deepStrictEqual(res.json(), { statusCode: 415, code: 'FST_ERR_CTP_INVALID_MEDIA_TYPE', error: 'Unsupported Media Type', message: 'Unsupported Media Type' })
    t.assert.strictEqual(res.statusCode, 415)
    testDone()
  })
})

test('Reject content type if no content type schemas are defined', (t, testDone) => {
  t.plan(3)

  const fastify = Fastify()
  fastify.post('/', {
    schema: {
      body: {
        content: {
          // No schemas
        }
      }
    }
  }, async function (req, reply) {
    return reply.send(req.body)
  })
  fastify.inject({
    url: '/',
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: 'AAAAAAAA'
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.deepStrictEqual(res.json(), { statusCode: 415, code: 'FST_ERR_CTP_INVALID_MEDIA_TYPE', error: 'Unsupported Media Type', message: 'Unsupported Media Type' })
    t.assert.strictEqual(res.statusCode, 415)
    testDone()
  })
})

test('Reject a content type explicitly with a `false` schema', async t => {
  t.plan(5)

  const fastify = Fastify()
  fastify.post('/', {
    schema: {
      body: {
        content: {
          'application/json': {
            schema: schemaArtist
          },
          'text/plain': {
            schema: false
          }
        }
      }
    }
  }, async function (req, reply) {
    return reply.send(req.body)
  })

  const rejected = await fastify.inject({
    url: '/',
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: 'AAAAAAAA'
  })
  t.assert.strictEqual(rejected.statusCode, 400)
  t.assert.strictEqual(rejected.json().code, 'FST_ERR_VALIDATION')
  t.assert.strictEqual(rejected.json().message, 'body boolean schema is false')

  const accepted = await fastify.inject({
    url: '/',
    method: 'POST',
    body: { name: 'michelangelo', work: 'sculptor, painter, architect and poet' }
  })
  t.assert.strictEqual(accepted.statusCode, 200)
  t.assert.deepStrictEqual(accepted.json(), { name: 'michelangelo', work: 'sculptor, painter, architect and poet' })
})

test('Reject content types accepted by RegExp and catch-all parsers but absent from the schema', async t => {
  const fastify = Fastify()
  let parserCalls = 0
  let preValidationCalls = 0
  let handlerCalls = 0

  const jsonParser = (_request, body, done) => {
    parserCalls++
    done(null, JSON.parse(body))
  }
  fastify.addContentTypeParser(/^application\/.+\+json$/, { parseAs: 'string' }, jsonParser)
  fastify.addContentTypeParser('*', { parseAs: 'string' }, jsonParser)

  fastify.post('/', {
    attachValidation: true,
    schema: {
      body: {
        content: {
          'application/json': {
            schema: schemaArtist
          }
        }
      }
    },
    preValidation: async () => { preValidationCalls++ }
  }, async function (req, reply) {
    handlerCalls++
    return reply.send(req.body)
  })

  for (const contentType of ['application/vnd.api+json', 'application/x-custom']) {
    const response = await fastify.inject({
      url: '/',
      method: 'POST',
      headers: { 'content-type': contentType },
      payload: JSON.stringify({ name: 'michelangelo' })
    })

    t.assert.strictEqual(response.statusCode, 415)
    t.assert.strictEqual(response.json().code, 'FST_ERR_CTP_INVALID_MEDIA_TYPE')
  }

  // The catch-all parser would otherwise parse a body sent without a
  // Content-Type header.
  const response = await fastify.inject({
    url: '/',
    method: 'POST',
    payload: JSON.stringify({ name: 'michelangelo' })
  })
  t.assert.strictEqual(response.statusCode, 415)
  t.assert.strictEqual(response.json().code, 'FST_ERR_CTP_INVALID_MEDIA_TYPE')

  t.assert.strictEqual(parserCalls, 0)
  t.assert.strictEqual(preValidationCalls, 0)
  t.assert.strictEqual(handlerCalls, 0)
})

test('Reject an unlisted content type even when params are invalid and attachValidation is set', async t => {
  for (const async of [false, true]) {
    await t.test(async ? 'async params validator' : 'default params validator', async t => {
      const fastify = Fastify()
      let handlerCalls = 0
      const asyncParamsCompiler = ({ httpPart }) => {
        if (httpPart === 'params') {
          return async () => { throw new Error('params/id must be integer') }
        }
        return () => true
      }

      fastify.post('/p/:id', {
        attachValidation: true,
        schema: {
          params: {
            type: 'object',
            properties: { id: { type: 'integer' } }
          },
          body: {
            content: {
              'application/json': { schema: { type: 'object' } }
            }
          }
        },
        validatorCompiler: async ? asyncParamsCompiler : undefined
      }, async (req) => {
        handlerCalls++
        return { body: req.body, validationError: req.validationError?.message }
      })

      const unsupported = await fastify.inject({
        method: 'POST',
        url: '/p/notanint',
        headers: { 'content-type': 'text/plain' },
        payload: 'evil'
      })
      t.assert.strictEqual(unsupported.statusCode, 415)
      t.assert.strictEqual(unsupported.json().code, 'FST_ERR_CTP_INVALID_MEDIA_TYPE')

      const missing = await fastify.inject({
        method: 'POST',
        url: '/p/notanint',
        payload: 'evil'
      })
      t.assert.strictEqual(missing.statusCode, 415)
      t.assert.strictEqual(missing.json().code, 'FST_ERR_CTP_INVALID_MEDIA_TYPE')

      t.assert.strictEqual(handlerCalls, 0)

      // A listed content type still reaches the handler with the params error.
      const listed = await fastify.inject({
        method: 'POST',
        url: '/p/notanint',
        payload: { hello: 'world' }
      })
      t.assert.strictEqual(listed.statusCode, 200)
      t.assert.deepStrictEqual(listed.json(), { body: { hello: 'world' }, validationError: 'params/id must be integer' })
      t.assert.strictEqual(handlerCalls, 1)
    })
  }
})

test('Reject malformed JSON with 415 when only text/plain is listed', async t => {
  const fastify = Fastify()

  fastify.post('/', {
    schema: {
      body: {
        content: {
          'text/plain': { schema: { type: 'string' } }
        }
      }
    }
  }, async (req) => req.body)

  const response = await fastify.inject({
    method: 'POST',
    url: '/',
    headers: { 'content-type': 'application/json' },
    payload: '{"malformed'
  })
  t.assert.strictEqual(response.statusCode, 415)
  t.assert.strictEqual(response.json().code, 'FST_ERR_CTP_INVALID_MEDIA_TYPE')
})

test('Accept requests without a body on routes with a content map', async t => {
  const fastify = Fastify()
  const schema = {
    body: {
      content: {
        'application/json': { schema: schemaArtist }
      }
    }
  }
  const handler = async (req) => ({ hasBody: req.body !== undefined })

  fastify.post('/', { schema }, handler)
  fastify.delete('/', { schema }, handler)

  for (const method of ['POST', 'DELETE']) {
    const response = await fastify.inject({ method, url: '/' })
    t.assert.strictEqual(response.statusCode, 200)
    t.assert.deepStrictEqual(response.json(), { hasBody: false })

    const empty = await fastify.inject({ method, url: '/', headers: { 'content-length': '0' } })
    t.assert.strictEqual(empty.statusCode, 200)
    t.assert.deepStrictEqual(empty.json(), { hasBody: false })
  }

  // A Content-Type header still has to be listed, even with an empty body.
  const response = await fastify.inject({
    method: 'POST',
    url: '/',
    headers: { 'content-type': 'text/plain', 'content-length': '0' }
  })
  t.assert.strictEqual(response.statusCode, 415)
  t.assert.strictEqual(response.json().code, 'FST_ERR_CTP_INVALID_MEDIA_TYPE')
})

test('QUERY requests on routes with a content map', async t => {
  const fastify = Fastify()

  fastify.query('/', {
    schema: {
      body: {
        content: {
          'application/json': { schema: { type: 'object' } }
        }
      }
    }
  }, async (req) => req.body)

  // QUERY always requires a Content-Type, whatever the route schema says.
  const missing = await fastify.inject({ method: 'QUERY', url: '/' })
  t.assert.strictEqual(missing.statusCode, 400)
  t.assert.strictEqual(missing.json().code, 'FST_ERR_ROUTE_MISSING_CONTENT_TYPE')

  const unsupported = await fastify.inject({
    method: 'QUERY',
    url: '/',
    headers: { 'content-type': 'text/plain' },
    payload: 'hello'
  })
  t.assert.strictEqual(unsupported.statusCode, 415)
  t.assert.strictEqual(unsupported.json().code, 'FST_ERR_CTP_INVALID_MEDIA_TYPE')

  const listed = await fastify.inject({
    method: 'QUERY',
    url: '/',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    payload: { hello: 'world' }
  })
  t.assert.strictEqual(listed.statusCode, 200)
  t.assert.deepStrictEqual(listed.json(), { hello: 'world' })
})

test('Match body content keys by their essence media type', async t => {
  const fastify = Fastify()
  const content = {
    'Application/JSON': { schema: schemaArtist },
    'text/plain; charset=utf-8': { schema: { type: 'string', maxLength: 5 } }
  }
  const compiledContentTypes = []

  fastify.post('/', {
    schema: { body: { content } },
    validatorCompiler: ({ schema, contentType }) => {
      compiledContentTypes.push(contentType)
      return new AJV().compile(schema)
    }
  }, async (req) => req.body)

  await fastify.ready()

  // The route schema keeps the keys as written, for tools that read it.
  t.assert.deepStrictEqual(Object.keys(content), ['Application/JSON', 'text/plain; charset=utf-8'])
  t.assert.deepStrictEqual(compiledContentTypes, ['application/json', 'text/plain'])

  const invalidJson = await fastify.inject({
    method: 'POST',
    url: '/',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ name: 'michelangelo' })
  })
  t.assert.strictEqual(invalidJson.statusCode, 400)
  t.assert.strictEqual(invalidJson.json().code, 'FST_ERR_VALIDATION')
  t.assert.strictEqual(invalidJson.json().message, "body must have required property 'work'")

  const validJson = await fastify.inject({
    method: 'POST',
    url: '/',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ name: 'michelangelo', work: 'sculptor' })
  })
  t.assert.strictEqual(validJson.statusCode, 200)
  t.assert.deepStrictEqual(validJson.json(), { name: 'michelangelo', work: 'sculptor' })

  for (const contentType of ['text/plain', 'text/plain; charset=utf-8']) {
    const invalidText = await fastify.inject({
      method: 'POST',
      url: '/',
      headers: { 'content-type': contentType },
      payload: 'too long'
    })
    t.assert.strictEqual(invalidText.statusCode, 400, contentType)
    t.assert.strictEqual(invalidText.json().message, 'body must NOT have more than 5 characters', contentType)

    const validText = await fastify.inject({
      method: 'POST',
      url: '/',
      headers: { 'content-type': contentType },
      payload: 'hello'
    })
    t.assert.strictEqual(validText.statusCode, 200, contentType)
    t.assert.strictEqual(validText.payload, 'hello', contentType)
  }
})

test('Match body content keys with surrounding whitespace and parameters', async t => {
  const fastify = Fastify()

  fastify.post('/', {
    schema: {
      body: {
        content: {
          ' application/json ': { schema: schemaArtist },
          'Application/JSON; charset=utf-8': { schema: schemaArtist }
        }
      }
    }
  }, async (req) => req.body)

  await t.assert.rejects(fastify.ready(), {
    code: 'FST_ERR_SCH_CONTENT_INVALID_MEDIA_TYPE',
    message: "Invalid media type 'Application/JSON; charset=utf-8' in the body schema content: same media type as ' application/json '"
  })

  const fastify2 = Fastify()
  fastify2.post('/', {
    schema: {
      body: {
        content: {
          ' application/json ': { schema: schemaArtist }
        }
      }
    }
  }, async (req) => req.body)

  const invalid = await fastify2.inject({
    method: 'POST',
    url: '/',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ name: 'michelangelo' })
  })
  t.assert.strictEqual(invalid.statusCode, 400)
  t.assert.strictEqual(invalid.json().code, 'FST_ERR_VALIDATION')

  const valid = await fastify2.inject({
    method: 'POST',
    url: '/',
    headers: { 'content-type': 'Application/JSON; charset=utf-8' },
    payload: JSON.stringify({ name: 'michelangelo', work: 'sculptor' })
  })
  t.assert.strictEqual(valid.statusCode, 200)
  t.assert.deepStrictEqual(valid.json(), { name: 'michelangelo', work: 'sculptor' })
})

test('Throw at startup on body content keys that are not exact media types', async t => {
  const cases = [
    ['json', 'expected type/subtype'],
    ['', 'expected type/subtype'],
    ['application /json', 'expected type/subtype'],
    ['application/json; charset', 'expected type/subtype'],
    ['*/*', 'wildcards are not supported'],
    ['application/*', 'wildcards are not supported'],
    ['Application/*+JSON', 'wildcards are not supported']
  ]

  for (const [key, reason] of cases) {
    const fastify = Fastify()
    fastify.post('/', {
      schema: {
        body: {
          content: {
            'application/json': { schema: schemaArtist },
            [key]: { schema: { type: 'string' } }
          }
        }
      }
    }, async (req) => req.body)

    await t.assert.rejects(fastify.ready(), {
      code: 'FST_ERR_SCH_CONTENT_INVALID_MEDIA_TYPE',
      message: `Invalid media type '${key}' in the body schema content: ${reason}`
    })
  }
})

test('Throw at startup on body content keys with the same media type', async t => {
  const fastify = Fastify()
  fastify.post('/', {
    schema: {
      body: {
        content: {
          'application/json': { schema: schemaArtist },
          'Application/JSON; charset=utf-8': { schema: { type: 'object' } }
        }
      }
    }
  }, async (req) => req.body)

  await t.assert.rejects(fastify.ready(), {
    code: 'FST_ERR_SCH_CONTENT_INVALID_MEDIA_TYPE',
    message: "Invalid media type 'Application/JSON; charset=utf-8' in the body schema content: same media type as 'application/json'"
  })
})

test('Normalize a body content key mapped to a `false` schema', async t => {
  const fastify = Fastify()

  fastify.post('/', {
    schema: {
      body: {
        content: {
          'application/json': { schema: schemaArtist },
          'Text/Plain; charset=utf-8': { schema: false }
        }
      }
    }
  }, async (req) => req.body)

  const rejected = await fastify.inject({
    method: 'POST',
    url: '/',
    headers: { 'content-type': 'text/plain' },
    payload: 'hello'
  })
  t.assert.strictEqual(rejected.statusCode, 400)
  t.assert.strictEqual(rejected.json().code, 'FST_ERR_VALIDATION')
  t.assert.strictEqual(rejected.json().message, 'body boolean schema is false')
})

test('Match a mixed-case request content type against a lowercase body content key', async t => {
  const fastify = Fastify()

  fastify.post('/', {
    schema: {
      body: {
        content: {
          'application/json': { schema: schemaArtist }
        }
      }
    }
  }, async (req) => req.body)

  const invalid = await fastify.inject({
    method: 'POST',
    url: '/',
    headers: { 'content-type': 'Application/JSON; Charset=UTF-8' },
    payload: JSON.stringify({ name: 'michelangelo' })
  })
  t.assert.strictEqual(invalid.statusCode, 400)
  t.assert.strictEqual(invalid.json().code, 'FST_ERR_VALIDATION')

  const valid = await fastify.inject({
    method: 'POST',
    url: '/',
    headers: { 'content-type': 'Application/JSON; Charset=UTF-8' },
    payload: JSON.stringify({ name: 'michelangelo', work: 'sculptor' })
  })
  t.assert.strictEqual(valid.statusCode, 200)
  t.assert.deepStrictEqual(valid.json(), { name: 'michelangelo', work: 'sculptor' })
})

test('External AJV instance', (t, testDone) => {
  t.plan(5)

  const fastify = Fastify()
  const ajv = new AJV()
  ajv.addSchema(schemaA)
  ajv.addSchema(schemaBRefToA)

  // the user must provide the schemas to fastify also
  fastify.addSchema(schemaA)
  fastify.addSchema(schemaBRefToA)

  fastify.setValidatorCompiler(({ schema, method, url, httpPart }) => {
    t.assert.ok('custom validator compiler called')
    return ajv.compile(schema)
  })

  fastify.post('/', {
    handler (req, reply) { reply.send({ foo: 1 }) },
    schema: {
      body: schemaCRefToB,
      response: {
        '2xx': ajv.getSchema('urn:schema:response').schema
      }
    }
  })

  const completion = waitForCb({ steps: 2 })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload: { foo: 42 }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 200)
    completion.stepIn()
  })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload: { foo: 'not a number' }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 400)
    completion.stepIn()
  })
  completion.patience.then(testDone)
})

test('Encapsulation', (t, testDone) => {
  t.plan(21)

  const fastify = Fastify()
  const ajv = new AJV()
  ajv.addSchema(schemaA)
  ajv.addSchema(schemaBRefToA)

  // the user must provide the schemas to fastify also
  fastify.addSchema(schemaA)
  fastify.addSchema(schemaBRefToA)

  fastify.register((instance, opts, done) => {
    const validator = ({ schema, method, url, httpPart }) => {
      t.assert.ok('custom validator compiler called')
      return ajv.compile(schema)
    }
    instance.setValidatorCompiler(validator)
    instance.post('/one', {
      handler (req, reply) { reply.send({ foo: 'one' }) },
      schema: {
        body: ajv.getSchema('urn:schema:response').schema
      }
    })

    instance.register((instance, opts, done) => {
      instance.post('/two', {
        handler (req, reply) {
          t.assert.deepStrictEqual(instance.validatorCompiler, validator)
          reply.send({ foo: 'two' })
        },
        schema: {
          body: ajv.getSchema('urn:schema:response').schema
        }
      })

      const anotherValidator = ({ schema, method, url, httpPart }) => {
        return () => { return true } // always valid
      }
      instance.post('/three', {
        validatorCompiler: anotherValidator,
        handler (req, reply) {
          t.assert.deepStrictEqual(instance.validatorCompiler, validator, 'the route validator does not change the instance one')
          reply.send({ foo: 'three' })
        },
        schema: {
          body: ajv.getSchema('urn:schema:response').schema
        }
      })
      done()
    })
    done()
  })

  fastify.register((instance, opts, done) => {
    instance.post('/clean', function (req, reply) {
      t.assert.strictEqual(instance.validatorCompiler, undefined)
      reply.send({ foo: 'bar' })
    })
    done()
  })

  const completion = waitForCb({ steps: 6 })
  fastify.inject({
    method: 'POST',
    url: '/one',
    payload: { foo: 1 }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.deepStrictEqual(res.json(), { foo: 'one' })
    completion.stepIn()
  })
  fastify.inject({
    method: 'POST',
    url: '/one',
    payload: { wrongFoo: 'bar' }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 400)
    completion.stepIn()
  })
  fastify.inject({
    method: 'POST',
    url: '/two',
    payload: { foo: 2 }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.deepStrictEqual(res.json(), { foo: 'two' })
    completion.stepIn()
  })
  fastify.inject({
    method: 'POST',
    url: '/two',
    payload: { wrongFoo: 'bar' }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 400)
    completion.stepIn()
  })
  fastify.inject({
    method: 'POST',
    url: '/three',
    payload: { wrongFoo: 'but works' }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.deepStrictEqual(res.json(), { foo: 'three' })
    completion.stepIn()
  })
  fastify.inject({
    method: 'POST',
    url: '/clean',
    payload: { wrongFoo: 'bar' }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.deepStrictEqual(res.json(), { foo: 'bar' })
    completion.stepIn()
  })
  completion.patience.then(testDone)
})

test('Triple $ref with a simple $id', (t, testDone) => {
  t.plan(7)

  const fastify = Fastify()
  const ajv = new AJV()
  ajv.addSchema(schemaA)
  ajv.addSchema(schemaBRefToA)
  ajv.addSchema(schemaCRefToB)

  // the user must provide the schemas to fastify also
  fastify.addSchema(schemaA)
  fastify.addSchema(schemaBRefToA)
  fastify.addSchema(schemaCRefToB)

  fastify.setValidatorCompiler(({ schema, method, url, httpPart }) => {
    t.assert.ok('custom validator compiler called')
    return ajv.compile(schema)
  })

  fastify.post('/', {
    handler (req, reply) { reply.send({ foo: 105, bar: 'foo' }) },
    schema: {
      body: ajv.getSchema('urn:schema:request').schema,
      response: {
        '2xx': ajv.getSchema('urn:schema:response').schema
      }
    }
  })

  const completion = waitForCb({ steps: 2 })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload: { foo: 43 }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.deepStrictEqual(res.json(), { foo: 105 })
    completion.stepIn()
  })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload: { fool: 'bar' }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 400)
    t.assert.deepStrictEqual(res.json().message, "body must have required property 'foo'")
    completion.stepIn()
  })
  completion.patience.then(testDone)
})

test('Extending schema', (t, testDone) => {
  t.plan(4)
  const fastify = Fastify()

  fastify.addSchema({
    $id: 'address.id',
    type: 'object',
    definitions: {
      address: {
        type: 'object',
        properties: {
          city: { type: 'string' },
          state: { type: 'string' }
        },
        required: ['city', 'state']
      }
    }
  })

  fastify.post('/', {
    handler (req, reply) { reply.send('works') },
    schema: {
      body: {
        type: 'object',
        properties: {
          billingAddress: { $ref: 'address.id#/definitions/address' },
          shippingAddress: {
            allOf: [
              { $ref: 'address.id#/definitions/address' },
              {
                type: 'object',
                properties: { type: { enum: ['residential', 'business'] } },
                required: ['type']
              }
            ]
          }
        }
      }
    }
  })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload: {
      shippingAddress: {
        city: 'Forlì',
        state: 'FC'
      }
    }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 400)
  })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload: {
      shippingAddress: {
        city: 'Forlì',
        state: 'FC',
        type: 'business'
      }
    }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 200)
    testDone()
  })
})

test('Should work with nested ids', (t, testDone) => {
  t.plan(6)
  const fastify = Fastify()

  fastify.addSchema({
    $id: 'test',
    type: 'object',
    properties: {
      id: { type: 'number' }
    }
  })

  fastify.addSchema({
    $id: 'greetings',
    type: 'string'
  })

  fastify.post('/:id', {
    handler (req, reply) { reply.send(typeof req.params.id) },
    schema: {
      params: { $ref: 'test#' },
      body: {
        type: 'object',
        properties: {
          hello: { $ref: 'greetings#' }
        }
      }
    }
  })

  const completion = waitForCb({ steps: 2 })
  fastify.inject({
    method: 'POST',
    url: '/123',
    payload: {
      hello: 'world'
    }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.strictEqual(res.payload, 'number')
    completion.stepIn()
  })
  fastify.inject({
    method: 'POST',
    url: '/abc',
    payload: {
      hello: 'world'
    }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 400)
    t.assert.strictEqual(res.json().message, 'params/id must be number')
    completion.stepIn()
  })
  completion.patience.then(testDone)
})

test('Use the same schema across multiple routes', async (t) => {
  t.plan(4)
  const fastify = Fastify()

  fastify.addSchema({
    $id: 'test',
    type: 'object',
    properties: {
      id: { type: 'number' }
    }
  })

  fastify.get('/first/:id', {
    handler (req, reply) { reply.send(typeof req.params.id) },
    schema: {
      params: { $ref: 'test#' }
    }
  })

  fastify.get('/second/:id', {
    handler (req, reply) { reply.send(typeof req.params.id) },
    schema: {
      params: { $ref: 'test#' }
    }
  })

  const validTestCases = [
    '/first/123',
    '/second/123'
  ]

  for (const url of validTestCases) {
    const res = await fastify.inject({
      url,
      method: 'GET'
    })

    t.assert.strictEqual(res.payload, 'number')
  }

  const invalidTestCases = [
    '/first/abc',
    '/second/abc'
  ]

  for (const url of invalidTestCases) {
    const res = await fastify.inject({
      url,
      method: 'GET'
    })
    t.assert.strictEqual(res.statusCode, 400)
  }
})

test('JSON Schema validation keywords', (t, testDone) => {
  t.plan(6)
  const fastify = Fastify()

  fastify.addSchema({
    $id: 'test',
    type: 'object',
    properties: {
      ip: {
        type: 'string',
        format: 'ipv4'
      }
    }
  })

  fastify.get('/:ip', {
    handler (req, reply) { reply.send(typeof req.params.ip) },
    schema: {
      params: { $ref: 'test#' }
    }
  })

  const completion = waitForCb({ steps: 2 })
  fastify.inject({
    method: 'GET',
    url: '/127.0.0.1'
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.strictEqual(res.payload, 'string')
    completion.stepIn()
  })
  fastify.inject({
    method: 'GET',
    url: '/localhost'
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 400)
    t.assert.deepStrictEqual(res.json(), {
      statusCode: 400,
      code: 'FST_ERR_VALIDATION',
      error: 'Bad Request',
      message: 'params/ip must match format "ipv4"'
    })
    completion.stepIn()
  })
  completion.patience.then(testDone)
})

test('Nested id calls', (t, testDone) => {
  t.plan(6)
  const fastify = Fastify()

  fastify.addSchema({
    $id: 'test',
    type: 'object',
    properties: {
      ip: {
        type: 'string',
        format: 'ipv4'
      }
    }
  })

  fastify.addSchema({
    $id: 'hello',
    type: 'object',
    properties: {
      host: { $ref: 'test#' }
    }
  })

  fastify.post('/', {
    handler (req, reply) { reply.send(typeof req.body.host.ip) },
    schema: {
      body: { $ref: 'hello#' }
    }
  })

  const completion = waitForCb({ steps: 2 })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload: { host: { ip: '127.0.0.1' } }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.strictEqual(res.payload, 'string')
    completion.stepIn()
  })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload: { host: { ip: 'localhost' } }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 400)
    t.assert.deepStrictEqual(res.json(), {
      error: 'Bad Request',
      message: 'body/host/ip must match format "ipv4"',
      statusCode: 400,
      code: 'FST_ERR_VALIDATION'
    })
    completion.stepIn()
  })
  completion.patience.then(testDone)
})

test('Use the same schema id in different places', (t, testDone) => {
  t.plan(2)
  const fastify = Fastify()

  fastify.addSchema({
    $id: 'test',
    type: 'object',
    properties: {
      id: { type: 'number' }
    }
  })

  fastify.post('/', {
    handler (req, reply) { reply.send({ id: req.body.id / 2 }) },
    schema: {
      body: { $ref: 'test#' },
      response: {
        200: { $ref: 'test#' }
      }
    }
  })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload: { id: 42 }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.deepStrictEqual(res.json(), { id: 21 })
    testDone()
  })
})

test('Use shared schema and $ref with $id ($ref to $id)', (t, testDone) => {
  t.plan(5)
  const fastify = Fastify()

  fastify.addSchema({
    $id: 'http://foo/test',
    type: 'object',
    properties: {
      id: { type: 'number' }
    }
  })

  const body = {
    $id: 'http://foo/user',
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    definitions: {
      address: {
        $id: '#address',
        type: 'object',
        properties: {
          city: { type: 'string' }
        }
      }
    },
    required: ['address'],
    properties: {
      test: { $ref: 'http://foo/test#' }, // to external
      address: { $ref: '#address' } // to local
    }
  }

  fastify.post('/', {
    handler (req, reply) { reply.send(req.body.test) },
    schema: {
      body,
      response: {
        200: { $ref: 'http://foo/test#' }
      }
    }
  })

  const id = Date.now()
  const completion = waitForCb({ steps: 2 })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload: {
      address: { city: 'New Node' },
      test: { id }
    }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.deepStrictEqual(res.json(), { id })
    completion.stepIn()
  })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload: { test: { id } }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 400)
    t.assert.deepStrictEqual(res.json(), {
      error: 'Bad Request',
      message: "body must have required property 'address'",
      statusCode: 400,
      code: 'FST_ERR_VALIDATION'
    })
    completion.stepIn()
  })
  completion.patience.then(testDone)
})

test('Use items with $ref', (t, testDone) => {
  t.plan(4)
  const fastify = Fastify()

  fastify.addSchema({
    $id: 'http://fastify.test/ref-to-external-validator.json',
    type: 'object',
    properties: {
      hello: { type: 'string' }
    }
  })

  const body = {
    type: 'array',
    items: { $ref: 'http://fastify.test/ref-to-external-validator.json#' }
  }

  fastify.post('/', {
    schema: { body },
    handler: (_, r) => { r.send('ok') }
  })

  const completion = waitForCb({ steps: 2 })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload: [{ hello: 'world' }]
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.payload, 'ok')
    completion.stepIn()
  })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload: { hello: 'world' }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 400)
    completion.stepIn()
  })
  completion.patience.then(testDone)
})

test('Use $ref to /definitions', (t, testDone) => {
  t.plan(6)
  const fastify = Fastify()

  fastify.addSchema({
    $id: 'test',
    type: 'object',
    properties: {
      id: { type: 'number' }
    }
  })

  const body = {
    type: 'object',
    definitions: {
      address: {
        $id: '#otherId',
        type: 'object',
        properties: {
          city: { type: 'string' }
        }
      }
    },
    properties: {
      test: { $ref: 'test#' },
      address: { $ref: '#/definitions/address' }
    },
    required: ['address', 'test']
  }

  fastify.post('/', {
    schema: {
      body,
      response: {
        200: body
      }
    },
    handler: (req, reply) => {
      req.body.removeThis = 'it should not be serialized'
      reply.send(req.body)
    }
  })

  const payload = {
    address: { city: 'New Node' },
    test: { id: Date.now() }
  }
  const completion = waitForCb({ steps: 2 })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.deepStrictEqual(res.json(), payload)
    completion.stepIn()
  })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload: {
      address: { city: 'New Node' },
      test: { id: 'wrong' }
    }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 400)
    t.assert.deepStrictEqual(res.json(), {
      error: 'Bad Request',
      message: 'body/test/id must be number',
      statusCode: 400,
      code: 'FST_ERR_VALIDATION'
    })
    completion.stepIn()
  })
  completion.patience.then(testDone)
})

test('Custom AJV settings - pt1', (t, testDone) => {
  t.plan(4)
  const fastify = Fastify()

  fastify.post('/', {
    schema: {
      body: {
        type: 'object',
        properties: {
          num: { type: 'integer' }
        }
      }
    },
    handler: (req, reply) => {
      t.assert.strictEqual(req.body.num, 12)
      reply.send(req.body)
    }
  })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload: {
      num: '12'
    }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 200)
    t.assert.deepStrictEqual(res.json(), { num: 12 })
    testDone()
  })
})

test('Custom AJV settings - pt2', (t, testDone) => {
  t.plan(2)
  const fastify = Fastify({
    schemaController: {
      validatorOptions: {
        customOptions: {
          coerceTypes: false
        }
      }
    }
  })

  fastify.post('/', {
    schema: {
      body: {
        type: 'object',
        properties: {
          num: { type: 'integer' }
        }
      }
    },
    handler: (req, reply) => {
      t.fail('the handler is not called because the "12" is not coerced to number')
    }
  })
  fastify.inject({
    method: 'POST',
    url: '/',
    payload: {
      num: '12'
    }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 400)
    testDone()
  })
})

test('Custom AJV settings on different parameters - pt1', (t, testDone) => {
  t.plan(2)
  const fastify = Fastify()

  fastify.setValidatorCompiler(customValidatorCompiler)

  fastify.post('/api/:id', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          id: { type: 'integer' }
        }
      },
      body: {
        type: 'object',
        properties: {
          num: { type: 'number' }
        },
        required: ['num']
      }
    },
    handler: (req, reply) => {
      t.fail('the handler is not called because the "12" is not coerced to number')
    }
  })
  fastify.inject({
    method: 'POST',
    url: '/api/42',
    payload: {
      num: '12'
    }
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.strictEqual(res.statusCode, 400)
    testDone()
  })
})

test('Custom AJV settings on different parameters - pt2', (t, testDone) => {
  t.plan(4)
  const fastify = Fastify()

  fastify.setValidatorCompiler(customValidatorCompiler)

  fastify.post('/api/:id', {
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'number' }
        },
        required: ['id']
      },
      body: {
        type: 'object',
        properties: {
          num: { type: 'number' }
        },
        required: ['num']
      }
    },
    handler: (req, reply) => {
      t.assert.deepStrictEqual(typeof req.params.id, 'number')
      t.assert.deepStrictEqual(typeof req.body.num, 'number')
      t.assert.deepStrictEqual(req.params.id, 42)
      t.assert.deepStrictEqual(req.body.num, 12)
      testDone()
    }
  })
  fastify.inject({
    method: 'POST',
    url: '/api/42',
    payload: {
      num: 12
    }
  })
})

test("The same $id in route's schema must not overwrite others", (t, testDone) => {
  t.plan(4)
  const fastify = Fastify()

  const UserSchema = Schema.object()
    .id('http://mydomain.com/user')
    .title('User schema')
    .description('Contains all user fields')
    .prop('id', Schema.integer())
    .prop('username', Schema.string().minLength(4))
    .prop('firstName', Schema.string().minLength(1))
    .prop('lastName', Schema.string().minLength(1))
    .prop('fullName', Schema.string().minLength(1))
    .prop('email', Schema.string())
    .prop('password', Schema.string().minLength(6))
    .prop('bio', Schema.string())

  const userCreateSchema = UserSchema.only([
    'username',
    'firstName',
    'lastName',
    'email',
    'bio',
    'password',
    'password_confirm'
  ])
    .required([
      'username',
      'firstName',
      'lastName',
      'email',
      'bio',
      'password'
    ])

  const userPatchSchema = UserSchema.only([
    'firstName',
    'lastName',
    'bio'
  ])

  fastify
    .patch('/user/:id', {
      schema: { body: userPatchSchema },
      handler: () => { return 'ok' }
    })
    .post('/user', {
      schema: { body: userCreateSchema },
      handler: () => { return 'ok' }
    })

  const completion = waitForCb({ steps: 2 })
  fastify.inject({
    method: 'POST',
    url: '/user',
    body: {}
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.deepStrictEqual(res.json().message, "body must have required property 'username'")
    completion.stepIn()
  })
  fastify.inject({
    url: '/user/1',
    method: 'PATCH',
    body: {}
  }, (err, res) => {
    t.assert.ifError(err)
    t.assert.deepStrictEqual(res.payload, 'ok')
    completion.stepIn()
  })
  completion.patience.then(testDone)
})

test('Custom validator compiler should not mutate schema', async t => {
  t.plan(2)
  class Headers { }
  const fastify = Fastify()

  fastify.setValidatorCompiler(({ schema, method, url, httpPart }) => {
    t.assert.ok(schema instanceof Headers)
    return () => { }
  })

  fastify.get('/', {
    schema: {
      headers: new Headers()
    }
  }, () => { })

  await fastify.ready()
})

test('Custom validator builder override by custom validator compiler', async t => {
  t.plan(3)
  const ajvDefaults = {
    removeAdditional: true,
    coerceTypes: true,
    allErrors: true
  }
  const ajv1 = new AJV(ajvDefaults).addKeyword({ keyword: 'extended_one', type: 'object', validator: () => true })
  const ajv2 = new AJV(ajvDefaults).addKeyword({ keyword: 'extended_two', type: 'object', validator: () => true })
  const fastify = Fastify({
    schemaController: {
      compilersFactory: {
        buildValidator: () => (routeSchemaDef) => ajv1.compile(routeSchemaDef.schema)
      }
    }
  })

  fastify.setValidatorCompiler((routeSchemaDef) => ajv2.compile(routeSchemaDef.schema))

  fastify.post('/two/:id', {
    schema: {
      params: {
        type: 'object',
        extended_two: true,
        properties: {
          id: { type: 'number' }
        },
        required: ['id']
      }
    },
    handler: (req, _reply) => {
      t.assert.deepStrictEqual(typeof req.params.id, 'number')
      t.assert.deepStrictEqual(req.params.id, 43)
      return 'ok'
    }
  })

  await fastify.ready()

  const two = await fastify.inject({
    method: 'POST',
    url: '/two/43'
  })
  t.assert.strictEqual(two.statusCode, 200)
})

test('Custom validator builder override by custom validator compiler in child instance', async t => {
  t.plan(6)
  const ajvDefaults = {
    removeAdditional: true,
    coerceTypes: true,
    allErrors: true
  }
  const ajv1 = new AJV(ajvDefaults).addKeyword({ keyword: 'extended_one', type: 'object', validator: () => true })
  const ajv2 = new AJV(ajvDefaults).addKeyword({ keyword: 'extended_two', type: 'object', validator: () => true })
  const fastify = Fastify({
    schemaController: {
      compilersFactory: {
        buildValidator: () => (routeSchemaDef) => ajv1.compile(routeSchemaDef.schema)
      }
    }
  })

  fastify.register((embedded, _opts, done) => {
    embedded.setValidatorCompiler((routeSchemaDef) => ajv2.compile(routeSchemaDef.schema))
    embedded.post('/two/:id', {
      schema: {
        params: {
          type: 'object',
          extended_two: true,
          properties: {
            id: { type: 'number' }
          },
          required: ['id']
        }
      },
      handler: (req, _reply) => {
        t.assert.deepStrictEqual(typeof req.params.id, 'number')
        t.assert.deepStrictEqual(req.params.id, 43)
        return 'ok'
      }
    })
    done()
  })

  fastify.post('/one/:id', {
    schema: {
      params: {
        type: 'object',
        extended_one: true,
        properties: {
          id: { type: 'number' }
        },
        required: ['id']
      }
    },
    handler: (req, _reply) => {
      t.assert.deepStrictEqual(typeof req.params.id, 'number')
      t.assert.deepStrictEqual(req.params.id, 42)
      return 'ok'
    }
  })

  await fastify.ready()

  const one = await fastify.inject({
    method: 'POST',
    url: '/one/42'
  })
  t.assert.strictEqual(one.statusCode, 200)

  const two = await fastify.inject({
    method: 'POST',
    url: '/two/43'
  })
  t.assert.strictEqual(two.statusCode, 200)
})

test('Schema validation when no content type is provided', async t => {
  // this case should not be happened in normal use-case,
  // it is added for the completeness of code branch
  const fastify = Fastify()

  fastify.post('/', {
    schema: {
      body: {
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                foo: { type: 'string' }
              },
              required: ['foo'],
              additionalProperties: false
            }
          }
        }
      }
    },
    preValidation: async (request) => {
      request.headers['content-type'] = undefined
      request[kRequestContentType] = undefined
    }
  }, async () => 'ok')

  await fastify.ready()

  const invalid = await fastify.inject({
    method: 'POST',
    url: '/',
    headers: {
      'content-type': 'application/json'
    },
    body: { invalid: 'string' }
  })
  t.assert.strictEqual(invalid.statusCode, 200)
})

test('Schema validation will not be bypass by different content type', async t => {
  const fastify = Fastify()

  fastify.post('/', {
    schema: {
      body: {
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                foo: { type: 'string' }
              },
              required: ['foo'],
              additionalProperties: false
            }
          }
        }
      }
    }
  }, async () => 'ok')

  await fastify.listen({ port: 0 })
  t.after(() => fastify.close())
  const address = fastify.listeningOrigin

  let found = await fetch(address, {
    method: 'POST',
    url: '/',
    headers: {
      'content-type': 'application/json'
    },
    body: JSON.stringify({ foo: 'string' })
  })
  t.assert.strictEqual(found.status, 200)
  await found.bytes()

  found = await fetch(address, {
    method: 'POST',
    url: '/',
    headers: {
      'content-type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({ foo: 'string' })
  })
  t.assert.strictEqual(found.status, 200)
  await found.bytes()

  found = await fetch(address, {
    method: 'POST',
    url: '/',
    headers: {
      'content-type': 'application/json\t; charset=utf-8'
    },
    body: JSON.stringify({ foo: 'string' })
  })
  t.assert.strictEqual(found.status, 200)
  await found.bytes()

  found = await fetch(address, {
    method: 'POST',
    url: '/',
    headers: {
      'content-type': 'application/json ;'
    },
    body: JSON.stringify({ invalid: 'string' })
  })
  t.assert.strictEqual(found.status, 400)
  t.assert.strictEqual((await found.json()).code, 'FST_ERR_VALIDATION')

  let injected = await fastify.inject({
    method: 'POST',
    url: '/',
    headers: {
      'content-type': ' application/json'
    },
    payload: JSON.stringify({ invalid: 'string' })
  })
  t.assert.strictEqual(injected.statusCode, 400)
  t.assert.strictEqual(injected.json().code, 'FST_ERR_VALIDATION')

  injected = await fastify.inject({
    method: 'POST',
    url: '/',
    headers: {
      'content-type': ' application/json'
    },
    payload: JSON.stringify({ foo: 'string' })
  })
  t.assert.strictEqual(injected.statusCode, 200)

  found = await fetch(address, {
    method: 'POST',
    url: '/',
    headers: {
      'content-type': 'ApPlIcAtIoN/JsOn;'
    },
    body: JSON.stringify({ invalid: 'string' })
  })
  t.assert.strictEqual(found.status, 400)
  t.assert.strictEqual((await found.json()).code, 'FST_ERR_VALIDATION')

  found = await fetch(address, {
    method: 'POST',
    url: '/',
    headers: {
      'content-type': 'ApPlIcAtIoN/JsOn ;'
    },
    body: JSON.stringify({ invalid: 'string' })
  })
  t.assert.strictEqual(found.status, 400)
  t.assert.strictEqual((await found.json()).code, 'FST_ERR_VALIDATION')

  found = await fetch(address, {
    method: 'POST',
    url: '/',
    headers: {
      'content-type': 'ApPlIcAtIoN/JsOn foo;'
    },
    body: JSON.stringify({ invalid: 'string' })
  })
  t.assert.strictEqual(found.status, 415)
  t.assert.strictEqual((await found.json()).code, 'FST_ERR_CTP_INVALID_MEDIA_TYPE')

  found = await fetch(address, {
    method: 'POST',
    url: '/',
    headers: {
      'content-type': 'ApPlIcAtIoN/JsOn \tfoo;'
    },
    body: JSON.stringify({ invalid: 'string' })
  })
  t.assert.strictEqual(found.status, 415)
  t.assert.strictEqual((await found.json()).code, 'FST_ERR_CTP_INVALID_MEDIA_TYPE')

  found = await fetch(address, {
    method: 'POST',
    url: '/',
    headers: {
      'content-type': 'ApPlIcAtIoN/JsOn\t foo;'
    },
    body: JSON.stringify({ invalid: 'string' })
  })
  t.assert.strictEqual(found.status, 415)
  t.assert.strictEqual((await found.json()).code, 'FST_ERR_CTP_INVALID_MEDIA_TYPE')

  found = await fetch(address, {
    method: 'POST',
    url: '/',
    headers: {
      'content-type': 'ApPlIcAtIoN/JsOn \t'
    },
    body: JSON.stringify({ invalid: 'string' })
  })
  t.assert.strictEqual(found.status, 400)
  t.assert.strictEqual((await found.json()).code, 'FST_ERR_VALIDATION')

  found = await fetch(address, {
    method: 'POST',
    url: '/',
    headers: {
      'content-type': 'ApPlIcAtIoN/JsOn\t'
    },
    body: JSON.stringify({ invalid: 'string' })
  })
  t.assert.strictEqual(found.status, 400)
  t.assert.strictEqual((await found.json()).code, 'FST_ERR_VALIDATION')

  found = await fetch(address, {
    method: 'POST',
    url: '/',
    headers: {
      'content-type': 'ApPlIcAtIoN/JsOn\ta'
    },
    body: JSON.stringify({ invalid: 'string' })
  })
  t.assert.strictEqual(found.status, 415)
  t.assert.strictEqual((await found.json()).code, 'FST_ERR_CTP_INVALID_MEDIA_TYPE')

  found = await fetch(address, {
    method: 'POST',
    url: '/',
    headers: {
      'content-type': 'ApPlIcAtIoN/JsOn\ta; charset=utf-8'
    },
    body: JSON.stringify({ invalid: 'string' })
  })
  t.assert.strictEqual(found.status, 415)
  t.assert.strictEqual((await found.json()).code, 'FST_ERR_CTP_INVALID_MEDIA_TYPE')

  found = await fetch(address, {
    method: 'POST',
    url: '/',
    headers: {
      'content-type': 'application/ json'
    },
    body: JSON.stringify({ invalid: 'string' })
  })
  t.assert.strictEqual(found.status, 415)
  t.assert.strictEqual((await found.json()).code, 'FST_ERR_CTP_INVALID_MEDIA_TYPE')
})
test('coercion of empty string to null with nullable types', async t => {
  const assert = require('node:assert')
  const fastify = Fastify()
  fastify.get('/', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          param: { type: ['integer', 'null'] }
        }
      }
    }
  }, async (req, reply) => {
    return { param: req.query.param }
  })

  const res = await fastify.inject({
    method: 'GET',
    url: '/?param='
  })
  assert.strictEqual(JSON.parse(res.payload).param, null)
})

test('header schema dependencies with canonical-case names are enforced', async t => {
  const fastify = Fastify()

  fastify.get('/', {
    schema: {
      headers: {
        type: 'object',
        properties: {
          'X-Admin': { type: 'string', const: 'true' },
          'X-Admin-Token': { type: 'string', const: 'server-secret' }
        },
        dependencies: {
          'X-Admin': ['X-Admin-Token']
        }
      }
    }
  }, async () => {
    return { adminAction: true }
  })

  await fastify.ready()

  // Missing the token required by the dependency must be rejected even though
  // the dependency trigger is written in canonical case. Node.js stores the
  // received header as `x-admin`, and the normalized schema must lowercase the
  // dependency trigger so Ajv sees it and enforces the token assertion.
  const missingToken = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Admin': 'true' }
  })
  t.assert.strictEqual(missingToken.statusCode, 400)
  t.assert.strictEqual(missingToken.json().code, 'FST_ERR_VALIDATION')

  // Direct property constraints remain active: a wrong token is rejected too.
  const wrongToken = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Admin': 'true', 'X-Admin-Token': 'wrong' }
  })
  t.assert.strictEqual(wrongToken.statusCode, 400)
  t.assert.strictEqual(wrongToken.json().code, 'FST_ERR_VALIDATION')

  const valid = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Admin': 'true', 'X-Admin-Token': 'server-secret' }
  })
  t.assert.strictEqual(valid.statusCode, 200)
  t.assert.deepStrictEqual(valid.json(), { adminAction: true })
})

test('header schema dependencies: lowercase-equivalent schema behaves identically', async t => {
  const fastify = Fastify()

  fastify.get('/', {
    schema: {
      headers: {
        type: 'object',
        properties: {
          'x-admin': { type: 'string', const: 'true' },
          'x-admin-token': { type: 'string', const: 'server-secret' }
        },
        dependencies: {
          'x-admin': ['x-admin-token']
        }
      }
    }
  }, async () => {
    return { adminAction: true }
  })

  await fastify.ready()

  const missingToken = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Admin': 'true' }
  })
  t.assert.strictEqual(missingToken.statusCode, 400)
  t.assert.strictEqual(missingToken.json().code, 'FST_ERR_VALIDATION')

  const wrongToken = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Admin': 'true', 'X-Admin-Token': 'wrong' }
  })
  t.assert.strictEqual(wrongToken.statusCode, 400)
  t.assert.strictEqual(wrongToken.json().code, 'FST_ERR_VALIDATION')

  const valid = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Admin': 'true', 'X-Admin-Token': 'server-secret' }
  })
  t.assert.strictEqual(valid.statusCode, 200)
  t.assert.deepStrictEqual(valid.json(), { adminAction: true })
})

test('header schema dependencies are normalized in nested subschemas', async t => {
  const fastify = Fastify()

  // The dependency lives inside an `allOf` subschema; its trigger and dependent
  // names must be lowercased the same way as root-level `dependencies`.
  fastify.get('/', {
    schema: {
      headers: {
        type: 'object',
        allOf: [{
          properties: { 'X-Admin': { type: 'string', const: 'true' } },
          dependencies: { 'X-Admin': ['X-Admin-Token'] }
        }]
      }
    }
  }, async () => {
    return { ok: true }
  })

  await fastify.ready()

  const missingToken = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Admin': 'true' }
  })
  t.assert.strictEqual(missingToken.statusCode, 400)
  t.assert.strictEqual(missingToken.json().code, 'FST_ERR_VALIDATION')

  const valid = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Admin': 'true', 'X-Admin-Token': 'server-secret' }
  })
  t.assert.strictEqual(valid.statusCode, 200)
})

test('header schema dependencies are normalized in local $ref definitions', async t => {
  const fastify = Fastify()

  fastify.get('/', {
    schema: {
      headers: {
        $ref: '#/definitions/Headers',
        definitions: {
          Headers: {
            type: 'object',
            properties: {
              'X-Admin': { type: 'string', const: 'true' },
              'X-Admin-Token': { type: 'string', const: 'server-secret' }
            },
            dependencies: {
              'X-Admin': ['X-Admin-Token']
            }
          }
        }
      }
    }
  }, async () => {
    return { ok: true }
  })

  await fastify.ready()

  const missingToken = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Admin': 'true' }
  })
  t.assert.strictEqual(missingToken.statusCode, 400)
  t.assert.strictEqual(missingToken.json().code, 'FST_ERR_VALIDATION')

  const valid = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Admin': 'true', 'X-Admin-Token': 'server-secret' }
  })
  t.assert.strictEqual(valid.statusCode, 200)
})

test('header schema dependencies: subschema-form dependency values are normalized', async t => {
  const fastify = Fastify()

  fastify.get('/', {
    schema: {
      headers: {
        type: 'object',
        properties: { 'X-Admin': { type: 'string', const: 'true' } },
        dependencies: {
          'X-Admin': {
            properties: { 'X-Admin-Token': { type: 'string', const: 'server-secret' } },
            required: ['X-Admin-Token']
          }
        }
      }
    }
  }, async () => {
    return { ok: true }
  })

  await fastify.ready()

  const missingToken = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Admin': 'true' }
  })
  t.assert.strictEqual(missingToken.statusCode, 400)
  t.assert.strictEqual(missingToken.json().code, 'FST_ERR_VALIDATION')

  const valid = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Admin': 'true', 'X-Admin-Token': 'server-secret' }
  })
  t.assert.strictEqual(valid.statusCode, 200)
})

test('header schema lowercasing does not mutate the input schema', async t => {
  const headers = {
    type: 'object',
    properties: {
      'X-Admin': { type: 'string', const: 'true' },
      'X-Admin-Token': { type: 'string', const: 'server-secret' }
    },
    dependencies: {
      'X-Admin': ['X-Admin-Token']
    }
  }
  const schema = { headers }
  const schemaBefore = JSON.stringify(schema)
  const headersBefore = JSON.stringify(headers)

  const fastify = Fastify()
  fastify.get('/', { schema }, async () => {
    return { ok: true }
  })
  await fastify.ready()

  t.assert.strictEqual(JSON.stringify(schema), schemaBefore)
  t.assert.strictEqual(JSON.stringify(headers), headersBefore)
})

test('header schema with an external $ref emits FSTSEC002 (case-normalization does not reach it)', async t => {
  const spyData = spyWarning(FSTSEC002)
  t.after(spyData.restore)

  const fastify = Fastify()
  fastify.addSchema({
    $id: 'http://example.com/admin-headers',
    type: 'object',
    properties: {
      'X-Admin': { type: 'string', const: 'true' },
      'X-Admin-Token': { type: 'string', const: 'server-secret' }
    },
    dependencies: { 'X-Admin': ['X-Admin-Token'] }
  })
  fastify.post('/', {
    schema: { headers: { $ref: 'http://example.com/admin-headers#' } }
  }, async () => ({ ok: true }))

  await fastify.ready()

  t.assert.strictEqual(spyData.callCount(), 1)
  t.assert.deepStrictEqual(spyData.calls[0].arguments, ['POST', '/', 'http://example.com/admin-headers#'])
})

test('inline and local $ref header schemas do not emit FSTSEC002', async t => {
  const spyData = spyWarning(FSTSEC002)
  t.after(spyData.restore)

  const fastify = Fastify()
  // inline header schema
  fastify.get('/inline', {
    schema: {
      headers: {
        type: 'object',
        properties: { 'X-Admin': { type: 'string' } },
        dependencies: { 'X-Admin': ['X-Admin-Token'] }
      }
    }
  }, async () => ({ ok: true }))
  // local same-document $ref header schema
  fastify.get('/local', {
    schema: {
      headers: {
        type: 'object',
        $ref: '#/definitions/h',
        definitions: {
          h: {
            type: 'object',
            properties: { 'X-Admin': { type: 'string' } },
            dependencies: { 'X-Admin': ['X-Admin-Token'] }
          }
        }
      }
    }
  }, async () => ({ ok: true }))

  await fastify.ready()

  t.assert.strictEqual(spyData.callCount(), 0)
})

test('header schema object with a registered $id is case-normalized', async t => {
  const spyData = spyWarning(FSTSEC002)
  t.after(spyData.restore)

  const fastify = Fastify()
  fastify.addSchema({
    $id: 'admin-headers',
    type: 'object',
    required: ['X-Api-Key'],
    properties: {
      'X-Api-Key': { type: 'string' },
      'X-Admin': { type: 'string', const: 'true' },
      'X-Admin-Token': { type: 'string', const: 'server-secret' }
    },
    dependencies: { 'X-Admin': ['X-Admin-Token'] }
  })
  // The object returned by getSchema() carries the registered $id. The default
  // validator compiler would return the registered, non-normalized validator
  // for that $id, so Fastify must compile the normalized copy instead.
  fastify.get('/', {
    schema: { headers: fastify.getSchema('admin-headers') }
  }, async () => ({ adminAction: true }))

  await fastify.ready()

  // The canonical-case `required` matches the lowercased request header.
  const valid = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Api-Key': 'key', 'X-Admin': 'true', 'X-Admin-Token': 'server-secret' }
  })
  t.assert.strictEqual(valid.statusCode, 200)
  t.assert.deepStrictEqual(valid.json(), { adminAction: true })

  const missingToken = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Api-Key': 'key', 'X-Admin': 'true' }
  })
  t.assert.strictEqual(missingToken.statusCode, 400)
  t.assert.strictEqual(missingToken.json().code, 'FST_ERR_VALIDATION')

  const wrongToken = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Api-Key': 'key', 'X-Admin': 'true', 'X-Admin-Token': 'wrong' }
  })
  t.assert.strictEqual(wrongToken.statusCode, 400)
  t.assert.strictEqual(wrongToken.json().code, 'FST_ERR_VALIDATION')

  const missingKey = await fastify.inject({ method: 'GET', url: '/' })
  t.assert.strictEqual(missingKey.statusCode, 400)
  t.assert.strictEqual(missingKey.json().code, 'FST_ERR_VALIDATION')

  t.assert.strictEqual(spyData.callCount(), 0)
  // The registered schema is left untouched.
  t.assert.strictEqual(fastify.getSchema('admin-headers').$id, 'admin-headers')
  t.assert.deepStrictEqual(fastify.getSchema('admin-headers').required, ['X-Api-Key'])
})

test('header schema with an $id and an external $ref keeps the $id for reference resolution', async t => {
  const spyData = spyWarning(FSTSEC002)
  t.after(spyData.restore)

  const fastify = Fastify()
  fastify.addSchema({
    $id: 'http://example.com/defs',
    definitions: { token: { type: 'string', const: 'server-secret' } }
  })
  fastify.post('/', {
    schema: {
      headers: {
        $id: 'http://example.com/headers',
        type: 'object',
        properties: {
          // resolved against the root $id: http://example.com/defs
          'x-admin-token': { $ref: 'defs#/definitions/token' }
        }
      }
    }
  }, async () => ({ ok: true }))

  await fastify.ready()

  t.assert.strictEqual(spyData.callCount(), 1)
  t.assert.deepStrictEqual(spyData.calls[0].arguments, ['POST', '/', 'defs#/definitions/token'])

  const valid = await fastify.inject({
    method: 'POST',
    url: '/',
    headers: { 'x-admin-token': 'server-secret' }
  })
  t.assert.strictEqual(valid.statusCode, 200)

  const invalid = await fastify.inject({
    method: 'POST',
    url: '/',
    headers: { 'x-admin-token': 'wrong' }
  })
  t.assert.strictEqual(invalid.statusCode, 400)
  t.assert.strictEqual(invalid.json().code, 'FST_ERR_VALIDATION')
})

test('header schema with a $ref inside propertyNames emits FSTSEC003 (case-normalization does not reach it)', async t => {
  const spyData = spyWarning(FSTSEC003)
  t.after(spyData.restore)

  const fastify = Fastify()
  fastify.post('/', {
    schema: {
      headers: {
        type: 'object',
        propertyNames: { $ref: '#/definitions/denied' },
        definitions: {
          denied: { not: { enum: ['X-Debug-Override'] } }
        }
      }
    }
  }, async () => ({ ok: true }))

  await fastify.ready()

  t.assert.strictEqual(spyData.callCount(), 1)
  t.assert.deepStrictEqual(spyData.calls[0].arguments, ['POST', '/', '#/definitions/denied'])
})

test('header schema detects a $ref inside propertyNames nested in an array', async t => {
  const spyData = spyWarning(FSTSEC003)
  t.after(spyData.restore)

  const fastify = Fastify()
  fastify.post('/', {
    schema: {
      headers: {
        type: 'object',
        propertyNames: { not: { anyOf: [{ $ref: '#/definitions/denied' }] } },
        definitions: {
          denied: { enum: ['X-Debug-Override'] }
        }
      }
    }
  }, async () => ({ ok: true }))

  await fastify.ready()

  t.assert.strictEqual(spyData.callCount(), 1)
  t.assert.deepStrictEqual(spyData.calls[0].arguments, ['POST', '/', '#/definitions/denied'])
})

test('header schema normalization traverses dependent schema keywords', async t => {
  const fastify = Fastify({
    schemaController: { validatorOptions: { customOptions: { strictSchema: false } } }
  })

  fastify.get('/', {
    schema: {
      headers: {
        type: 'object',
        dependentSchemas: {
          'X-Admin': {
            properties: { 'X-Admin-Token': { type: 'string' } }
          }
        },
        dependentRequired: {
          'X-Admin': ['X-Admin-Token']
        }
      }
    }
  }, async () => ({ ok: true }))

  await fastify.ready()
  t.assert.ok(true)
})

test('header schema normalization preserves malformed keyword values for validation errors', async t => {
  const fastify = Fastify()

  fastify.get('/', {
    schema: {
      headers: {
        type: 'object',
        properties: null,
        required: null,
        dependencies: null,
        dependentSchemas: null,
        dependentRequired: null,
        definitions: null
      }
    }
  }, async () => ({ ok: true }))

  await t.assert.rejects(fastify.ready())
})

test('header schema detects an external $ref nested in an array', async t => {
  const spyData = spyWarning(FSTSEC002)
  t.after(spyData.restore)

  const fastify = Fastify()
  fastify.addSchema({
    $id: 'http://example.com/nested-admin-headers',
    type: 'object',
    properties: { 'X-Admin': { type: 'string' } }
  })
  fastify.post('/', {
    schema: {
      headers: {
        allOf: [{ $ref: 'http://example.com/nested-admin-headers#' }]
      }
    }
  }, async () => ({ ok: true }))

  await fastify.ready()

  t.assert.strictEqual(spyData.callCount(), 1)
  t.assert.deepStrictEqual(spyData.calls[0].arguments, [
    'POST',
    '/',
    'http://example.com/nested-admin-headers#'
  ])
})

test('header schema propertyNames: not-enum deny-list is lowercased', async t => {
  const fastify = Fastify()

  // A `propertyNames` subschema validates each header name itself, so strings in
  // its `enum` are header names. They must be lowercased the same way as
  // `required` entries, otherwise a deny-list written in the usual header case
  // never matches the lowercased request object.
  fastify.get('/', {
    schema: {
      headers: {
        type: 'object',
        propertyNames: { not: { enum: ['X-Debug-Override'] } }
      }
    }
  }, async () => ({ ok: true }))

  await fastify.ready()

  const blocked = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Debug-Override': '1' }
  })
  t.assert.strictEqual(blocked.statusCode, 400)
  t.assert.strictEqual(blocked.json().code, 'FST_ERR_VALIDATION')

  const ok = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Other': '1' }
  })
  t.assert.strictEqual(ok.statusCode, 200)
})

test('header schema propertyNames: non-string enum items are left untouched', async t => {
  const fastify = Fastify({
    schemaController: { validatorOptions: { customOptions: { strictSchema: false } } }
  })

  fastify.get('/', {
    schema: {
      headers: {
        type: 'object',
        propertyNames: { not: { enum: ['X-Debug-Override', 42, null] } }
      }
    }
  }, async () => ({ ok: true }))

  await fastify.ready()

  const blocked = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Debug-Override': '1' }
  })
  t.assert.strictEqual(blocked.statusCode, 400)

  const ok = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Other': '1' }
  })
  t.assert.strictEqual(ok.statusCode, 200)
})

test('header schema propertyNames: not-const deny-list is lowercased', async t => {
  const fastify = Fastify()

  fastify.get('/', {
    schema: {
      headers: {
        type: 'object',
        propertyNames: { not: { const: 'X-Debug-Override' } }
      }
    }
  }, async () => ({ ok: true }))

  await fastify.ready()

  const blocked = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Debug-Override': '1' }
  })
  t.assert.strictEqual(blocked.statusCode, 400)
  t.assert.strictEqual(blocked.json().code, 'FST_ERR_VALIDATION')
})

test('header schema propertyNames: enum/const are lowercased inside combinators', async t => {
  const fastify = Fastify()

  // The header-name `enum`/`const` can be nested under combinators inside
  // `propertyNames`; the lowercasing context must propagate through them.
  fastify.get('/anyOf', {
    schema: {
      headers: {
        type: 'object',
        propertyNames: { not: { anyOf: [{ enum: ['X-Debug-Override'] }] } }
      }
    }
  }, async () => ({ ok: true }))

  fastify.get('/oneOf', {
    schema: {
      headers: {
        type: 'object',
        propertyNames: { not: { oneOf: [{ const: 'X-Debug-Override' }] } }
      }
    }
  }, async () => ({ ok: true }))

  await fastify.ready()

  for (const url of ['/anyOf', '/oneOf']) {
    const blocked = await fastify.inject({
      method: 'GET',
      url,
      headers: { 'X-Debug-Override': '1' }
    })
    t.assert.strictEqual(blocked.statusCode, 400, `${url} should block the header`)
    t.assert.strictEqual(blocked.json().code, 'FST_ERR_VALIDATION')
  }
})

test('header schema propertyNames: lowercase-equivalent schema behaves identically', async t => {
  const fastify = Fastify()

  fastify.get('/', {
    schema: {
      headers: {
        type: 'object',
        propertyNames: { not: { enum: ['x-debug-override'] } }
      }
    }
  }, async () => ({ ok: true }))

  await fastify.ready()

  const blocked = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Debug-Override': '1' }
  })
  t.assert.strictEqual(blocked.statusCode, 400)
  t.assert.strictEqual(blocked.json().code, 'FST_ERR_VALIDATION')
})

test('header schema propertyNames: enum/const values in header value schemas are not lowercased', async t => {
  const fastify = Fastify()

  // `enum`/`const` inside a property value subschema hold header *values*, not
  // names, and must be preserved with their original case.
  fastify.get('/enum', {
    schema: {
      headers: {
        type: 'object',
        properties: { 'X-Mode': { type: 'string', enum: ['MIXED', 'lowercase'] } }
      }
    }
  }, async () => ({ ok: true }))

  fastify.get('/const', {
    schema: {
      headers: {
        type: 'object',
        properties: { 'X-Mode': { type: 'string', const: 'MIXED' } }
      }
    }
  }, async () => ({ ok: true }))

  await fastify.ready()

  const enumMixed = await fastify.inject({
    method: 'GET',
    url: '/enum',
    headers: { 'X-Mode': 'MIXED' }
  })
  t.assert.strictEqual(enumMixed.statusCode, 200)

  const constMixed = await fastify.inject({
    method: 'GET',
    url: '/const',
    headers: { 'X-Mode': 'MIXED' }
  })
  t.assert.strictEqual(constMixed.statusCode, 200)
})

test('header schema propertyNames lowercasing does not mutate the input schema', async t => {
  const headers = {
    type: 'object',
    propertyNames: { not: { enum: ['X-Debug-Override'], const: 'X-Other' } }
  }
  const schema = { headers }
  const schemaBefore = JSON.stringify(schema)
  const headersBefore = JSON.stringify(headers)

  const fastify = Fastify()
  fastify.get('/', { schema }, async () => ({ ok: true }))
  await fastify.ready()

  t.assert.strictEqual(JSON.stringify(schema), schemaBefore)
  t.assert.strictEqual(JSON.stringify(headers), headersBefore)
})

test('header schema with literal $ref inside data/annotation keywords does not emit FSTSEC002 and keeps $id normalization', async t => {
  const spyData = spyWarning(FSTSEC002)
  t.after(spyData.restore)

  const fastify = Fastify()
  fastify.addSchema({
    $id: 'headers-with-literal-ref',
    type: 'object',
    required: ['X-Api-Key'],
    properties: {
      'X-Api-Key': {
        type: 'string',
        examples: [{ $ref: 'not-a-schema-ref' }],
        default: { $ref: 'literal-default' }
      },
      'X-Obj': {
        type: 'object',
        const: { $ref: 'literal-const' },
        enum: [{ $ref: 'literal-enum' }]
      }
    }
  })
  fastify.get('/', {
    schema: { headers: fastify.getSchema('headers-with-literal-ref') }
  }, async () => ({ ok: true }))

  await fastify.ready()

  t.assert.strictEqual(spyData.callCount(), 0)

  const valid = await fastify.inject({
    method: 'GET',
    url: '/',
    headers: { 'X-Api-Key': 'secret' }
  })
  t.assert.strictEqual(valid.statusCode, 200)
  t.assert.deepStrictEqual(valid.json(), { ok: true })
})

test('header schema with literal local $ref inside propertyNames annotation keywords does not emit FSTSEC003', async t => {
  const spyData = spyWarning(FSTSEC003)
  t.after(spyData.restore)

  const fastify = Fastify()
  fastify.get('/', {
    schema: {
      headers: {
        type: 'object',
        propertyNames: {
          enum: ['X-Allowed'],
          examples: [{ $ref: '#not-a-ref' }],
          default: { $ref: '#also-not-a-ref' }
        }
      }
    }
  }, async () => ({ ok: true }))

  await fastify.ready()

  t.assert.strictEqual(spyData.callCount(), 0)
})

test('header schema still emits FSTSEC002 for real external $ref under properties named examples/default and inside dependencies', async t => {
  const spyData = spyWarning(FSTSEC002)
  t.after(spyData.restore)

  const fastify = Fastify()
  fastify.addSchema({
    $id: 'http://example.com/ref-str',
    type: 'string'
  })
  fastify.post('/prop-default', {
    schema: {
      headers: {
        type: 'object',
        properties: {
          default: { $ref: 'http://example.com/ref-str#' }
        }
      }
    }
  }, async () => ({ ok: true }))
  fastify.post('/prop-examples', {
    schema: {
      headers: {
        type: 'object',
        properties: {
          examples: { $ref: 'http://example.com/ref-str#' }
        }
      }
    }
  }, async () => ({ ok: true }))
  fastify.post('/dep-schema', {
    schema: {
      headers: {
        type: 'object',
        dependencies: {
          'X-A': ['X-B'],
          'X-C': null,
          'X-D': { $ref: 'http://example.com/ref-str#' }
        }
      }
    }
  }, async () => ({ ok: true }))
  fastify.post('/null-map', {
    schema: {
      headers: {
        type: 'object',
        properties: null,
        dependencies: null
      }
    }
  }, async () => ({ ok: true }))

  await t.assert.rejects(fastify.ready())
  t.assert.strictEqual(spyData.callCount(), 3)
})

test('header schema normalization guards malformed dependentRequired and non-string array entries', async t => {
  const fastify = Fastify()

  fastify.get('/bad-dep-req', {
    schema: {
      headers: {
        type: 'object',
        dependentRequired: { 'X-A': 'not-an-array' }
      }
    }
  }, async () => ({ ok: true }))

  await t.assert.rejects(fastify.ready(), (err) => {
    t.assert.strictEqual(err.code, 'FST_ERR_SCH_VALIDATION_BUILD')
    t.assert.ok(!err.message.includes('map is not a function'))
    return true
  })

  const fastify2 = Fastify()
  fastify2.get('/bad-req-item', {
    schema: {
      headers: {
        type: 'object',
        required: [123]
      }
    }
  }, async () => ({ ok: true }))

  await t.assert.rejects(fastify2.ready(), (err) => {
    t.assert.strictEqual(err.code, 'FST_ERR_SCH_VALIDATION_BUILD')
    t.assert.ok(!err.message.includes('toLowerCase is not a function'))
    return true
  })
})

test('header schema normalization traverses Draft 2020-12 prefixItems and detects external $ref inside it', async t => {
  const { compileSchemasForValidation } = require('../lib/validation')
  const spyData = spyWarning(FSTSEC002)
  t.after(spyData.restore)

  let captured = null
  const context = {
    config: { method: 'GET', url: '/prefix' },
    schema: {
      headers: {
        type: 'object',
        properties: {
          'X-Tuple': {
            type: 'array',
            prefixItems: [
              {
                type: 'object',
                required: ['X-Nested'],
                properties: { 'X-Nested': { $ref: 'http://example.com/ext#' } }
              }
            ]
          }
        }
      }
    }
  }

  compileSchemasForValidation(context, ({ schema }) => {
    captured = schema
    return () => true
  }, false)

  t.assert.deepStrictEqual(captured.properties['x-tuple'].prefixItems[0].required, ['x-nested'])
  t.assert.ok(Object.hasOwn(captured.properties['x-tuple'].prefixItems[0].properties, 'x-nested'))
  t.assert.strictEqual(spyData.callCount(), 1)
  t.assert.deepStrictEqual(spyData.calls[0].arguments, ['GET', '/prefix', 'http://example.com/ext#'])
})
