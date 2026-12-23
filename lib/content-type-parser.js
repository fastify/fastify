'use strict'

const { AsyncResource } = require('node:async_hooks')
const { FifoMap: Fifo } = require('toad-cache')
const { parse: secureJsonParse } = require('secure-json-parse')
const ContentType = require('./content-type')
const {
  kDefaultJsonParse,
  kContentTypeParser,
  kBodyLimit,
  kRequestPayloadStream,
  kState,
  kTestInternals,
  kReplyIsError,
  kRouteContext
} = require('./symbols')

const {
  FST_ERR_CTP_INVALID_TYPE,
  FST_ERR_CTP_EMPTY_TYPE,
  FST_ERR_CTP_ALREADY_PRESENT,
  FST_ERR_CTP_INVALID_HANDLER,
  FST_ERR_CTP_INVALID_PARSE_TYPE,
  FST_ERR_CTP_BODY_TOO_LARGE,
  FST_ERR_CTP_INVALID_MEDIA_TYPE,
  FST_ERR_CTP_INVALID_CONTENT_LENGTH,
  FST_ERR_CTP_EMPTY_JSON_BODY,
  FST_ERR_CTP_INSTANCE_ALREADY_STARTED,
  FST_ERR_CTP_INVALID_JSON_BODY
} = require('./errors')
const { FSTSEC001 } = require('./warnings')

function ContentTypeParser (bodyLimit, onProtoPoisoning, onConstructorPoisoning) {
  this[kDefaultJsonParse] = getDefaultJsonParser(onProtoPoisoning, onConstructorPoisoning)
  // using a map instead of a plain object to avoid prototype hijack attacks
  this.customParsers = new Map()
  this.customParsers.set('application/json', new Parser(true, false, bodyLimit, this[kDefaultJsonParse]))
  this.customParsers.set('text/plain', new Parser(true, false, bodyLimit, defaultPlainTextParser))
  this.parserList = ['application/json', 'text/plain']
  this.parserRegExpList = []
  this.cache = new Fifo(100)
}

ContentTypeParser.prototype.add = function (contentType, opts, parserFn) {
  const contentTypeIsString = typeof contentType === 'string'

  if (contentTypeIsString) {
    contentType = contentType.trim().toLowerCase()
    if (contentType.length === 0) throw new FST_ERR_CTP_EMPTY_TYPE()
  } else if (!(contentType instanceof RegExp)) {
    throw new FST_ERR_CTP_INVALID_TYPE()
  }

  if (typeof parserFn !== 'function') {
    throw new FST_ERR_CTP_INVALID_HANDLER()
  }

  if (this.existingParser(contentType)) {
    throw new FST_ERR_CTP_ALREADY_PRESENT(contentType)
  }

  if (opts.parseAs !== undefined) {
    if (opts.parseAs !== 'string' && opts.parseAs !== 'buffer') {
      throw new FST_ERR_CTP_INVALID_PARSE_TYPE(opts.parseAs)
    }
  }

  const parser = new Parser(
    opts.parseAs === 'string',
    opts.parseAs === 'buffer',
    opts.bodyLimit,
    parserFn
  )

  if (contentType === '*') {
    this.customParsers.set('', parser)
  } else {
    if (contentTypeIsString) {
      const ct = new ContentType(contentType)
      if (ct.isValid === false) {
        throw new FST_ERR_CTP_INVALID_TYPE()
      }
      const normalizedContentType = ct.toString()
      this.parserList.unshift(normalizedContentType)
      this.customParsers.set(normalizedContentType, parser)
    } else {
      validateRegExp(contentType)
      this.parserRegExpList.unshift(contentType)
      this.customParsers.set(contentType.toString(), parser)
    }
  }
}

ContentTypeParser.prototype.hasParser = function (contentType) {
  if (typeof contentType === 'string') {
    contentType = new ContentType(contentType).toString()
  } else {
    if (!(contentType instanceof RegExp)) throw new FST_ERR_CTP_INVALID_TYPE()
    contentType = contentType.toString()
  }

  return this.customParsers.has(contentType)
}

ContentTypeParser.prototype.existingParser = function (contentType) {
  if (typeof contentType === 'string') {
    const ct = new ContentType(contentType).toString()
    if (contentType === 'application/json' && this.customParsers.has(contentType)) {
      return this.customParsers.get(ct).fn !== this[kDefaultJsonParse]
    }
    if (contentType === 'text/plain' && this.customParsers.has(contentType)) {
      return this.customParsers.get(ct).fn !== defaultPlainTextParser
    }
  }

  return this.hasParser(contentType)
}

