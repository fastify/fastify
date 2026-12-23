'use strict'

const {
  kReplyIsError,
  kReplyHijacked,
  kReplyIsRunningOnErrorHook,
  kTimeoutTimer,
  kLogController
} = require('./symbols')
const { setErrorStatusCode } = require('./error-status')
const { FST_ERR_REP_ALREADY_SENT } = require('./errors')
const { discardPayload } = require('./discard-payload')

const diagnostics = require('node:diagnostics_channel')
const channels = diagnostics.tracingChannel('fastify.request.handler')

function wrapThenable (thenable, reply, store) {
  if (store) store.async = true
  // The handler timeout clears its timer when it takes over the reply. If
  // that happens while the thenable is pending, the timeout sends its own
  // response and the outcome of the thenable is discarded as if the reply
  // had already been sent.
  const timer = reply.request[kTimeoutTimer]
  thenable.then(function (payload) {
    if (reply[kReplyHijacked] === true) {
      return
    }

    if (store) {
      channels.asyncStart.publish(store)
    }

    try {
      if (reply.request[kTimeoutTimer] !== timer) {
        if (payload !== undefined) {
          discardPayload(payload)
          const err = new FST_ERR_REP_ALREADY_SENT(reply.request.url, reply.request.method)
          reply.server[kLogController].replyAlreadySent(err, reply.request, reply)
        }
        return
      }

      if (reply[kReplyIsRunningOnErrorHook] === true) {
        // An error is already being handled and its onError hooks are still
        // running. Discard the stale handler result; the error that started
        // the onError hooks will produce the response.
        discardPayload(payload)
        return
      }

      // this is for async functions that are using reply.send directly
      //
      // since wrap-thenable will be called when using reply.send directly
      // without actual return. the response can be sent already or
      // the request may be terminated during the reply. in this situation,
      // it require an extra checking of request.aborted to see whether
      // the request is killed by client.
      if (payload !== undefined || //
        (reply.sent === false && //
          reply.raw.headersSent === false &&
          reply.request.raw.aborted === false &&
          reply.request.socket &&
          !reply.request.socket.destroyed
        )
      ) {
        // we use a try-catch internally to avoid adding a catch to another
        // promise, increase promise perf by 10%
        try {
          reply.send(payload)
        } catch (err) {
          reply[kReplyIsError] = true
          reply.send(err)
        }
      }
    } finally {
      if (store) {
        channels.asyncEnd.publish(store)
      }
    }
  }, function (err) {
    // An error is already being handled and its onError hooks are still
    // running: that error produces the response, this one is only logged.
    const isRunningOnErrorHook = reply[kReplyIsRunningOnErrorHook] === true

    if (store) {
      store.error = err
      // Set status code before publishing so subscribers see the correct value
      if (isRunningOnErrorHook === false) setErrorStatusCode(reply, err)
      channels.error.publish(store) // note that error happens before asyncStart
      channels.asyncStart.publish(store)
    }

    try {
      if (reply.sent === true || reply.request[kTimeoutTimer] !== timer) {
        reply.server[kLogController].promiseRejectedAfterSent(err, reply.request, reply)
        return
      }

      if (isRunningOnErrorHook === true) {
        reply.server[kLogController].handlerErrorDuringOnError(err, reply.request, reply)
        return
      }

      reply[kReplyIsError] = true

      reply.send(err)
      // The following should not happen
      /* c8 ignore next 3 */
    } catch (err) {
      // try-catch allow to re-throw error in error handler for async handler
      reply.send(err)
    } finally {
      if (store) {
        channels.asyncEnd.publish(store)
      }
    }
  })
}

module.exports = wrapThenable
