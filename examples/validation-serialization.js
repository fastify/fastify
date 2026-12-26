'use strict'

const fastify = require('../fastify')({ logger: true })

// A complete route demonstrating JSON Schema validation and serialization.
//
// - body schema validates the request body (requires `name` and `age`).
// - querystring schema validates query parameters (optional `greeting`).
// - response schema strips any fields not listed in the schema
//   (e.g. `secret` added by the handler will not appear in the response).
// - additional body properties are stripped by default (Ajv removeAdditional).

fastify.post('/user', {
  schema: {
    querystring: {
      type: 'object',
      properties: {
        greeting: { type: 'string' }
      }
    },
    body: {
      type: 'object',
      required: ['name', 'age'],
      properties: {
        name: { type: 'string' },
        age: { type: 'integer', minimum: 0 }
      }
    },
    response: {
      200: {
        type: 'object',
        properties: {
          message: { type: 'string' },
          name: { type: 'string' }
        }
      }
    }
  }
}, async (request, reply) => {
  const greeting = request.query.greeting || 'Hello'
  // `secret` is intentionally not in the response schema, so it will be
  // stripped by fast-json-stringify during serialization.
  return {
    message: `${greeting}, ${request.body.name}!`,
    name: request.body.name,
    secret: 'this-will-be-stripped'
  }
})

module.exports = fastify

if (require.main === module) {
  fastify.listen({ port: 3000 }, (err, address) => {
    if (err) {
      throw err
    }
  })
}