ContentTypeParser.prototype.getParser = function (contentType) {
  if (typeof contentType === 'string') {
    const cached = this.cache.get(contentType)
    if (cached !== undefined) return cached
    contentType = new ContentType(contentType)
  }
  const ct = contentType.toString()

  let parser = this.cache.get(ct)
  if (parser !== undefined) return parser
  parser = this.customParsers.get(ct)
  if (parser !== undefined) {
    this.cache.set(ct, parser)
    return parser
  }

  // We have conflicting desires across our test suite. In some cases, we
  // expect to get a parser by just passing the media-type. In others, we expect
  // to get a parser registered under the media-type while also providing
  // parameters. And in yet others, we expect to register a parser under the
  // media-type and have it apply to any request with a header that starts
  // with that type.
  parser = this.customParsers.get(contentType.mediaType)
  if (parser !== undefined) {
    this.cache.set(ct, parser)
    return parser
  }

  for (let j = 0; j !== this.parserRegExpList.length; ++j) {
    const parserRegExp = this.parserRegExpList[j]
    // A parser registered with a `g`/`y` flagged RegExp keeps a mutable
    // lastIndex between calls, so a plain `.test()` would skip part of the
    // next content type and match inconsistently. Reset it before testing.
    parserRegExp.lastIndex = 0
    if (parserRegExp.test(ct)) {
      parser = this.customParsers.get(parserRegExp.toString())
      this.cache.set(ct, parser)
      return parser
    }
  }

  return this.customParsers.get('')
}

ContentTypeParser.prototype.removeAll = function () {
  this.customParsers = new Map()
  this.parserRegExpList = []
  this.parserList = []
  this.cache = new Fifo(100)
}

ContentTypeParser.prototype.remove = function (contentType) {
  let parsers

  if (typeof contentType === 'string') {
    contentType = new ContentType(contentType).toString()
    parsers = this.parserList
  } else {
    if (!(contentType instanceof RegExp)) throw new FST_ERR_CTP_INVALID_TYPE()
    contentType = contentType.toString()
    parsers = this.parserRegExpList
  }

  const removed = this.customParsers.delete(contentType)
  const idx = parsers.findIndex(ct => ct.toString() === contentType)

  if (idx > -1) {
    parsers.splice(idx, 1)
  }

  return removed || idx > -1
}

ContentTypeParser.prototype.run = function (contentType, handler, request, reply) {
  const parser = this.getParser(contentType)

  if (parser === undefined) {
    if (request.is404 === true) {
      handler(request, reply)
      return
    }

    reply[kReplyIsError] = true
    reply.send(new FST_ERR_CTP_INVALID_MEDIA_TYPE())
    return
  }

  const resource = new AsyncResource('content-type-parser:run', request)

  // Preserve the request's async context without the per-request function
  // properties and wrappers created by AsyncResource.bind().
  function done (error, body) {
    resource.runInAsyncScope(onDone, undefined, error, body)
  }

  if (parser.asString === true || parser.asBuffer === true) {
    rawBody(
      request,
      reply,
      reply[kRouteContext]._parserOptions,
      parser,
      done
    )
    return
  }

  let result
  try {
    result = parser.fn(request, request[kRequestPayloadStream], done)
  } catch (error) {
    done(error, undefined)
    return
  }
  if (result && typeof result.then === 'function') {
    result.then(body => { done(null, body) }, done)
  }

  function onDone (error, body) {
    resource.emitDestroy()
    if (error != null) {
      // We must close the connection as the client may
      // send more data
      reply.header('connection', 'close')
      reply[kReplyIsError] = true
      reply.send(error)
      return
    }
    request.body = body
    handler(request, reply)
  }
}

// The body reader must keep every received chunk until the body ends. A client
// using chunked transfer encoding controls the chunk boundaries and can send a
// body one byte per chunk, which makes the reader retain one Buffer per byte.
// Because requestTimeout/connectionTimeout default to 0, a client can hold those
// buffers forever, so a body that stays under the byte limit can still exhaust
// heap (GHSA-5jx6-q7gq-p2vm). We coalesce the collected chunks into a single
// Buffer as they pile up so that the memory retained by a pending body scales
// with its size rather than its number of chunks. Incoming data events are
// typically dozens of KiB, so this only kicks in for pathological (many-tiny-
// chunk) streams; even when it does, the coalesced body is byte-for-byte the
// same, so the only cost is one extra copy. Streams made of large chunks are
// left alone because their per-Buffer overhead is already negligible:
// coalescing them would only add a copy.
const RAW_BODY_MAX_CHUNKS = 256
// Only coalesce a batch whose average chunk size is small. Under the default
// bodyLimit a body reaching this many chunks necessarily has an average chunk
// size well below this, so the guard never skips a body that would otherwise
// amplify memory; it only avoids the extra copy for large-chunk streams.
const RAW_BODY_MAX_AVG_CHUNK_SIZE = 16 * 1024

