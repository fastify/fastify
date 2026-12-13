'use strict'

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

module.exports = { discardPayload }
