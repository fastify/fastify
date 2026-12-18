'use strict'

const { kLogController } = require('./symbols')

function headRouteOnSendHandler (req, reply, payload, done) {
  // A 1xx, 204 or 304 response has no body, so it must not carry a Content-Length
  // (RFC 9110 section 8.6) nor the Content-Type of a body it does not send. The
  // regular response path removes both; HEAD has to do the same.
  const statusCode = reply.statusCode

  if (statusCode < 200 || statusCode === 204 || statusCode === 304) {
    reply.removeHeader('content-type')
    reply.removeHeader('content-length')
    done(null, null)
    return
  }

  // If payload is undefined
  if (payload === undefined) {
    reply.header('content-length', '0')
    done(null, null)
    return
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

  const size = '' + Buffer.byteLength(payload)

  reply.header('content-length', size)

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