// Normalizes a body stream failure into an error the error handler can send.
// The stream may fail with a non-error value, a frozen error, an error with a
// read-only `statusCode`, or an error whose `statusCode` getter throws;
// reading or writing `statusCode` on those must not throw inside the stream's
// `emit`, which would crash the process and leave the request unanswered.
function toBodyStreamError (err) {
  if (err != null && (typeof err === 'object' || typeof err === 'function')) {
    try {
      if (typeof err.statusCode === 'number' && err.statusCode >= 400) {
        return err
      }
      err.statusCode = 400
      return err
    } catch {
      // Fall through and wrap the failure in a fresh error.
    }
  }

  let message
  try {
    message = err instanceof Error
      ? err.message
      : typeof err === 'string' && err !== ''
        ? err
        : undefined
  } catch {
    message = undefined
  }

  let code
  try {
    code = err != null && (typeof err === 'object' || typeof err === 'function')
      ? err.code
      : undefined
  } catch {
    code = undefined
  }

  const wrapped = new Error(message || 'Request body stream error')
  wrapped.statusCode = 400
  if (code !== undefined) {
    wrapped.code = code
  }
  if (err !== undefined) {
    wrapped.cause = err
  }
  return wrapped
}

function rawBody (request, reply, options, parser, done) {
  const asString = parser.asString === true
  const limit = options.limit === null ? parser.bodyLimit : options.limit
  const contentLength = Number(request.headers['content-length'])

  if (contentLength > limit) {
    done(new FST_ERR_CTP_BODY_TOO_LARGE(), undefined)
    return
  }

  let receivedLength = 0
  // Buffers that have already been coalesced; they are large enough that the
  // per-Buffer overhead is negligible, so they are never coalesced again.
  const mergedChunks = []
  // The batch of chunks received since the last coalesce.
  const chunks = []
  // Byte length of the current `chunks` batch, kept to avoid rescanning it.
  let batchLength = 0
  const payload = request[kRequestPayloadStream] || request.raw

  // Always read raw Buffers and decode once at the end: setEncoding() would
  // allocate a StringDecoder per request and force a Buffer.byteLength()
  // rescan of every decoded chunk just to enforce the byte limit.

  let finished = false

  payload.on('data', onData)
  payload.on('end', onEnd)
  payload.on('error', onError)
  payload.on('close', onClose)
  payload.resume()

  function cleanup () {
    payload.removeListener('data', onData)
    payload.removeListener('end', onEnd)
    payload.removeListener('error', onError)
    payload.removeListener('close', onClose)
  }

  function onError (err) {
    if (finished) {
      return
    }
    finished = true
    cleanup()
    done(toBodyStreamError(err), undefined)
  }

  function onClose () {
    if (finished) {
      return
    }
    // The stream closed before it ended, for example a preParsing stream
    // destroyed without an error. Without this the request would hang.
    finished = true
    cleanup()
    const err = new Error('Request body stream closed before the end of the body')
    err.statusCode = 400
    err.code = 'ERR_STREAM_PREMATURE_CLOSE'
    done(err, undefined)
  }

  function onData (chunk) {
    // A custom preParsing stream may still emit strings
    if (typeof chunk === 'string') {
      chunk = Buffer.from(chunk)
    }
    receivedLength += chunk.length
    const { receivedEncodedLength = 0 } = payload
    // The resulting body length must not exceed bodyLimit (see "zip bomb").
    // The case when encoded length is larger than received length is rather theoretical,
    // unless the stream returned by preParsing hook is broken and reports wrong value.
    if (receivedLength > limit || receivedEncodedLength > limit) {
      finished = true
      cleanup()
      done(new FST_ERR_CTP_BODY_TOO_LARGE(), undefined)
      return
    }

    chunks.push(chunk)
    batchLength += chunk.length

    // Coalesce a pile of tiny buffers into one Buffer so a pending body's memory
    // stays proportional to its size and not to its chunk count.
    if (chunks.length >= RAW_BODY_MAX_CHUNKS && batchLength / chunks.length < RAW_BODY_MAX_AVG_CHUNK_SIZE) {
      mergedChunks.push(Buffer.concat(chunks, batchLength))
      chunks.length = 0
      batchLength = 0
    }
  }

  function collectChunks () {
    return mergedChunks.length === 0
      ? chunks
      : mergedChunks.concat(chunks)
  }

  function onEnd () {
    if (finished) {
      return
    }
    finished = true
    cleanup()

    if (!Number.isNaN(contentLength) && (payload.receivedEncodedLength || receivedLength) !== contentLength) {
      done(new FST_ERR_CTP_INVALID_CONTENT_LENGTH(), undefined)
      return
    }

    let body
    if (asString) {
      // Decoding the whole body at once also keeps multi-byte characters
      // split across chunks intact
      if (chunks.length === 1 && mergedChunks.length === 0) {
        body = chunks[0].toString('utf8')
      } else if (chunks.length === 0 && mergedChunks.length === 1) {
        body = mergedChunks[0].toString('utf8')
      } else {
        body = Buffer.concat(collectChunks(), receivedLength).toString('utf8')
      }
    } else {
      // Always copy so the parser never receives a view over the shared
      // socket read buffer
      body = Buffer.concat(collectChunks(), receivedLength)
    }

    let result
    try {
      result = parser.fn(request, body, done)
    } catch (error) {
      done(error, undefined)
      return
    }
    if (result && typeof result.then === 'function') {
      result.then(body => { done(null, body) }, done)
    }
  }
}

