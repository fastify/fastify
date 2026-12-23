'use strict'

const { kReplyObservedPayloads } = require('./symbols')
const { discardPayload } = require('./discard-payload')

const toString = Object.prototype.toString

function isNodeStream (payload) {
  return typeof payload?.pipe === 'function' && typeof payload.on === 'function'
}

function isStreamPayload (payload) {
  return isNodeStream(payload) ||
    // node:stream/web
    typeof payload?.getReader === 'function' ||
    // Response
    (typeof payload === 'object' && toString.call(payload) === '[object Response]')
}

/**
 * Observes a stream payload seen by the onSend hooks, until the chain settles.
 *
 * A node:stream may emit an 'error' while an asynchronous onSend hook is still
 * pending, before sendStream attaches its own handling: nothing would handle it
 * and the process would terminate. The error is retained instead, and every
 * payload the chain has seen can be released if it is not sent.
 *
 * @param {*} reply
 * @param {*} payload
 */
function observePayload (reply, payload) {
  if (!isStreamPayload(payload)) return

  let observed = reply[kReplyObservedPayloads]
  if (observed == null) {
    observed = reply[kReplyObservedPayloads] = []
  } else {
    for (const observer of observed) {
      if (observer.payload === payload) return
    }
  }

  const observer = { payload, error: null, onError: null }
  if (isNodeStream(payload)) {
    observer.onError = function (err) {
      observer.error = err
    }
    payload.on('error', observer.onError)
  }
  observed.push(observer)
}

function takeObservedPayloads (reply) {
  const observed = reply[kReplyObservedPayloads]
  if (observed == null) return null
  reply[kReplyObservedPayloads] = null

  for (const observer of observed) {
    if (observer.onError !== null) {
      observer.payload.removeListener('error', observer.onError)
    }
  }
  return observed
}

/**
 * Ends the observation once the onSend chain hands `payload` on to be sent.
 *
 * A node:stream that a hook replaced is released only if nothing has read it:
 * a hook often builds the new payload from the previous one (for example with
 * `payload.pipe(stream)`, as `@fastify/compress` does), and that one must keep
 * flowing. A web stream is left alone, as there is no telling whether the new
 * payload reads from it: `new Response(stream)` does not lock it.
 *
 * @param {*} reply
 * @param {*} payload the payload that is going to be sent
 * @returns {Error|null} the error of `payload` if it failed while observed
 */
function releaseObservedPayloads (reply, payload) {
  const observed = takeObservedPayloads(reply)
  if (observed === null) return null

  let error = null
  for (const observer of observed) {
    if (observer.payload === payload) {
      if (observer.error !== null) {
        error = observer.error
        discardPayload(payload)
      }
    } else if (observer.onError !== null && observer.payload.readableFlowing === null) {
      discardPayload(observer.payload)
    }
  }
  return error
}

/**
 * Releases every payload seen by an onSend chain that failed: none of them is
 * going to be sent.
 *
 * @param {*} reply
 */
function discardObservedPayloads (reply) {
  const observed = takeObservedPayloads(reply)
  if (observed === null) return

  for (const observer of observed) {
    discardPayload(observer.payload)
  }
}

module.exports = {
  observePayload,
  releaseObservedPayloads,
  discardObservedPayloads
}
