import Ajv, { ErrorObject as AjvErrorObject } from 'ajv'
import * as http from 'node:http'
import * as http2 from 'node:http2'
import * as https from 'node:https'
import { Socket } from 'node:net'
import pino from 'pino'
import { expect } from 'tstyche'
import fastify, {
  ConnectionError,
  FastifyBaseLogger,
  FastifyError,
  FastifyErrorCodes,
  FastifyInstance,
  FastifyPluginAsync,
  FastifyPluginCallback,
  FastifyParsedContentType,
  InjectOptions,
  LightMyRequestCallback,
  LightMyRequestChain,
  LightMyRequestResponse,
  RawRequestDefaultExpression,
  RouteGenericInterface,
  SafePromiseLike
} from '../../fastify.js'
import { Bindings, ChildLoggerOptions } from '../../types/logger.js'

// FastifyInstance
// http server
expect(fastify()).type.not.toBeAssignableTo<
  FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse> &
  Promise<FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse>>
>()
expect(fastify()).type.toBeAssignableTo<
  FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse> &
  PromiseLike<FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse>>
>()
expect(fastify()).type.toBe<
  FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse> &
  SafePromiseLike<FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse>>
>()
expect(fastify({})).type.toBe<
  FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse> &
  SafePromiseLike<FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse>>
>()
expect(fastify({ http: {} })).type.toBe<
  FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse> &
  SafePromiseLike<FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse>>
>()
// https server
expect(fastify({ https: {} })).type.toBe<
  FastifyInstance<https.Server, http.IncomingMessage, http.ServerResponse> &
  SafePromiseLike<FastifyInstance<https.Server, http.IncomingMessage, http.ServerResponse>>
>()
expect(fastify({ https: null })).type.toBe<
  FastifyInstance<https.Server, http.IncomingMessage, http.ServerResponse> &
  SafePromiseLike<FastifyInstance<https.Server, http.IncomingMessage, http.ServerResponse>>
>()
// http2 server
expect(fastify({ http2: true, http2SessionTimeout: 1000 })).type.toBe<
  FastifyInstance<http2.Http2Server, http2.Http2ServerRequest, http2.Http2ServerResponse> &
  SafePromiseLike<FastifyInstance<http2.Http2Server, http2.Http2ServerRequest, http2.Http2ServerResponse>>
>()
expect(fastify({ http2: true, https: {}, http2SessionTimeout: 1000 })).type.toBe<
  FastifyInstance<http2.Http2SecureServer, http2.Http2ServerRequest, http2.Http2ServerResponse> &
  SafePromiseLike<FastifyInstance<http2.Http2SecureServer, http2.Http2ServerRequest, http2.Http2ServerResponse>>
>()
expect(fastify({ http2: true, https: {} }).inject()).type.toBe<LightMyRequestChain>()
expect(fastify({ schemaController: {} })).type.toBe<
  FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse> &
  SafePromiseLike<FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse>>
>()

expect(fastify({ http2: false })).type.toBe<
  FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse> &
  SafePromiseLike<FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse>>
>()

expect(fastify({ https: {}, http2: false })).type.toBe<
  FastifyInstance<https.Server, http.IncomingMessage, http.ServerResponse> &
  SafePromiseLike<FastifyInstance<https.Server, http.IncomingMessage, http.ServerResponse>>
>()

expect(
  fastify({
    schemaController: {
      compilersFactory: {}
    }
  })
).type.toBe<
  FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse> &
  SafePromiseLike<FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse>>
>()

// @ts-expect-error  Type 'false' is not assignable to type 'true'.
fastify<http2.Http2Server>({ http2: false })
// @ts-expect-error  Type 'false' is not assignable to type 'true'.
fastify<http2.Http2SecureServer>({ http2: false })
fastify({
  schemaController: {
    // @ts-expect-error  No overload matches this call.
    bucket: () => ({})
  }
})

// light-my-request
expect<InjectOptions>().type.toBeAssignableFrom({ query: '' })
fastify({ http2: true, https: {} }).inject().then((resp) => {
  expect(resp).type.toBe<LightMyRequestResponse>()
})
const lightMyRequestCallback: LightMyRequestCallback = (
  err: Error | undefined,
  response: LightMyRequestResponse | undefined
) => {
  if (err) throw err
}
fastify({ http2: true, https: {} }).inject({}, lightMyRequestCallback)

// server options
expect(fastify({ http2: true })).type.toBeAssignableTo<
  FastifyInstance<http2.Http2Server, http2.Http2ServerRequest, http2.Http2ServerResponse>