function getDefaultJsonParser (onProtoPoisoning, onConstructorPoisoning) {
  const parseOptions = { protoAction: onProtoPoisoning, constructorAction: onConstructorPoisoning }

  return defaultJsonParser

  function defaultJsonParser (req, body, done) {
    if (body.length === 0) {
      done(new FST_ERR_CTP_EMPTY_JSON_BODY(), undefined)
      return
    }
    try {
      done(null, secureJsonParse(body, parseOptions))
    } catch {
      done(new FST_ERR_CTP_INVALID_JSON_BODY(), undefined)
    }
  }
}

function defaultPlainTextParser (req, body, done) {
  done(null, body)
}

function Parser (asString, asBuffer, bodyLimit, fn) {
  this.asString = asString
  this.asBuffer = asBuffer
  this.bodyLimit = bodyLimit
  this.fn = fn
}

function buildContentTypeParser (c) {
  const contentTypeParser = new ContentTypeParser()
  contentTypeParser[kDefaultJsonParse] = c[kDefaultJsonParse]
  contentTypeParser.customParsers = new Map(c.customParsers.entries())
  contentTypeParser.parserList = c.parserList.slice()
  contentTypeParser.parserRegExpList = c.parserRegExpList.slice()
  return contentTypeParser
}

function addContentTypeParser (contentType, opts, parser) {
  if (this[kState].started) {
    throw new FST_ERR_CTP_INSTANCE_ALREADY_STARTED('addContentTypeParser')
  }

  if (typeof opts === 'function') {
    parser = opts
    opts = {}
  }

  if (!opts) opts = {}
  if (!opts.bodyLimit) opts.bodyLimit = this[kBodyLimit]

  if (Array.isArray(contentType)) {
    contentType.forEach((type) => this[kContentTypeParser].add(type, opts, parser))
  } else {
    this[kContentTypeParser].add(contentType, opts, parser)
  }

  return this
}

function hasContentTypeParser (contentType) {
  return this[kContentTypeParser].hasParser(contentType)
}

function removeContentTypeParser (contentType) {
  if (this[kState].started) {
    throw new FST_ERR_CTP_INSTANCE_ALREADY_STARTED('removeContentTypeParser')
  }

  if (Array.isArray(contentType)) {
    for (const type of contentType) {
      this[kContentTypeParser].remove(type)
    }
  } else {
    this[kContentTypeParser].remove(contentType)
  }
}

function removeAllContentTypeParsers () {
  if (this[kState].started) {
    throw new FST_ERR_CTP_INSTANCE_ALREADY_STARTED('removeAllContentTypeParsers')
  }

  this[kContentTypeParser].removeAll()
}

function validateRegExp (regexp) {
  // RegExp should either start with ^ or include ;?
  // It can ensure the user is properly detect the essence
  // MIME types.
  if (regexp.source[0] !== '^' && regexp.source.includes(';?') === false) {
    FSTSEC001(regexp.source)
  }
}

module.exports = ContentTypeParser
module.exports.helpers = {
  buildContentTypeParser,
  addContentTypeParser,
  hasContentTypeParser,
  removeContentTypeParser,
  removeAllContentTypeParsers
}
module.exports.defaultParsers = {
  getDefaultJsonParser,
  defaultTextParser: defaultPlainTextParser
}
module.exports[kTestInternals] = { rawBody }
