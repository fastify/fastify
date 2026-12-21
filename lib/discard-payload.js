'use strict'

const { kRequestPayloadStream, kRequestPayloadStreamSources } = require('./symbols')

const toString = Object.prototype.toString

function noop () {}

/**
 * Releases a payload that is not going to be sent.
 * Nothing reads a stream that is left behind: it would stay open, and an
 * error it emits later would have no listener and terminate the process.
 *
 * @param {*} payload
 */
function discardPayload (payload) {
  // Response: the body is either null or a ReadableStream
  if (toString.call(payload) === '[object Response]') {
    payload = payload.body
  }

  if (typeof payload?.pipe === 'function') {
    // node:stream
    // A stream may report an error when it is destroyed before its end.
    payload.on('error', noop)
    if (typeof payload.destroy === 'function') {
      payload.destroy()
    }
  } else if (typeof payload?.getReader === 'function' && typeof payload.cancel === 'function') {
    // node:stream/web
    // Cancelling a locked stream rejects.
    payload.cancel().catch(noop)
  }
}

/**
 * Releases the request payload stream when Fastify decides not to read it.
 *
 * A `preParsing` hook may replace `request[kRequestPayloadStream]` with its own
 * stream, e.g. a decompressor that the raw request is piped into. As long as
 * Fastify reads that stream it owns its error handling. But on every path where
 * Fastify decides not to read it (body limit exceeded, request rejected before
 * parsing, a bodyless method, ...), nothing handles the stream's errors any
 * more: an error it emits later would have no listener and terminate the
 * process (see GHSA-7cff-hxhv-v5gm).
 *
 * This releases such a stream and drains the underlying raw request so a
 * keep-alive connection can carry the next request.
 *
 * @param {*} request
 */
function discardRequestPayload (request) {
  const payload = request[kRequestPayloadStream]
  const sources = request[kRequestPayloadStreamSources]
  if (sources !== undefined) {
    // Streams set by earlier `preParsing` hooks that feed the last one. Once
    // the last stream is gone, nothing handles their errors either.
    request[kRequestPayloadStreamSources] = undefined
    for (const source of sources) {
      discardPayload(source)
    }
  } else if (payload === undefined || payload === request.raw) {
    return
  }
  if (payload !== request.raw) {
    discardPayload(payload)
  }
  // Once the destroyed stream is unpiped, the raw request is left paused, and
  // Node does not drain a body that was already being read. Resuming it drains
  // the rest, so a keep-alive connection can carry the next request.
  if (typeof request.raw.resume === 'function') {
    request.raw.resume()
  }
}

module.exports = { discardPayload, discardRequestPayload }
