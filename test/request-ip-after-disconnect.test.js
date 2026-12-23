'use strict'

// Regression test for GHSA-H399-W254-6C58.
//
// request.ip / request.protocol (and, with address-based trustProxy, request.ips,
// request.host and the forwarded-host/proto trust checks) are read from the live
// socket. Once the client disconnects, the socket can no longer report its peer
// address, so those reads return undefined. An IP-denylist check that runs after an
// await then fails open and lets a banned client through.
//
// These tests send a full request and destroy the connection before the preHandler
// hook runs its IP check, then assert that the address is still reported correctly
// and the handler is not invoked for a banned client.

const { test } = require('node:test')
const net = require('node:net')
const http2 = require('node:http2')
const Fastify = require('..')

const BANNED = new Set(['127.0.0.1', '6.6.6.6'])

function listen (app) {
  return new Promise((resolve) => {
    app.listen({ port: 0, host: '127.0.0.1' }, (err) => {
      if (err) throw err
      resolve()
    })
  })
}

function close (app) {
  return new Promise((resolve) => app.close(resolve))
}

function wait (ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// Send a full HTTP/1.1 POST and then destroy the socket immediately after writing.
function sendThenDisconnectH1 (port, headers) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      const body = JSON.stringify({ amount: 1 })
      const lines = [
        'POST /transfer HTTP/1.1',
        `Host: 127.0.0.1:${port}`,
        'Content-Type: application/json',
        `Content-Length: ${Buffer.byteLength(body)}`
      ].concat(headers, ['', ''])
      socket.write(lines.join('\r\n'))
      socket.write(body)
      setTimeout(() => {
        socket.destroy()
        resolve()
      }, 10)
    })
    socket.on('error', () => {})
  })
}

// Send a full HTTP/2 POST and then destroy the stream immediately after writing.
function sendThenDisconnectH2 (port, extraHeaders) {
  return new Promise((resolve) => {
    const client = http2.connect(`http://127.0.0.1:${port}`)
    const body = JSON.stringify({ amount: 1 })
    const req = client.request(Object.assign({
      ':method': 'POST',
      ':path': '/transfer',
      'content-type': 'application/json'
    }, extraHeaders))
    req.on('error', () => {})
    req.end(body)
    setTimeout(() => {
      req.destroy()
      client.close()
      resolve()
    }, 10)
  })
}

// Send a full request and wait for the response (client stays connected).
function sendConnectedH1 (port, extraHeaders) {
  const body = JSON.stringify({ amount: 1 })
  return fetch(`http://127.0.0.1:${port}/transfer`, {
    method: 'POST',
    headers: extraHeaders,
    body
  })
}

function sendConnectedH2 (port, extraHeaders) {
  return new Promise((resolve, reject) => {
    const client = http2.connect(`http://127.0.0.1:${port}`)
    const body = JSON.stringify({ amount: 1 })
    const req = client.request(Object.assign({
      ':method': 'POST',
      ':path': '/transfer',
      'content-type': 'application/json'
    }, extraHeaders))
    let status
    req.on('response', (hdrs) => {
      status = hdrs[':status']
    })
    req.on('data', () => {})
    req.on('end', () => {
      client.destroy()
      resolve({ status })
    })
    req.on('error', (err) => {
      client.destroy()
      reject(err)
    })
    req.end(body)
  })
}

// Build an app whose preHandler blocks the banned addresses after an async step.
// The handler increments a counter only when it actually runs.
function buildApp (opts) {
  let handlerRuns = 0
  const app = Fastify(opts)

  app.addHook('preHandler', async (request, reply) => {
    await wait(50) // simulate a session / database lookup before the IP check
    if (BANNED.has(request.ip)) {
      return reply.code(403).send({ error: 'banned' })
    }
  })
  app.post('/transfer', async function () {
    handlerRuns++
    return { ok: true }
  })

  return { app, getHandlerRuns: () => handlerRuns }
}

async function runScenario (t, opts, sendConnected, disconnect, extraHeaders) {
  const { app, getHandlerRuns } = buildApp(opts)
  await listen(app)

  const port = app.server.address().port

  // Baseline: a banned client that stays connected must be refused.
  const connected = await sendConnected(port, extraHeaders)
  t.assert.strictEqual(connected.status, 403, 'connected banned client is refused')
  t.assert.strictEqual(getHandlerRuns(), 0, 'handler did not run for connected banned client')

  // A banned client that disconnects before the IP check must also be refused.
  await disconnect(port, extraHeaders)
  await wait(150)
  t.assert.strictEqual(getHandlerRuns(), 0, 'handler did not run for disconnected banned client')

  await close(app)
}

test('request.ip stays stable after disconnect (HTTP/1.1)', async t => {
  await runScenario(t, {}, sendConnectedH1, sendThenDisconnectH1, undefined)
})

test('request.ip stays stable after disconnect (HTTP/1.1 + trustProxy)', async t => {
  await runScenario(
    t,
    { trustProxy: '127.0.0.1' },
    sendConnectedH1,
    sendThenDisconnectH1,
    { 'x-forwarded-for': '6.6.6.6' }
  )
})

test('request.ip stays stable after disconnect (HTTP/2)', async t => {
  await runScenario(t, { http2: true }, sendConnectedH2, sendThenDisconnectH2, undefined)
})

test('request.ip stays stable after disconnect (HTTP/2 + trustProxy)', async t => {
  await runScenario(
    t,
    { http2: true, trustProxy: '127.0.0.1' },
    sendConnectedH2,
    sendThenDisconnectH2,
    { 'x-forwarded-for': '6.6.6.6' }
  )
})
