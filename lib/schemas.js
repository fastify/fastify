'use strict'

const fastClone = require('rfdc')({ circles: false, proto: true })
const { kSchemaVisited, kSchemaResponse } = require('./symbols')
const kFluentSchema = Symbol.for('fluent-schema-object')

const {
  FST_ERR_SCH_MISSING_ID,
  FST_ERR_SCH_ALREADY_PRESENT,
  FST_ERR_SCH_DUPLICATE,
  FST_ERR_SCH_CONTENT_MISSING_SCHEMA,
  FST_ERR_SCH_CONTENT_INVALID_MEDIA_TYPE,
  FST_ERR_MISSING_SERIALIZATION_FN,
  FST_ERR_MISSING_CONTENTTYPE_SERIALIZATION_FN
} = require('./errors')
const ContentType = require('./content-type')

const SCHEMAS_SOURCE = ['params', 'body', 'querystring', 'query', 'headers']

function invalidMediaTypeError (contentType, reason, part) {
  const error = new FST_ERR_SCH_CONTENT_INVALID_MEDIA_TYPE(contentType, reason)
  if (part === 'response') {
    error.message = `Invalid media type '${contentType}' in the response schema content: ${reason}`
  }
  return error
}

// Content-map keys are matched against the normalized essence media type
// (lowercase `type/subtype`, without parameters). Parse each key with the
// shared ContentType implementation so author-side spellings like
// `Application/JSON` or `application/json; charset=utf-8` match requests and
// replies consistently. Body maps only accept exact media types; response maps
// additionally support the documented `*/*` catch-all.
function normalizeContentMediaType (contentType, part) {
  const mediaType = new ContentType(contentType).mediaType
  if (!mediaType) {
    throw invalidMediaTypeError(contentType, 'expected type/subtype', part)
  }
  if (mediaType.includes('*') && !(part === 'response' && mediaType === '*/*')) {
    throw invalidMediaTypeError(contentType, 'wildcards are not supported', part)
  }
  return mediaType
}

function Schemas (initStore) {
  this.store = initStore || {}
}

Schemas.prototype.add = function (inputSchema) {
  const schema = fastClone((inputSchema.isFluentSchema || inputSchema.isFluentJSONSchema || inputSchema[kFluentSchema])
    ? inputSchema.valueOf()
    : inputSchema
  )

  // developers can add schemas without $id, but with $def instead
  const id = schema.$id
  if (!id) {
    throw new FST_ERR_SCH_MISSING_ID()
  }

  if (this.store[id]) {
    throw new FST_ERR_SCH_ALREADY_PRESENT(id)
  }

  this.store[id] = schema
}

Schemas.prototype.getSchemas = function () {
  return Object.assign({}, this.store)
}

Schemas.prototype.getSchema = function (schemaId) {
  return this.store[schemaId]
}

/**
 * Checks whether a schema is a non-plain object.
 *
 * @param {*} schema the schema to check
 * @returns {boolean} true if schema has a custom prototype
 */
function isCustomSchemaPrototype (schema) {
  return typeof schema === 'object' && Object.getPrototypeOf(schema) !== Object.prototype
}

