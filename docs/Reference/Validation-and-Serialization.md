<h1 align="center">Fastify</h1>

## Validation and Serialization
Fastify uses a schema-based approach. We recommend using
[JSON Schema](https://json-schema.org/) to validate routes and serialize outputs.
Fastify compiles the schema into a highly performant function.

A body schema without a [`content`](#body-content-type-validation) property is
applied to every successfully parsed request body, regardless of its content
type. Use the `content` property to specify different schemas per content type.
When the body schema defines a `content` field, it must enumerate all content
types the route accepts: a request body with any other content type is rejected
with a `415 Unsupported Media Type` response.

All examples use the
[JSON Schema Draft 7](https://json-schema.org/draft-07)
specification.

> ⚠ Warning:
> Treat schema definitions as application code. Validation and serialization
> features use `new Function()`, which is unsafe with user-provided schemas. See
> [Ajv](https://www.npmjs.com/package/ajv) and
> [fast-json-stringify](https://www.npmjs.com/package/fast-json-stringify) for details.
>
> Whilst Fastify supports the
> [`$async` Ajv feature](https://ajv.js.org/guide/async-validation.html),
> it should not be used for initial validation. Accessing databases during
> validation may lead to Denial of Service attacks. Use
> [Fastify's hooks](./Hooks.md) like `preHandler` for `async` tasks after validation.
>
> When using custom validators with async `preValidation` hooks,
> validators **must return** `{error}` objects instead of throwing errors.
> Throwing errors from custom validators will cause unhandled promise rejections
> that crash the application when combined with async hooks. See the
> [custom validator examples](#using-other-validation-libraries) below for the
> correct pattern.

### Core concepts
Validation and serialization are handled by two customizable dependencies:
- [Ajv v8](https://www.npmjs.com/package/ajv) for request validation
- [fast-json-stringify](https://www.npmjs.com/package/fast-json-stringify) for
  response body serialization

These dependencies share only the JSON schemas added to Fastify's instance via
`.addSchema(schema)`.

#### Adding a shared schema
<a id="shared-schema"></a>

The `addSchema` API allows adding multiple schemas to the Fastify instance for
reuse throughout the application. This API is encapsulated.

Shared schemas can be reused with the JSON Schema
[**`$ref`**](https://datatracker.ietf.org/doc/html/draft-handrews-json-schema-01#section-8)
keyword. Here is an overview of how references work:

+ `myField: { $ref: '#foo' }` searches for `$id: '#foo'` in the current schema
+ `myField: { $ref: '#/definitions/foo' }` searches for `definitions.foo` in the
  current schema
+ `myField: { $ref: 'http://url.com/sh.json#' }` searches for a shared schema
  with `$id: 'http://url.com/sh.json'`
+ `myField: { $ref: 'http://url.com/sh.json#/definitions/foo' }` searches for a
  shared schema with `$id: 'http://url.com/sh.json'` and uses `definitions.foo`
+ `myField: { $ref: 'http://url.com/sh.json#foo' }` searches for a shared schema
  with `$id: 'http://url.com/sh.json'` and looks for `$id: '#foo'` within it

**Simple usage:**

```js
fastify.addSchema({
  $id: 'http://fastify.example/',
  type: 'object',
  properties: {
    hello: { type: 'string' }
  }
})

fastify.post('/', {
  handler () {},
  schema: {
    body: {
      type: 'array',
      items: { $ref: 'http://fastify.example#/properties/hello' }
    }
  }
})
```

**`$ref` as root reference:**

```js
fastify.addSchema({
  $id: 'commonSchema',
  type: 'object',
  properties: {
    hello: { type: 'string' }
  }
})

fastify.post('/', {
  handler () {},
  schema: {
    body: { $ref: 'commonSchema#' },
    headers: { $ref: 'commonSchema#' }
  }
})
```

#### Retrieving the shared schemas
<a id="get-shared-schema"></a>

If the validator and serializer are customized, `.addSchema` is not useful since
Fastify no longer controls them. To access schemas added to the Fastify instance,
use `.getSchemas()`:

```js
fastify.addSchema({
  $id: 'schemaId',
  type: 'object',
  properties: {
    hello: { type: 'string' }
  }
})

const mySchemas = fastify.getSchemas()
const mySchema = fastify.getSchema('schemaId')
```

The `getSchemas` function is encapsulated and returns shared schemas available
in the selected scope:

```js
fastify.addSchema({ $id: 'one', my: 'hello' })
// will return only `one` schema
fastify.get('/', (request, reply) => { reply.send(fastify.getSchemas()) })

fastify.register((instance, opts, done) => {
  instance.addSchema({ $id: 'two', my: 'ciao' })
  // will return `one` and `two` schemas
  instance.get('/sub', (request, reply) => { reply.send(instance.getSchemas()) })

  instance.register((subinstance, opts, done) => {
    subinstance.addSchema({ $id: 'three', my: 'hola' })
    // will return `one`, `two` and `three`
    subinstance.get('/deep', (request, reply) => { reply.send(subinstance.getSchemas()) })
    done()
  })
  done()
})
```


### Validation
Route validation relies on [Ajv v8](https://www.npmjs.com/package/ajv), a
high-performance JSON Schema validator. To validate input, add the required
fields to the route schema.

Supported validations include:
- `body`: validates the request body for POST, PUT, or PATCH methods.
- `querystring` or `query`: validates the query string.
- `params`: validates the route parameters.
- `headers`: validates the request headers.

Validations can be a complete JSON Schema object with a `type` of `'object'` and
a `'properties'` object containing parameters, or a simpler variation listing
parameters at the top level.

> ℹ For using the latest Ajv (v8), refer to the
> [`schemaController`](./Server.md#schema-controller) section.

##### Header name case

Node.js exposes request header names in lowercase. Fastify normalizes header
names in a `headers` schema to lowercase before compilation, so assertions
written in the canonical header-name case still match the request, for example
`required: ['X-Api-Key']`, `dependencies`, and a `propertyNames` deny-list that
uses `enum` or `const`.

Regular-expression constraints on header names are the exception. A
`patternProperties` key and a `propertyNames` `pattern` are regular expressions
matched against the already-lowercased header names, and Fastify cannot safely
rewrite a regular expression. Author them to match lowercase (for example
`^x-debug-.*$`, not `^X-Debug-.*$`) or make them case-insensitive. A pattern
written in canonical case will not match, and the assertion it guards will not
apply.

Normalization applies to the schema object passed as `headers`, including one
that carries the `$id` of a schema registered with `addSchema()`, such as the
object returned by `getSchema()`. It does not reach a registered schema that the
`headers` schema references through an external `$ref` (for example
`{ $ref: 'shared-headers#' }`), because a registered schema can also be used to
validate the body, querystring, or params. Fastify emits
[`FSTSEC002`](./Warnings.md#FSTSEC002) at startup in that case. Pass the schema
object instead (for example `fastify.getSchema('shared-headers')`), or write
header names in lowercase.

Normalization also does not apply to schemas compiled at request time with
[`request.compileValidationSchema()`](./Request.md#compilevalidationschema) or
[`request.validateInput()`](./Request.md#validate), even when `httpPart` is
`'headers'`. These methods validate whatever data the caller passes, so Fastify
cannot assume it holds lowercased header names. Write header names in
lowercase in those schemas.

Example:
```js
const bodyJsonSchema = {
  type: 'object',
  required: ['requiredKey'],
  properties: {
    someKey: { type: 'string' },
    someOtherKey: { type: 'number' },
    requiredKey: {
      type: 'array',
      maxItems: 3,
      items: { type: 'integer' }
    },
    nullableKey: { type: ['number', 'null'] }, // or { type: 'number', nullable: true }
    multipleTypesKey: { type: ['boolean', 'number'] },
    multipleRestrictedTypesKey: {
      oneOf: [
        { type: 'string', maxLength: 5 },
        { type: 'number', minimum: 10 }
      ]
    },
    enumKey: {
      type: 'string',
      enum: ['John', 'Foo']
    },
    notTypeKey: {
      not: { type: 'array' }
    }
  }
}

const queryStringJsonSchema = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    excitement: { type: 'integer' }
  }
}

const paramsJsonSchema = {
  type: 'object',
  properties: {
    par1: { type: 'string' },
    par2: { type: 'number' }
  }
}

const headersJsonSchema = {
  type: 'object',
  properties: {
    'x-foo': { type: 'string' }
  },
  required: ['x-foo']
}

const schema = {
  body: bodyJsonSchema,
  querystring: queryStringJsonSchema,
  params: paramsJsonSchema,
  headers: headersJsonSchema
}

fastify.post('/the/url', { schema }, handler)
```

#### Body Content-Type Validation
<a id="body-content-type-validation"></a>

For `body` schema, it is further possible to differentiate the schema per content
type by nesting the schemas inside `content` property. The schema validation
will be applied based on the `Content-Type` header in the request.

The keys of the `content` map are the only content types the route accepts:

```js
fastify.post('/the/url', {
  schema: {
    body: {
      content: {
        'application/json': {
          schema: { type: 'object' }
        },
        'text/plain': {
          schema: { type: 'string' }
        }
        // Other content types will be rejected with a 415 response
      }
    }
  }
}, handler)
```

- A request whose `Content-Type` is not a key of the map, including one that
  sends a body without a `Content-Type` header, is rejected with a
  `415 Unsupported Media Type` response
  ([`FST_ERR_CTP_INVALID_MEDIA_TYPE`](./Errors.md#fst_err_ctp_invalid_media_type))
  before its body is parsed. The `onRequest` and `preParsing` hooks still run,
  but the content type parser, the `preValidation` hooks, schema validation,
  [`attachValidation`](#error-handling) and the route handler never see it.
- A request without a body and without a `Content-Type` header (for example a
  `DELETE` or an empty `POST`) is not rejected. Its body is not validated and
  `request.body` is `undefined`.
- A `QUERY` request without a `Content-Type` header is always rejected with a
  `400 Bad Request` response, as required by the `QUERY` method.

The keys are matched by their
[essence MIME type](https://mimesniff.spec.whatwg.org/#mime-type-miscellaneous):
case-insensitively, ignoring parameters. The keys `'application/json'`,
`'Application/JSON'` and `'application/json; charset=utf-8'` all match requests
sent with `Content-Type: application/json` or
`Content-Type: application/json; charset=utf-8`. The `content` object itself
is left unchanged. Fastify throws
[`FST_ERR_SCH_CONTENT_INVALID_MEDIA_TYPE`](./Errors.md#fst_err_sch_content_invalid_media_type)
at startup when a key:

- is not a valid `type/subtype` media type, such as `'json'`;
- contains a wildcard, such as `'*/*'` or `'application/*'`: unlike
  [response schemas](#serialization), body keys must match exactly;
- has the same essence MIME type as another key of the map.

A content type can also be mapped to the
[boolean schema](https://json-schema.org/draft/2020-12/json-schema-core#section-4.3.2)
`false`, which always fails validation. Unlike an unlisted content type, its
body is parsed first and the request is rejected with a `400 Bad Request`
validation error:

```js
fastify.post('/the/url', {
  schema: {
    body: {
      content: {
        'application/json': {
          schema: { type: 'object' }
        },
        // text/plain bodies are parsed, then rejected with a 400 error
        'text/plain': {
          schema: false
        }
      }
    }
  }
}, handler)
```

> ⚠ Warning:
> When using [custom content type parsers](./ContentTypeParser.md), the request
> content type must match a key in the schema `content` map. Request bodies
> without a matching schema, including bodies sent without a `Content-Type`
> header, are rejected with a `415 Unsupported Media Type` response before they
> are parsed.
>
> Schema selection uses an exact match on the request's
> [essence MIME type](https://mimesniff.spec.whatwg.org/#mime-type-miscellaneous)
> (for example, `application/json`). If a parser is registered with a regular
> expression (for example, `/^application\/.*json$/`), the parser can accept
> more content types than the `content` map covers. Requests in that gap are
> rejected with a `415 Unsupported Media Type` response.
>
> Ensure every content type accepted by the parser has a corresponding key in
> the `content` map, or use a body schema without `content` when the same schema
> should apply to every successfully parsed body.
>
> ```js
> // Add a custom parser for YAML
> fastify.addContentTypeParser('application/yaml', { parseAs: 'string' }, (req, body, done) => {
>   done(null, YAML.parse(body))
> })
>
> fastify.post('/the/url', {
>   schema: {
>     body: {
>       content: {
>         'application/json': {
>           schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }
>         },
>         // Without this entry, application/yaml requests are rejected with 415
>         'application/yaml': {
>           schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }
>         }
>       }
>     }
>   }
> }, handler)
> ```

Note that Ajv will try to [coerce](https://ajv.js.org/coercion.html) values to
the types specified in the schema `type` keywords, both to pass validation and
to use the correctly typed data afterwards.

> ⚠ Important:
> Fastify uses a custom [AJV configuration][1] such as `coerceTypes: 'array'`.
> Evaluate its behavior and verify if it meets the project requirements.

[1]: https://github.com/fastify/ajv-compiler?tab=readme-ov-file#ajv-configuration

The Ajv default configuration in Fastify supports coercing array parameters in
`querystring`. Example:

```js
const opts = {
  schema: {
    querystring: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          default: []
        },
      },
    }
  }
}

fastify.get('/', opts, (request, reply) => {
  reply.send({ params: request.query }) // echo the querystring
})

fastify.listen({ port: 3000 }, (err) => {
  if (err) throw err
})
```

```sh
curl -X GET "http://localhost:3000/?ids=1

{"params":{"ids":["1"]}}
```

A custom schema validator can be specified for each parameter type (body,
querystring, params, headers).

For example, the following code disables type coercion only for the `body`
parameters, changing the Ajv default options:

```js
const schemaCompilers = {
  body: new Ajv({
    removeAdditional: false,
    coerceTypes: false,
    allErrors: true
  }),
  params: new Ajv({
    removeAdditional: false,
    coerceTypes: true,
    allErrors: true
  }),
  querystring: new Ajv({
    removeAdditional: false,
    coerceTypes: true,
    allErrors: true
  }),
  headers: new Ajv({
    removeAdditional: false,
    coerceTypes: true,
    allErrors: true
  })
}

server.setValidatorCompiler(req => {
    if (!req.httpPart) {
      throw new Error('Missing httpPart')
    }
    const compiler = schemaCompilers[req.httpPart]
    if (!compiler) {
      throw new Error(`Missing compiler for ${req.httpPart}`)
    }
    return compiler.compile(req.schema)
})
```

When type coercion is enabled, using `anyOf` with nullable primitive types
can produce unexpected results. For example, a value of `0` or `false` may be
coerced to `null` because Ajv evaluates `anyOf` schemas in order and applies
type coercion during matching. This means the `{ "type": "null" }` branch can
match before the intended type:

```json
{
  "anyOf": [
    { "type": "null" },
    { "type": "number" }
  ]
}
```

To avoid this, use the `nullable` keyword instead of `anyOf` for primitive
types:

```json
{
  "type": "number",
  "nullable": true
}
```

For more information, see [Ajv Coercion](https://ajv.js.org/coercion.html).

#### Ajv Plugins
<a id="ajv-plugins"></a>

A list of plugins can be provided for use with the default `ajv` instance.
Ensure the plugin is **compatible with the Ajv version shipped within Fastify**.

> Refer to [`schemaController.validatorOptions`](./Server.md#schema-controller-validator-options)
> to check plugins format.

```js
const fastify = require('fastify')({
  schemaController: {
    validatorOptions: {
      plugins: [
        require('ajv-merge-patch')
      ]
    }
  }
})

fastify.post('/', {
  handler (req, reply) { reply.send({ ok: 1 }) },
  schema: {
    body: {
      $patch: {
        source: {
          type: 'object',
          properties: {
            q: {
              type: 'string'
            }
          }
        },
        with: [
          {
            op: 'add',
            path: '/properties/q',
            value: { type: 'number' }
          }
        ]
      }
    }
  }
})

fastify.post('/foo', {
  handler (req, reply) { reply.send({ ok: 1 }) },
  schema: {
    body: {
      $merge: {
        source: {
          type: 'object',
          properties: {
            q: {
              type: 'string'
            }
          }
        },
        with: {
          required: ['q']
        }
      }
    }
  }
})
```

#### Validator Compiler
<a id="schema-validator"></a>

The `validatorCompiler` is a function that returns a function to validate the
body, URL parameters, headers, and query string. The default `validatorCompiler`
returns a function that implements the [ajv](https://ajv.js.org/) validation
interface. Fastify uses it internally to speed up validation.

Fastify's [baseline ajv
configuration](https://github.com/fastify/ajv-compiler#ajv-configuration) is:

```js
{
  coerceTypes: 'array', // change data type of data to match type keyword
  useDefaults: true, // replace missing properties and items with the values from corresponding default keyword
  removeAdditional: true, // remove additional properties if additionalProperties is set to false, see: https://ajv.js.org/guide/modifying-data.html#removing-additional-properties
  uriResolver: require('fast-uri'),
  addUsedSchema: false,
  // Explicitly set allErrors to `false`.
  // When set to `true`, a DoS attack is possible.
  allErrors: false
}
```

Modify the baseline configuration by providing
[`schemaController.validatorOptions.customOptions`](./Server.md#schema-controller-validator-options)
to the Fastify factory.

To change or set additional config options, create a custom instance and
override the existing one:

```js
const fastify = require('fastify')()
const Ajv = require('ajv')
const ajv = new Ajv({
  removeAdditional: 'all',
  useDefaults: true,
  coerceTypes: 'array',
  // any other options
  // ...
})
fastify.setValidatorCompiler(({ schema, method, url, httpPart }) => {
  return ajv.compile(schema)
})
```

> ℹ️ Note:
> When using a custom validator instance, add schemas to the validator
> instead of Fastify. Fastify's `addSchema` method will not recognize the custom
> validator.

##### Using other validation libraries
<a id="using-other-validation-libraries"></a>

The `setValidatorCompiler` function allows substituting `ajv` with other
JavaScript validation libraries like [joi](https://github.com/hapijs/joi/) or
[yup](https://github.com/jquense/yup/), or a custom one:

```js
const Joi = require('joi')

fastify.setValidatorCompiler(({ schema }) => {
  return (data) => {
    try {
      const { error, value } = schema.validate(data)
      if (error) {
        return { error } // Return the error, do not throw it
      }
      return { value }
    } catch (e) {
      return { error: e } // Catch any unexpected errors too
    }
  }
})

fastify.post('/the/url', {
  schema: {
    body: Joi.object().keys({
      hello: Joi.string().required()
    }).required()
  }
}, handler)
```

```js
const yup = require('yup')
// Validation options to match ajv's baseline options used in Fastify
const yupOptions = {
  strict: false,
  abortEarly: false, // return all errors
  stripUnknown: true, // remove additional properties
  recursive: true
}

fastify.post('/the/url', {
  schema: {
    body: yup.object({
      age: yup.number().integer().required(),
      sub: yup.object().shape({
        name: yup.string().required()
      }).required()
    })
  },
  validatorCompiler: ({ schema, method, url, httpPart }) => {
    return function (data) {
      // with option strict = false, yup `validateSync` function returns the
      // coerced value if validation was successful, or throws if validation failed
      try {
        const result = schema.validateSync(data, yupOptions)
        return { value: result }
      } catch (e) {
        return { error: e }
      }
    }
  }
}, handler)
```

Fastify supports different JSON Schema validators via
`setValidatorCompiler`. Community plugins that integrate alternative JSON
Schema validators are listed on the
[Ecosystem](https://fastify.dev/docs/latest/Guides/Ecosystem/) page.

##### Custom Validator Best Practices

When implementing custom validators, follow these patterns to ensure compatibility
with all Fastify features:

**Always return objects, never throw:**
```js
return { value: validatedData }  // On success
return { error: validationError } // On failure
```

**Use try-catch for safety:**
```js
fastify.setValidatorCompiler(({ schema }) => {
  return (data) => {
    try {
      // Validation logic here
      const result = schema.validate(data)
      if (result.error) {
        return { error: result.error }
      }
      return { value: result.value }
    } catch (e) {
      // Catch any unexpected errors
      return { error: e }
    }
  }
})
```

This pattern ensures validators work correctly with both sync and async
`preValidation` hooks, preventing unhandled promise rejections that can crash
an application.

> [!IMPORTANT]
> The `{ value, error }` result convention applies to **synchronous** validator
> compilers only. An **asynchronous** validator (a compiler that returns a
> promise, including an [`$async` Ajv schema](https://ajv.js.org/guide/async-validation.html))
> is treated as pass/fail only: its resolved value is not unwrapped as
> `{ value, error }`. An async schema resolves with the validated data itself, so
> unwrapping it would let a payload that carries `value` or `error` keys replace
> the request part or inject a validation error. An async validator must signal
> failure by rejecting (throwing), and it cannot coerce the request part through
> a resolved `value`.

##### `headers` and the `{ value }` result

For the `headers` part specifically, the synchronous success `value` is applied
through the additive [`request.headers`](./Request.md#headers) setter. That
setter *adds or overrides* headers on top of the raw request headers; it does
**not** replace them. Raw request headers remain separately available as
`request.raw.headers`, and any incoming header that is not present in the
returned `value` is still visible on `request.headers`.

Consequently, a synchronous custom `headers` validator cannot remove a header by
simply omitting it from `value`. The same applies to the default Ajv validator:
`request.headers` is the incoming request's headers (plus any additive values)
and is not a sanitized, authoritative view. If your application needs a
sanitized or allow-listed header view — for example to drive an authorization
decision — build and consume that view explicitly from the validated data rather
than re-reading `request.headers`.

##### .statusCode property

All validation errors have a `.statusCode` property set to `400`, ensuring the
default error handler sets the response status code to `400`.

```js
fastify.setErrorHandler(function (error, request, reply) {
  request.log.error(error, `This error has status code ${error.statusCode}`)
  reply.status(error.statusCode).send(error)
})
```

##### Validation messages with other validation libraries

Fastify's validation error messages are tightly coupled to the default
validation engine: errors returned from `ajv` are eventually run through the
`schemaErrorFormatter` function which builds human-friendly error messages.
However, the `schemaErrorFormatter` function is written with `ajv` in mind.
This may result in odd or incomplete error messages when using other validation
libraries.

To circumvent this issue, there are two main options:

1. Ensure the validation function (returned by the custom `schemaCompiler`)
   returns errors in the same structure and format as `ajv`.
2. Use a custom `errorHandler` to intercept and format custom validation errors.

Fastify adds two properties to all validation errors to help write a custom
`errorHandler`:

* `validation`: the content of the `error` property of the object returned by
  the validation function (returned by the custom `schemaCompiler`)
* `validationContext`: the context (body, params, querystring, headers) where
  the validation error occurred

A contrived example of such a custom `errorHandler` handling validation errors
is shown below:

```js
const errorHandler = (error, request, reply) => {
  const statusCode = error.statusCode
  let response

  const { validation, validationContext } = error

  // check if we have a validation error
  if (validation) {
    response = {
      // validationContext will be 'body', 'params', 'headers', or 'querystring'
      message: `A validation error occurred when validating the ${validationContext}...`,
      // this is the result of the validation library...
      errors: validation
    }
  } else {
    response = {
      message: 'An error occurred...'
    }
  }

  // any additional work here, eg. log error
  // ...

  reply.status(statusCode).send(response)
}
```

### Serialization
<a id="serialization"></a>

Fastify uses [fast-json-stringify](https://www.npmjs.com/package/fast-json-stringify)
to send data as JSON if an output schema is provided in the route options. Using
an output schema can drastically increase throughput and help prevent accidental
disclosure of sensitive information.

Example:
```js
const schema = {
  response: {
    200: {
      type: 'object',
      properties: {
        value: { type: 'string' },
        otherValue: { type: 'boolean' }
      }
    }
  }
}

fastify.post('/the/url', { schema }, handler)
```

The response schema is based on the status code. To use the same schema for
multiple status codes, use `'2xx'` or `default`, for example:
```js
const schema = {
  response: {
    default: {
      type: 'object',
      properties: {
        error: {
          type: 'boolean',
          default: true
        }
      }
    },
    '2xx': {
      type: 'object',
      properties: {
        value: { type: 'string' },
        otherValue: { type: 'boolean' }
      }
    },
    201: {
      // the contract syntax
      value: { type: 'string' }
    }
  }
}

fastify.post('/the/url', { schema }, handler)
```

> When the route declares a response schema, Fastify looks for the reply status
> code (for example `201`), then for its class (`2xx`), then for `default`. If
> none of them is declared and the status code is a `2xx` other than `204` and
> `205` (which are sent without a body), serialization **fails closed**:
> Fastify throws `FST_ERR_MISSING_SERIALIZATION_FN` and replies with a
> `500` error, instead of silently serializing the payload with
> `JSON.stringify` (which would bypass the response schema). Every success
> status code a route may reply with must be covered, or the route must define
> a `2xx` or `default` key; to send them as they are, use an empty schema such
> as `default: {}`. Payloads sent with other status codes, for example by an
> error handler or by a hook that replies `401`, are serialized as before.

A specific response schema can be defined for different content types.
For example:
```js
const schema = {
  response: {
    200: {
      description: 'Response schema that support different content types',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              image: { type: 'string' },
              address: { type: 'string' }
            }
          }
        },
        'application/vnd.v1+json': {
          schema: {
            type: 'array',
            items: { $ref: 'test' }
          }
        }
      }
    },
    '3xx': {
      content: {
        'application/vnd.v2+json': {
          schema: {
            type: 'object',
            properties: {
              fullName: { type: 'string' },
              phone: { type: 'string' }
            }
          }
        }
      }
    },
    default: {
      content: {
        // */* is match-all content-type
        '*/*': {
          schema: {
            type: 'object',
            properties: {
              desc: { type: 'string' }
            }
          }
        }
      }
    }
  }
}

fastify.post('/url', { schema }, handler)
```

> When the route declares a per-content-type response schema through `content`,
> Fastify matches the response `Content-Type` against the declared keys and falls
> back to `*/*` (if present). The response `content` keys are normalized to their
> lowercase essence MIME type at startup in the same way as body keys, so
> `'Application/JSON'` or `'application/json; charset=utf-8'` matches an
> `application/json` response. Invalid or case-equivalent duplicate keys are
> rejected with
> [`FST_ERR_SCH_CONTENT_INVALID_MEDIA_TYPE`](./Errors.md#fst_err_sch_content_invalid_media_type);
> `*/*` remains the only supported wildcard. If the response `Content-Type` is
> not declared and there is no `*/*` key, serialization **fails closed**: Fastify
> throws `FST_ERR_MISSING_CONTENTTYPE_SERIALIZATION_FN` and replies with a `500`
> error, instead of silently serializing the payload with `JSON.stringify` (which
> would bypass the response schema). Every `Content-Type` a route may respond
> with must be declared, or the route must define a `*/*` catch-all.

Customize the options of the default `fast-json-stringify` instance with
[`schemaController.serializerOptions`](./Server.md#schema-controller-serializer-options):

```js
const fastify = require('fastify')({
  schemaController: {
    serializerOptions: {
      rounding: 'ceil'
    }
  }
})
```

#### Serializer Compiler
<a id="schema-serializer"></a>

The `serializerCompiler` returns a function that must return a string from an
input object. When defining a response JSON Schema, change the default
serialization method by providing a function to serialize each route.

```js
fastify.setSerializerCompiler(({ schema, method, url, httpStatus, contentType }) => {
  return data => JSON.stringify(data)
})

fastify.get('/user', {
  handler (req, reply) {
    reply.send({ id: 1, name: 'Foo', image: 'BIG IMAGE' })
  },
  schema: {
    response: {
      '2xx': {
        type: 'object',
        properties: {
          id: { type: 'number' },
          name: { type: 'string' }
        }
      }
    }
  }
})
```

*To set a custom serializer in a specific part of the code, use
[`reply.serializer(...)`](./Reply.md#serializerfunc).*

#### Response schemas and error replies
<a id="error-handler-serialization"></a>

There is no separate schema for error responses. A payload sent from a
[`setErrorHandler`](./Server.md#seterrorhandler) handler, or from the default
error handler, is serialized by the route's response schema for its status code
(`response[400]`, `response['4xx']` or `response.default`), just like a route
handler's payload.

Serialization is not validation, so the schema reshapes the payload to fit
rather than rejecting it. Here the error handler's `code` never reaches the
client:

```js
const appErrorSchema = {
  type: 'object',
  required: ['code', 'message'],
  properties: {
    code: { type: 'string', const: 'APP_ERROR' },
    message: { type: 'string' }
  }
}

fastify.post('/', {
  schema: {
    body: { type: 'object', required: ['a'], properties: { a: { type: 'string' } } },
    response: { 400: appErrorSchema }
  }
}, handler)

fastify.setErrorHandler(function (error, request, reply) {
  reply.code(400).send({ code: 'CUSTOM_ERROR', message: 'Unknown custom error', details: 'invalid body' })
})
```

The request responds `400` with
`{"code":"APP_ERROR","message":"Unknown custom error"}`: `const` replaced
`CUSTOM_ERROR`, and `details` was dropped as an unlisted property. Unless the
schema allows additional properties, any property it omits is dropped this way.

If the payload cannot be serialized, for example when a `required` property is
missing, serialization throws and the reply re-enters the error path, which may
answer `500` with `FST_ERR_FAILED_ERROR_SERIALIZATION`.

> ⚠ Warning:
> An error handler that never sets a status code leaves the reply at `200`, so
> the route's success schema serializes the error payload. Always set the
> status code explicitly.

To send the payload untouched, bypass the schema with
[`reply.serializer()`](./Reply.md#serializerfunc) or send an already-serialized
string, which no response schema is applied to. Set the content type in both
cases: `reply.serializer()` leaves it unset, and a string defaults to
`text/plain`.

```js
fastify.setErrorHandler(function (error, request, reply) {
  reply
    .code(400)
    .type('application/json')
    .serializer(JSON.stringify)
    .send({ code: 'CUSTOM_ERROR', message: 'Unknown custom error' })
})
```

[`setReplySerializer`](./Server.md#set-reply-serializer) does the same for every
reply in its scope and takes precedence over the response schema. A status code
with no declared schema is left untouched.

### Error Handling
When schema validation fails for a request, Fastify will automatically return a
status 400 response including the result from the validator in the payload. For
example, if the following schema is used for a route:

```js
const schema = {
  body: {
    type: 'object',
    properties: {
      name: { type: 'string' }
    },
    required: ['name']
  }
}
```

If the request fails to satisfy the schema, the route will return a response
with the following payload:

```js
{
  "statusCode": 400,
  "error": "Bad Request",
  "message": "body should have required property 'name'"
}
```

> ⚠ Security Consideration: By default, validation error details from the schema
> are included in the response payload. If your organization requires sanitizing
> or customizing these error messages (e.g., to avoid exposing internal schema
> details), configure a custom error handler using
> [`setErrorHandler()`](./Server.md#seterrorhandler).

To handle errors inside the route, specify the `attachValidation` option. If
there is a validation error, the `validationError` property of the request will
contain the same `Error` object Fastify would have sent on its own, so no
message has to be rebuilt from the raw validation result:

- `message` is the formatted message, identical to the one in the response
  payload above (for example `body must have required property 'name'`). It is
  produced by [`schemaErrorFormatter`](#schemaerrorformatter), so a custom
  formatter is reflected here too.
- `validation` is the raw validation result, as returned by the validator.
- `validationContext` is the part of the request that failed validation
  (`body`, `params`, `querystring` or `headers`).
- `code` is `FST_ERR_VALIDATION` and `statusCode` is `400`.
- When the validator reports a list of errors (as Ajv does) and the default
  [`schemaErrorFormatter`](#schemaerrorformatter) is used, the error is an
  instance of [`FST_ERR_VALIDATION`](./Errors.md#fst_err_validation) without a
  [stack trace](./Errors.md#errors-in-input-data). Errors returned by the
  validator itself, or by a custom formatter, are used as they are.

```js
const fastify = Fastify()

fastify.post('/', { schema, attachValidation: true }, function (req, reply) {
  if (req.validationError) {
    // `req.validationError.message` is the formatted message
    // `req.validationError.validation` contains the raw validation result
    reply.code(400).send(req.validationError)
  }
})
```

`attachValidation` only applies to schema validation errors. A request whose
content type is not listed in
[`schema.body.content`](#body-content-type-validation) is rejected with a `415`
response before its body is parsed and validated, so it never reaches the
route handler, even when another part of the request, such as `params`, is
invalid too.

#### `schemaErrorFormatter`

To format errors, provide a sync function that returns an error as the
`schemaErrorFormatter` option when instantiating Fastify. The context function
will be the Fastify server instance.

`errors` is an array of Fastify schema errors `FastifySchemaValidationError`.
`dataVar` is the currently validated part of the schema (params, body,
querystring, headers).

```js
const fastify = Fastify({
  schemaErrorFormatter: (errors, dataVar) => {
    // ... my formatting logic
    return new Error(myErrorMessage)
  }
})

// or
fastify.setSchemaErrorFormatter(function (errors, dataVar) {
  this.log.error({ err: errors }, 'Validation failed')
  // ... my formatting logic
  return new Error(myErrorMessage)
})
```

Use [setErrorHandler](./Server.md#seterrorhandler) to define a custom response
for validation errors such as:

```js
fastify.setErrorHandler(function (error, request, reply) {
  if (error.validation) {
     reply.status(422).send(new Error('validation failed'))
  }
})
```

For custom error responses in the schema, see
[`ajv-errors`](https://github.com/ajv-validator/ajv-errors). Check out the
[example](https://github.com/fastify/example/blob/HEAD/validation-messages/custom-errors-messages.js)
usage.

> Fastify v5 uses AJV v8 and requires a compatible `ajv-errors` version.
> Fastify v3 requires `ajv-errors@1.0.1`, which supports AJV v6.
> See the [AJV compiler versions table](https://github.com/fastify/ajv-compiler/#versions)
> for the AJV version used by each Fastify release.

Below is an example showing how to add **custom error messages for each
property** of a schema by supplying custom AJV options. Inline comments in the
schema describe how to configure it to show a different error message for each
case:

```js
const fastify = Fastify({
  schemaController: {
    validatorOptions: {
      customOptions: {
        jsonPointers: true,
        // ⚠ Warning: Enabling this option may lead to this security issue https://www.cvedetails.com/cve/CVE-2020-8192/
        allErrors: true
      },
      plugins: [
        require('ajv-errors')
      ]
    }
  }
})

const schema = {
  body: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        errorMessage: {
          type: 'Bad name'
        }
      },
      age: {
        type: 'number',
        errorMessage: {
          type: 'Bad age', // specify custom message for
          min: 'Too young' // all constraints except required
        }
      }
    },
    required: ['name', 'age'],
    errorMessage: {
      required: {
        name: 'Why no name!', // specify error message for when the
        age: 'Why no age!' // property is missing from input
      }
    }
  }
}

fastify.post('/', { schema, }, (request, reply) => {
  reply.send({
    hello: 'world'
  })
})
```

To return localized error messages, see
[ajv-i18n](https://github.com/ajv-validator/ajv-i18n).

```js
const localize = require('ajv-i18n')

const fastify = Fastify()

const schema = {
  body: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
      },
      age: {
        type: 'number',
      }
    },
    required: ['name', 'age'],
  }
}

fastify.setErrorHandler(function (error, request, reply) {
  if (error.validation) {
    localize.ru(error.validation)
    reply.status(400).send(error.validation)
    return
  }
  reply.send(error)
})
```

### JSON Schema support

JSON Schema provides utilities to optimize schemas. Combined with Fastify's
shared schema, all schemas can be easily reused.

| Use Case                          | Validator | Serializer |
|-----------------------------------|-----------|------------|
| `$ref` to `$id`                   | ️️✔️ | ✔️ |
| `$ref` to `/definitions`          | ✔️ | ✔️ |
| `$ref` to shared schema `$id`          | ✔️ | ✔️ |
| `$ref` to shared schema `/definitions` | ✔️ | ✔️ |

#### Examples

##### Usage of `$ref` to `$id` in same JSON Schema

```js
const refToId = {
  type: 'object',
  definitions: {
    foo: {
      $id: '#address',
      type: 'object',
      properties: {
        city: { type: 'string' }
      }
    }
  },
  properties: {
    home: { $ref: '#address' },
    work: { $ref: '#address' }
  }
}
```


##### Usage of `$ref` to `/definitions` in same JSON Schema
```js
const refToDefinitions = {
  type: 'object',
  definitions: {
    foo: {
      $id: '#address',
      type: 'object',
      properties: {
        city: { type: 'string' }
      }
    }
  },
  properties: {
    home: { $ref: '#/definitions/foo' },
    work: { $ref: '#/definitions/foo' }
  }
}
```

##### Usage `$ref` to a shared schema `$id` as external schema
```js
fastify.addSchema({
  $id: 'http://foo/common.json',
  type: 'object',
  definitions: {
    foo: {
      $id: '#address',
      type: 'object',
      properties: {
        city: { type: 'string' }
      }
    }
  }
})

const refToSharedSchemaId = {
  type: 'object',
  properties: {
    home: { $ref: 'http://foo/common.json#address' },
    work: { $ref: 'http://foo/common.json#address' }
  }
}
```

##### Usage `$ref` to a shared schema `/definitions` as external schema
```js
fastify.addSchema({
  $id: 'http://foo/shared.json',
  type: 'object',
  definitions: {
    foo: {
      type: 'object',
      properties: {
        city: { type: 'string' }
      }
    }
  }
})

const refToSharedSchemaDefinitions = {
  type: 'object',
  properties: {
    home: { $ref: 'http://foo/shared.json#/definitions/foo' },
    work: { $ref: 'http://foo/shared.json#/definitions/foo' }
  }
}
```

### Resources
<a id="resources"></a>

- [JSON Schema](https://json-schema.org/)
- [Understanding JSON
  Schema](https://json-schema.org/understanding-json-schema/about)
- [fast-json-stringify
  documentation](https://github.com/fastify/fast-json-stringify)
- [Ajv documentation](https://github.com/ajv-validator/ajv/blob/master/README.md)
- [Ajv i18n](https://github.com/ajv-validator/ajv-i18n)
- [Ajv custom errors](https://github.com/ajv-validator/ajv-errors)
- Custom error handling with core methods with error file dumping
  [example](https://github.com/fastify/example/tree/main/validation-messages)
