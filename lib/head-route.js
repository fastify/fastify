'use strict'

const { kLogController } = require('./symbols')

function headRouteOnSendHandler (req, reply, payload, done) {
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

  // web Response: mirror GET status/headers, drop the body
  if (typeof payload === 'object' && Object.prototype.toString.call(payload) === '[object Response]') {
    // No body, or a body GET could not send either (consumed/locked):
    // pass through so reply.js behaves exactly as for GET
    if (payload.body === null || payload.bodyUsed || payload.body.locked) {
      done(null, payload)
      return
    }
    payload.body.cancel('Stream cancelled by HEAD route').catch((err) => {
      reply.server[kLogController].headStreamError(err, req, reply)
    })
    // A Response obtained from fetch() carries the decoded body, while its
    // content-length describes the encoded one. reply.js drops that header
    // only when the Response has a body, so drop it here to match GET.
    const headers = new Headers(payload.headers)
    const contentEncoding = headers.get('content-encoding')
    if (contentEncoding !== null && contentEncoding.trim().toLowerCase() !== 'identity') {
      headers.delete('content-length')
    }
    // reply.js unwraps the Response after the onSend hooks, so status and
    // headers go through the same path as GET
    done(null, new Response(null, { status: payload.status, headers }))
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
