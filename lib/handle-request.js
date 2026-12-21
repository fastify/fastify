'use strict'

const diagnostics = require('node:diagnostics_channel')
const wrapThenable = require('./wrap-thenable')
const { discardPayload } = require('./discard-payload')
const { validate: validateSchema } = require('./validation')
const { preValidationHookRunner, preHandlerHookRunner } = require('./hooks')
const {
  FST_ERR_CTP_INVALID_MEDIA_TYPE,
  FST_ERR_ROUTE_MISSING_CONTENT_TYPE
} = require('./errors')
const { setErrorStatusCode } = require('./error-status')
const {
  kReplyIsError,
  kRouteContext,
  kFourOhFourContext,
  kSupportedHTTPMethods,
  kRequestContentType,
  kSchemaBodyMediaTypes,
  kDiagnosticsStore,
  kReplyIsRunningOnErrorHook,
  kReplyInsideHandler,
  kLogController
} = require('./symbols')
const ContentType = require('./content-type')

const channels = diagnostics.tracingChannel('fastify.request.handler')

function handleRequest (err, request, reply) {
  if (reply.sent === true) return
  if (err != null) {
    reply[kReplyIsError] = true
    reply.send(err)
    return
  }

  const method = request.method

  if (this[kSupportedHTTPMethods].bodyless.has(method)) {
    handler(request, reply)
    return
  }

  if (this[kSupportedHTTPMethods].bodywith.has(method)) {
    const headers = request.headers
    const ctHeader = headers['content-type']
    // The media types listed in the route `schema.body.content`, or null.
    // Bodies of any other media type are rejected before they are parsed, so
    // preValidation hooks, validation, `attachValidation` and the handler
    // never see them.
    const mediaTypes = request[kRouteContext][kSchemaBodyMediaTypes]

    if (method === 'QUERY') {
      if (ctHeader === undefined) {
        // https://datatracker.ietf.org/doc/html/rfc10008#section-2
        // Servers MUST fail the request if the Content-Type request field
        // ([HTTP], Section 8.3) is missing or is inconsistent with the
        // request content.
        reply[kReplyIsError] = true
        reply.status(400).send(new FST_ERR_ROUTE_MISSING_CONTENT_TYPE(method))
        return
      }
    }

    if (ctHeader === undefined) {
      const contentLength = headers['content-length']
      const transferEncoding = headers['transfer-encoding']
      const isEmptyBody = transferEncoding === undefined &&
        (contentLength === undefined || contentLength === '0')

      if (isEmptyBody) {
        // Request has no body to parse
        handler(request, reply)
        return
      }

      if (mediaTypes !== null) {
        // A body without a media type cannot match the `content` map.
        reply[kReplyIsError] = true
        reply.status(415).send(new FST_ERR_CTP_INVALID_MEDIA_TYPE())
        return
      }

      request[kRouteContext].contentTypeParser.run('', handler, request, reply)
      return
    }

    // Conditional assignment to avoid creating a new ContentType instance
    // It can be assigned when accessing the .mediaType in hooks
    if (!request[kRequestContentType]) {
      request[kRequestContentType] = ContentType.from(ctHeader)
    }
    const contentType = request[kRequestContentType]
    if (contentType.isValid === false ||
      (mediaTypes !== null && mediaTypes.has(contentType.mediaType) === false)) {
      reply[kReplyIsError] = true
      reply.status(415).send(new FST_ERR_CTP_INVALID_MEDIA_TYPE())
      return
    }
    request[kRouteContext].contentTypeParser.run(contentType.toString(), handler, request, reply)
    return
  }

  // Return 404 instead of 405 see https://github.com/fastify/fastify/pull/862 for discussion
  handler(request, reply)
}

function handler (request, reply) {
  try {
    if (request[kRouteContext].preValidation !== null) {
      preValidationHookRunner(
        request[kRouteContext].preValidation,
        request,
        reply,
        preValidationCallback
      )
    } else {
      preValidationCallback(null, request, reply)
    }
  } catch (err) {
    preValidationCallback(err, request, reply)
  }
}

