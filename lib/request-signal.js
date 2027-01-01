'use strict'

const { kOnAbort } = require('./symbols')

function responseFinished (response) {
  // HTTP/2 can set writableFinished on reset without end() being called.
  return response.writableEnded === true && response.writableFinished === true
}

function responseClosed (response) {
  return response.destroyed === true ||
    response.stream?.destroyed === true ||
    response.stream?.closed === true
}

function setupRequestSignal (request, response, ac, onCleanup) {
  const raw = request.raw

  // Standalone requests have no response lifecycle to observe.
  if (!response) {
    if (raw.aborted) {
      ac.abort()
    } else if (!raw.closed) {
      raw.once('close', () => {
        if (raw.aborted) ac.abort()
      })
    }
    return
  }

  const onRequestClose = () => {
    if (raw.aborted) cleanup(true)
  }

  const onResponseClose = () => {
    cleanup(!responseFinished(response))
  }

  function cleanup (abort = false) {
    raw.removeListener('close', onRequestClose)
    response.removeListener('close', onResponseClose)
    request[kOnAbort] = null
    if (onCleanup) onCleanup(abort)
    if (abort && !ac.signal.aborted) ac.abort()
  }

  raw.on('close', onRequestClose)
  response.on('close', onResponseClose)
  request[kOnAbort] = cleanup

  if (raw.aborted) {
    cleanup(true)
  } else if (responseFinished(response)) {
    cleanup()
  } else if (responseClosed(response)) {
    cleanup(true)
  }
}

module.exports = { setupRequestSignal, responseFinished }
