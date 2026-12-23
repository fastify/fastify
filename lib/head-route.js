'use strict'

const { kLogController } = require('./symbols')

function headRouteOnSendHandler (req, reply, payload, done) {
  // If payload is undefined
  if (payload === undefined) {
    reply.header('content-length', '0')
    done(null, null)
    return
  }

  // The GET response of a 1xx or 204 status drops its content-type and
  // content-length, as such a response has no content: drop them here too.
  // See https://www.rfc-editor.org/rfc/rfc9110.html#section-8.6.
  const statusCode = reply.statusCode
  const hasNoContent = (statusCode >= 100 && statusCode < 200) || statusCode === 204
  if (hasNoContent) {
    reply.removeHeader('content-type')
    reply.removeHeader('content-length')
  }

  // node:stream
  if (typeof payload.resume === 'function') {
    payload.on('error', (err) => {
      reply.server[kLogController].headStreamError(err, req, reply)
    })
    payload.resume()
    done(null, null)
    return
  }

  // node:stream/web
  if (typeof payload.getReader === 'function') {
    payload.cancel('Stream cancelled by HEAD route').catch((err) => {
      reply.server[kLogController].headStreamError(err, req, reply)
    })
    done(null, null)
    return
  }

  if (!hasNoContent) {
    reply.header('content-length', '' + Buffer.byteLength(payload))
  }

  done(null, null)
}

function parseHeadOnSendHandlers (onSendHandlers) {
  if (onSendHandlers == null) return headRouteOnSendHandler
  return Array.isArray(onSendHandlers)
    ? [...onSendHandlers, headRouteOnSendHandler]
    : [onSendHandlers, headRouteOnSendHandler]
}

module.exports = {
  parseHeadOnSendHandlers
}