function preValidationCallback (err, request, reply) {
  if (reply.sent === true) return

  if (err != null) {
    reply[kReplyIsError] = true
    reply.send(err)
    return
  }

  const validationErr = validateSchema(reply[kRouteContext], request)
  const isAsync = (validationErr && typeof validationErr.then === 'function') || false

  if (isAsync) {
    const cb = validationCompleted.bind(null, request, reply)
    validationErr.then(cb, cb)
  } else {
    validationCompleted(request, reply, validationErr)
  }
}

function validationCompleted (request, reply, validationErr) {
  if (validationErr) {
    if (reply[kRouteContext].attachValidation === false) {
      reply.send(validationErr)
      return
    }

    reply.request.validationError = validationErr
  }

  // preHandler hook
  if (request[kRouteContext].preHandler !== null) {
    preHandlerHookRunner(
      request[kRouteContext].preHandler,
      request,
      reply,
      preHandlerCallback
    )
  } else {
    preHandlerCallback(null, request, reply)
  }
}

function preHandlerCallback (err, request, reply) {
  if (reply.sent) return

  const context = request[kRouteContext]

  if (!channels.hasSubscribers || context[kFourOhFourContext] === null) {
    preHandlerCallbackInner(err, request, reply)
  } else {
    const store = {
      request,
      reply,
      async: false,
      route: {
        url: context.config.url,
        method: context.config.method
      }
    }
    reply[kDiagnosticsStore] = store
    channels.start.runStores(store, preHandlerCallbackInner, undefined, err, request, reply, store)
  }
}

function preHandlerCallbackInner (err, request, reply, store) {
  const context = request[kRouteContext]

  try {
    if (reply[kReplyIsRunningOnErrorHook] === true) {
      return
    }

    if (err != null) {
      reply[kReplyIsError] = true
      if (store) {
        store.error = err
        // Set status code before publishing so subscribers see the correct value
        setErrorStatusCode(reply, err)
        channels.error.publish(store)
      }
      reply.send(err)
      return
    }

    let result

    // While the handler runs, a synchronous reply.send() keeps throwing to
    // the handler, which may catch the error itself.
    reply[kReplyInsideHandler] = true
    try {
      result = context.handler(request, reply)
    } catch (err) {
      reply[kReplyInsideHandler] = false
      handleHandlerError(err, reply, store)
      return
    }
    reply[kReplyInsideHandler] = false

    if (result !== undefined) {
      if (result !== null && typeof result.then === 'function') {
        wrapThenable(result, reply, store)
      } else {
        try {
          reply.send(result)
        } catch (err) {
          if (reply[kReplyIsRunningOnErrorHook] === true) {
            // An error is already being handled and its onError hooks are
            // still running. Discard the stale handler result; the error
            // that started the onError hooks will produce the response.
            discardPayload(result)
            return
          }
          handleHandlerError(err, reply, store)
        }
      }
    }
  } finally {
    if (store) channels.end.publish(store)
  }
}

function handleHandlerError (err, reply, store) {
  // An error is already being handled and its onError hooks are still
  // running: that error produces the response, this one is only logged.
  const isRunningOnErrorHook = reply[kReplyIsRunningOnErrorHook] === true

  if (store) {
    store.error = err
    // Set status code before publishing so subscribers see the correct value
    if (isRunningOnErrorHook === false) setErrorStatusCode(reply, err)
    channels.error.publish(store)
  }

  if (isRunningOnErrorHook === true) {
    reply.server[kLogController].handlerErrorDuringOnError(err, reply.request, reply)
    return
  }

  reply[kReplyIsError] = true
  reply.send(err)
}

module.exports = handleRequest
module.exports[Symbol.for('internals')] = { handler, preHandlerCallback }
