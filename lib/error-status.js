'use strict'

const {
  kReplyHasStatusCode
} = require('./symbols')

function setErrorStatusCode (reply, err) {
  if (!reply[kReplyHasStatusCode] || reply.statusCode === 200) {
    let statusCode = 500
    if (err?.statusCode >= 400 && err.statusCode <= 599) statusCode = err.statusCode
    else if (err?.status >= 400 && err.status <= 599) statusCode = err.status
    reply.code(statusCode)
  }
}

// Subscribers of the handler error channel read reply.statusCode. Give it the
// status the default error handler would use while they are notified, then
// restore it: a custom error handler must see and send the same status whether
// or not something subscribes to the channel.
function publishErrorWithStatusCode (channel, store, reply, err) {
  const statusCode = reply.raw.statusCode
  const hasStatusCode = reply[kReplyHasStatusCode]
  setErrorStatusCode(reply, err)
  try {
    channel.publish(store)
  } finally {
    reply.raw.statusCode = statusCode
    reply[kReplyHasStatusCode] = hasStatusCode
  }
}

module.exports = { setErrorStatusCode, publishErrorWithStatusCode }