>()
expect(fastify({ ignoreTrailingSlash: true })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ ignoreDuplicateSlashes: true })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ connectionTimeout: 1000 })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ forceCloseConnections: true })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ keepAliveTimeout: 1000 })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ pluginTimeout: 1000 })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ bodyLimit: 100 })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ handlerTimeout: 5000 })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ maxParamLength: 100 })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ onProtoPoisoning: 'error' })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ onConstructorPoisoning: 'error' })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ schemaController: { serializerOptions: { rounding: 'ceil' } } })).type.toBeAssignableTo<FastifyInstance>()
expect(
  fastify({ schemaController: { serializerOptions: { ajv: { missingRefs: 'ignore' } } } })
).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ schemaController: { serializerOptions: { schema: {} } } })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ schemaController: { serializerOptions: { otherProp: {} } } })).type.toBeAssignableTo<FastifyInstance>()
// @ts-expect-error  No overload matches this call.
fastify({ serializerOpts: { rounding: 'ceil' } })
expect(fastify({ logger: true })).type.toBeAssignableTo<
  FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse, FastifyBaseLogger>
>()
expect(fastify({ logger: true })).type.toBeAssignableTo<
  FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse, FastifyBaseLogger>
>()
expect(fastify({
  logger: {
    level: 'info',
    genReqId: () => 'request-id',
    serializers: {
      req: () => {
        return {
          method: 'GET',
          url: '/',
          version: '1.0.0',
          host: 'localhost',
          remoteAddress: '127.0.0.1',
          remotePort: 3000
        }
      },
      res: () => {
        return {
          statusCode: 200
        }
      },
      err: () => {
        return {
          type: 'Error',
          message: 'foo',
          stack: ''
        }
      }
    }
  }
})).type.toBeAssignableTo<FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse, FastifyBaseLogger>>()
const customLogger = {
  level: 'info',
  info: () => { },
  warn: () => { },
  error: () => { },
  fatal: () => { },
  trace: () => { },
  debug: () => { },
  child: () => customLogger
}
const pinoLogger = pino()
const pinoLoggerServer: FastifyInstance = fastify({ loggerInstance: pinoLogger })

expect(pinoLoggerServer).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ logger: customLogger })).type.toBeAssignableTo<
  FastifyInstance<http.Server, http.IncomingMessage, http.ServerResponse, FastifyBaseLogger>
>()
expect(fastify({ serverFactory: () => http.createServer() })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ routerOptions: { caseSensitive: true } })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ requestIdHeader: 'request-id' })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ requestIdHeader: false })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({
  genReqId: (req) => {
    expect(req).type.toBe<RawRequestDefaultExpression>()
    return 'foo'
  }
})).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ trustProxy: true })).type.toBeAssignableTo<FastifyInstance>()
// @ts-expect-error  No overload matches this call.
fastify({ trustProxy: 1 })
expect(fastify({ routerOptions: { querystringParser: () => ({ foo: 'bar' }) } })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ routerOptions: { querystringParser: () => ({ foo: { bar: 'fuzz' } }) } })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ routerOptions: { querystringParser: () => ({ foo: ['bar', 'fuzz'] }) } })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ routerOptions: { constraints: {} } })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({
  routerOptions: {
    constraints: {
      version: {
        name: 'version',
        storage: () => ({
          get: () => () => { },
          set: () => { },
          del: () => { },
          empty: () => { }
        }),
        validate () { },
        deriveConstraint: () => 'foo'
      },
      host: {
        name: 'host',
        storage: () => ({
          get: () => () => { },
          set: () => { },
          del: () => { },
          empty: () => { }
        }),
        validate () { },
        deriveConstraint: () => 'foo'
      },
      withObjectValue: {
        name: 'withObjectValue',
        storage: () => ({
          get: () => () => { },
          set: () => { },
          del: () => { },
          empty: () => { }
        }),
        validate () { },
        deriveConstraint: () => { }
      }
    }
  }
})).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ return503OnClosing: true })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({
  schemaController: {
    validatorOptions: {
      customOptions: {
        removeAdditional: 'all'
      },
      plugins: [(ajv: Ajv): Ajv => ajv]
    }
  }
})).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({
  schemaController: {
    validatorOptions: {
      plugins: [[(ajv: Ajv): Ajv => ajv, ['keyword1', 'keyword2']]]
    }
  }
})).type.toBeAssignableTo<FastifyInstance>()
fastify({
  schemaController: {
    validatorOptions: {
      customOptions: {
        removeAdditional: 'all'
      },
      plugins: [
        // @ts-expect-error  Type 'void' is not assignable to type 'Ajv'.
        () => { }
      ]
    }
  }
})
expect(fastify({
  schemaController: {
    validatorOptions: {
      onCreate: (ajvInstance) => {
        expect(ajvInstance).type.toBe<Ajv>()
        return ajvInstance
      }
    }
  }
})).type.toBeAssignableTo<FastifyInstance>()
// @ts-expect-error  No overload matches this call.
fastify({ ajv: { customOptions: { removeAdditional: 'all' } } })
expect(fastify({ frameworkErrors: () => { } })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({
  rewriteUrl: function (req) {
    this.log.debug('rewrite url')
    return req.url === '/hi' ? '/hello' : req.url!
  }
})).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({
  schemaErrorFormatter: (errors, dataVar) => {
    console.log(
      errors[0].keyword.toLowerCase(),
      errors[0].message?.toLowerCase(),
      errors[0].params,
      errors[0].instancePath.toLowerCase(),
      errors[0].schemaPath.toLowerCase()
    )
    return new Error()
  }
})).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({
  clientErrorHandler: (err, socket) => {
    expect(err).type.toBe<ConnectionError>()
    expect(socket).type.toBe<Socket>()
  }
})).type.toBeAssignableTo<FastifyInstance>()