function normalizeSchema (routeSchemas, serverOptions) {
  if (routeSchemas[kSchemaVisited]) {
    return routeSchemas
  }

  // alias query to querystring schema
  // A JSON Schema boolean (`false` or `true`) is a valid schema and must still
  // be aliased, so presence is determined from an explicit `undefined` check
  // rather than truthiness.
  if (routeSchemas.query !== undefined) {
    // check if our schema has both querystring and query
    if (routeSchemas.querystring !== undefined) {
      throw new FST_ERR_SCH_DUPLICATE('querystring')
    }
    routeSchemas.querystring = routeSchemas.query
  }

  generateFluentSchema(routeSchemas)

  for (const key of SCHEMAS_SOURCE) {
    const schema = routeSchemas[key]
    if (schema && !isCustomSchemaPrototype(schema)) {
      if (key === 'body' && schema.content) {
        const contentProperty = schema.content
        const keys = Object.keys(contentProperty)
        // compileSchemasForValidation stores each schema by the essence media
        // type of its key, the form requests are matched in. Reject keys that
        // can never match a request, or that match the same requests as
        // another key. mediaTypes[i] is the media type of keys[i]: the
        // original key is only looked up to report a duplicate.
        const mediaTypes = []
        for (let i = 0; i < keys.length; i++) {
          const contentType = keys[i]
          const contentSchema = contentProperty[contentType].schema
          // `false` is a valid JSON Schema that rejects every value: it can be
          // used to explicitly forbid a content type accepted by a parser.
          if (!contentSchema && contentSchema !== false) {
            throw new FST_ERR_SCH_CONTENT_MISSING_SCHEMA(contentType)
          }
          const mediaType = normalizeContentMediaType(contentType, 'body')
          const duplicate = mediaTypes.indexOf(mediaType)
          if (duplicate !== -1) {
            throw invalidMediaTypeError(contentType, `same media type as '${keys[duplicate]}'`, 'body')
          }
          mediaTypes.push(mediaType)
        }
        continue
      }
    }
  }

  if (routeSchemas.response) {
    const httpCodes = Object.keys(routeSchemas.response)
    for (const code of httpCodes) {
      if (isCustomSchemaPrototype(routeSchemas.response[code])) {
        continue
      }

      const contentProperty = routeSchemas.response[code].content

      if (contentProperty) {
        const keys = Object.keys(contentProperty)
        // mediaTypes[i] is the media type of keys[i]: the original key is
        // only looked up to report a duplicate.
        const mediaTypes = []
        for (let i = 0; i < keys.length; i++) {
          const mediaName = keys[i]
          if (!contentProperty[mediaName].schema) {
            throw new FST_ERR_SCH_CONTENT_MISSING_SCHEMA(mediaName)
          }
          const mediaType = normalizeContentMediaType(mediaName, 'response')
          const duplicate = mediaTypes.indexOf(mediaType)
          if (duplicate !== -1) {
            throw invalidMediaTypeError(mediaName, `same media type as '${keys[duplicate]}'`, 'response')
          }
          mediaTypes.push(mediaType)
        }
      }
    }
  }

  routeSchemas[kSchemaVisited] = true
  return routeSchemas
}

function generateFluentSchema (schema) {
  for (const key of SCHEMAS_SOURCE) {
    if (schema[key] && (schema[key].isFluentSchema || schema[key][kFluentSchema])) {
      schema[key] = schema[key].valueOf()
    }
  }

  if (schema.response) {
    const httpCodes = Object.keys(schema.response)
    for (const code of httpCodes) {
      if (schema.response[code].isFluentSchema || schema.response[code][kFluentSchema]) {
        schema.response[code] = schema.response[code].valueOf()
      }
    }
  }
}

/**
 * Resolve the right JSON Schema serialization function for a per-media-type
 * (`content`) response schema map, given the response media type.
 *
 * @param {object} contentSchema the compiled per-content-type schema map
 * @param {string} mediaType the response media type (lowercased)
 * @param {string|number} statusCode the resolved http status key
 * @param {boolean} failClosed whether to throw when no schema matches (used
 *   for route response serialization) or return false (used by the error
 *   handler, which falls back to the default error serializer)
 * @returns {function|false} the serializer function, or false when no schema
 *   applies and failClosed is false
 */
function getContentSerializer (contentSchema, mediaType, statusCode, failClosed) {
  if (contentSchema[mediaType]) {
    return contentSchema[mediaType]
  }

  // fallback to match all media-types
  if (contentSchema['*/*']) {
    return contentSchema['*/*']
  }

  // The response content-type is not declared in the route's content map. When
  // serializing a route response, do not fall back to a raw JSON dump (which
  // would bypass the response schema and expose every field); surface the
  // misconfiguration instead.
  if (failClosed) {
    throw new FST_ERR_MISSING_CONTENTTYPE_SERIALIZATION_FN(statusCode, mediaType)
  }

  return false
}

