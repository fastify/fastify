'use strict'

const {
  kReplyHasStatusCode
} = require('./symbols')

function getErrorStatusCode (err) {
  try {
    if (err?.statusCode >= 400 && err.statusCode <= 599) return err.statusCode
    if (err?.status >= 400 && err.status <= 599) return err.status
  } catch {}
  return undefined
}

function setErrorStatusCode (reply, err) {
  if (!reply[kReplyHasStatusCode] || reply.statusCode === 200) {
    reply.code(getErrorStatusCode(err) ?? 500)
  }
}

module.exports = { getErrorStatusCode, setErrorStatusCode }
