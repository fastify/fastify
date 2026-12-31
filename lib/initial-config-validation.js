'use strict'

const validate = require('./config-validator')
const deepClone = require('rfdc')({ circles: true, proto: false })
const { FST_ERR_INIT_OPTS_INVALID } = require('./errors')

function validateInitialConfig (options) {
  const opts = deepClone(options)

  // An unset requestTimeout means the server keeps Node's value, so report
  // the effective value here instead of a fictional 0: the value the operator
  // passed through the http/https options when there is one, and Node's own
  // default (300000 ms) otherwise.
  if (opts.requestTimeout === null || opts.requestTimeout === undefined) {
    const httpRequestTimeout = opts.http ? opts.http.requestTimeout : undefined
    const httpsRequestTimeout = opts.https && typeof opts.https === 'object' ? opts.https.requestTimeout : undefined
    opts.requestTimeout = httpRequestTimeout ?? httpsRequestTimeout ?? 300000
  }

  if (!validate(opts)) {
    const error = new FST_ERR_INIT_OPTS_INVALID(JSON.stringify(validate.errors.map(e => e.message)))
    error.errors = validate.errors
    throw error
  }

  return deepFreezeObject(opts)
}

function deepFreezeObject (object) {
  const properties = Object.getOwnPropertyNames(object)

  for (const name of properties) {
    const value = object[name]

    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
      continue
    }

    object[name] = value && typeof value === 'object' ? deepFreezeObject(value) : value
  }

  return Object.freeze(object)
}

module.exports = validateInitialConfig
module.exports.defaultInitOptions = validate.defaultInitOptions
module.exports.utils = { deepFreezeObject }