/**
 * Search for the right JSON schema compiled function in the request context
 * setup by the route configuration `schema.response`.
 * It will look for the exact match (eg 200) or generic (eg 2xx)
 *
 * @param {object} context the request context
 * @param {number} statusCode the http status code
 * @param {string} [contentType] the reply content type
 * @param {object} [opts] serialization options
 * @param {boolean} [opts.failClosed] when true, throw when no response schema
 *   matches a 2xx status code other than 204 and 205, or the response
 *   content-type is not declared in the content map; otherwise return false
 * @returns {function|false} the right JSON Schema function to serialize
 * the reply or false if it is not set
 */
function getSchemaSerializer (context, statusCode, contentType, opts = {}) {
  const responseSchemaDef = context[kSchemaResponse]
  const failClosed = opts.failClosed === true
  if (!responseSchemaDef) {
    return false
  }
  if (responseSchemaDef[statusCode]) {
    if (responseSchemaDef[statusCode].constructor === Object) {
      const ct = ContentType.from(contentType)
      if (ct.isValid) {
        return getContentSerializer(responseSchemaDef[statusCode], ct.mediaType, statusCode, failClosed)
      }

      // The content type is missing (e.g. reply.serialize()) or invalid:
      // default to the application/json serializer, mirroring the send path,
      // which serializes with application/json when the reply has no
      // content type, before falling back to */*.
      if (responseSchemaDef[statusCode]['application/json']) {
        return responseSchemaDef[statusCode]['application/json']
      }
      if (responseSchemaDef[statusCode]['*/*']) {
        return responseSchemaDef[statusCode]['*/*']
      }
      return false
    }
    return responseSchemaDef[statusCode]
  }
  const fallbackStatusCode = (statusCode + '')[0] + 'xx'
  if (responseSchemaDef[fallbackStatusCode]) {
    if (responseSchemaDef[fallbackStatusCode].constructor === Object) {
      const ct = ContentType.from(contentType)
      if (ct.isValid) {
        return getContentSerializer(responseSchemaDef[fallbackStatusCode], ct.mediaType, fallbackStatusCode, failClosed)
      }

      // The content type is missing (e.g. reply.serialize()) or invalid:
      // default to the application/json serializer, mirroring the send path,
      // which serializes with application/json when the reply has no
      // content type, before falling back to */*.
      if (responseSchemaDef[fallbackStatusCode]['application/json']) {
        return responseSchemaDef[fallbackStatusCode]['application/json']
      }
      if (responseSchemaDef[fallbackStatusCode]['*/*']) {
        return responseSchemaDef[fallbackStatusCode]['*/*']
      }
      return false
    }

    return responseSchemaDef[fallbackStatusCode]
  }
  if (responseSchemaDef.default) {
    if (responseSchemaDef.default.constructor === Object) {
      const ct = ContentType.from(contentType)
      if (ct.isValid) {
        return getContentSerializer(responseSchemaDef.default, ct.mediaType, 'default', failClosed)
      }

      // The content type is missing (e.g. reply.serialize()) or invalid:
      // default to the application/json serializer, mirroring the send path,
      // which serializes with application/json when the reply has no
      // content type, before falling back to */*.
      if (responseSchemaDef.default['application/json']) {
        return responseSchemaDef.default['application/json']
      }
      if (responseSchemaDef.default['*/*']) {
        return responseSchemaDef.default['*/*']
      }
      return false
    }

    return responseSchemaDef.default
  }

  // No response schema matches a success status code. When serializing a
  // route response, do not fall back to a raw JSON dump (which would bypass
  // the response schema and expose every field); surface the misconfiguration
  // instead. Other status codes are left as they are: error payloads are
  // usually written on purpose, by error handlers and hooks, and a 204 or 205
  // reply is sent without its payload.
  if (failClosed && statusCode >= 200 && statusCode < 300 && statusCode !== 204 && statusCode !== 205) {
    throw new FST_ERR_MISSING_SERIALIZATION_FN(statusCode)
  }

  return false
}

module.exports = {
  buildSchemas (initStore) { return new Schemas(initStore) },
  getSchemaSerializer,
  normalizeSchema,
  normalizeContentMediaType
}