expect(fastify({
  childLoggerFactory: function (
    this,
    logger,
    bindings,
    opts,
    req
  ) {
    expect(logger).type.toBe<FastifyBaseLogger>()
    expect(bindings).type.toBe<Bindings>()
    expect(opts).type.toBe<ChildLoggerOptions>()
    expect(req).type.toBe<RawRequestDefaultExpression>()
    expect(this).type.toBeAssignableTo<FastifyInstance>()
    return logger.child(bindings, opts)
  }
})).type.toBeAssignableTo<FastifyInstance>()

// Thenable
expect(fastify({ return503OnClosing: true })).type.toBeAssignableTo<PromiseLike<FastifyInstance>>()
fastify().then(fastifyInstance => expect(fastifyInstance).type.toBeAssignableTo<FastifyInstance>())

expect<FastifyPluginAsync>().type.toBeAssignableFrom(async () => { })
expect<FastifyPluginCallback>().type.toBeAssignableFrom(() => { })

const ajvErrorObject: AjvErrorObject = {
  keyword: '',
  instancePath: '',
  schemaPath: '',
  params: {},
  message: ''
}
expect<AjvErrorObject>().type.not.toBeAssignableFrom({
  keyword: '',
  instancePath: '',
  schemaPath: '',
  params: '',
  message: ''
})

expect<FastifyError['validation']>().type.toBeAssignableFrom([ajvErrorObject])
expect<FastifyError['validationContext']>().type.toBeAssignableFrom('body')
expect<FastifyError['validationContext']>().type.toBeAssignableFrom('headers')
expect<FastifyError['validationContext']>().type.toBeAssignableFrom('params')
expect<FastifyError['validationContext']>().type.toBeAssignableFrom('querystring')

expect<RouteGenericInterface['Body']>().type.toBe<unknown>()
expect<RouteGenericInterface['Headers']>().type.toBe<unknown>()
expect<RouteGenericInterface['Params']>().type.toBe<unknown>()
expect<RouteGenericInterface['Querystring']>().type.toBe<unknown>()
expect<RouteGenericInterface['Reply']>().type.toBe<unknown>()

// ErrorCodes
expect(fastify.errorCodes).type.toBe<FastifyErrorCodes>()

fastify({ routerOptions: { allowUnsafeRegex: true } })
fastify({ routerOptions: { allowUnsafeRegex: false } })
expect(fastify).type.not.toBeCallableWith({ routerOptions: { allowUnsafeRegex: 'invalid' } })

fastify({ routerOptions: { compile: true } })
fastify({ routerOptions: { compile: false } })
expect(fastify).type.not.toBeCallableWith({ routerOptions: { compile: 'invalid' } })

class CustomParsedContentType implements FastifyParsedContentType {
  readonly isEmpty = false
  readonly isValid = true
  readonly mediaType = 'application/custom'
  readonly type = 'application'
  readonly subtype = 'custom'
  readonly parameters = new Map<string, string>()

  toString () {
    return this.mediaType
  }
}

fastify({
  contentTypeHeaderParserFactory: defaultParser => headerValue => {
    return headerValue === 'application/custom'
      ? new CustomParsedContentType()
      : defaultParser(headerValue)
  }
})
expect(fastify).type.not.toBeCallableWith({ contentTypeHeaderParserFactory: 'invalid' })
expect(fastify).type.not.toBeCallableWith({ contentTypeHeaderParserFactory: () => 'invalid' })

expect(fastify({ allowErrorHandlerOverride: true })).type.toBeAssignableTo<FastifyInstance>()
expect(fastify({ allowErrorHandlerOverride: false })).type.toBeAssignableTo<FastifyInstance>()
