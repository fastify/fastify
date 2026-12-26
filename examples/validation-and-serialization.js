'use strict'

const Fastify = require('../fastify')

// A runnable tour of Fastify's schema features on one route:
//
//   POST /users?greeting=Hi  with body {"name": "Ada", "email": "ada@example.com"}
//
// - body schema:   validates the JSON body and requires `name` and `email`.
// - querystring:   validates `?greeting=...` when it is present.
// - response 200:  serializes the reply, so only `id`, `name` and `greeting`
//                  leave the server. Extra fields returned by the handler
//                  (`email`, `passwordHash`) are dropped.
//
// Requests that fail validation never reach the handler: Fastify answers with a
// 400 and a message naming the offending field, for example
// "body must have required property 'email'".
function build (opts = {}) {
  const fastify = Fastify(opts)

  fastify.post('/users', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          greeting: { type: 'string', maxLength: 40 }
        }
      },
      body: {
        type: 'object',
        required: ['name', 'email'],
        properties: {
          name: { type: 'string', minLength: 1 },
          email: { type: 'string', minLength: 3 },
          age: { type: 'integer', minimum: 0 }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            name: { type: 'string' },
            greeting: { type: 'string' }
          }
        }
      }
    }
  }, async function handler (request) {
    const { name } = request.body
    const word = request.query.greeting || 'Hello'

    // `email` and `passwordHash` are intentionally not in the 200 response
    // schema above. fast-json-stringify leaves them out of the payload.
    return {
      id: 1,
      name,
      greeting: `${word}, ${name}!`,
      email: request.body.email,
      passwordHash: 'hash-that-must-not-leak'
    }
  })

  return fastify
}

if (require.main === module) {
  build({ logger: true }).listen({ port: 3000 }, function (err) {
    if (err) {
      throw err
    }
  })
}

module.exports = build
