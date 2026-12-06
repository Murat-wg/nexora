'use strict'

/*
 * C++ TCP katmanı ve HTTP/TCP aktarımı testleri.
 *
 * Varsayılan olarak native eklenti varsa onu, yoksa Node.js `net` yedeğini
 * kullanır. Test sonunda aynı paket `NEXORA_TCP_BACKEND=js` ile alt süreçte
 * yeniden koşulur; böylece iki arka uç da doğrulanır.
 */

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const http = require('node:http')
const crypto = require('node:crypto')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')

const tcp = require('../src/main/tcp')
const { createTcpRequestFactory, isTcpEligible } = require('../src/main/tcp-http')
const { SegmentedDownload, probeRange } = require('../src/main/segmented-download')
const { sha256File } = require('../src/main/download-utils')

let passed = 0
async function check(name, fn) {
  try {
    await fn()
    passed++
    console.log(`  ok  ${name}`)
  } catch (error) {
    console.error(`  FAIL ${name}: ${error.message}`)
    process.exitCode = 1
  }
}

function listen(server, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, host, () => {
      server.removeListener('error', reject)
      resolve(server.address().port)
    })
  })
}

function closeServer(server) {
  return new Promise((resolve) => {
    try { server.close(() => resolve()) } catch { resolve() }
  })
}

function requestBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    request.on('response', (response) => {
      response.on('data', (chunk) => chunks.push(chunk))
      response.once('end', () => resolve({ statusCode: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }))
      response.once('error', reject)
      response.once('aborted', () => reject(new Error('yanıt iptal edildi')))
    })
    request.once('error', reject)
    request.end()
  })
}

async function echoRoundTrip() {
  const server = tcp.createServer()
  server.on('connection', (connection) => {
    connection.on('data', (chunk) => connection.send(Buffer.concat([Buffer.from('echo:'), chunk])))
    connection.on('error', () => {})
  })
  const address = await server.listen(0, '127.0.0.1')

  const replies = []
  await new Promise((resolve, reject) => {
    const client = tcp.connect(address.address, address.port, { timeout: 5000 })
    client.on('connect', () => client.send('merhaba'))
    client.on('data', (chunk) => {
      replies.push(chunk)
      client.close()
    })
    client.on('error', reject)
    client.on('close', resolve)
    setTimeout(() => reject(new Error('echo zaman aşımı')), 5000).unref()
  })
  server.close()
  assert.equal(Buffer.concat(replies).toString(), 'echo:merhaba')
}

async function main() {
  console.log('TCP/IP C++ ↔ JavaScript katmanı')

  await check('native arka uç veya güvenli JS yedeği bildiriliyor', () => {
    const status = tcp.status()
    assert.ok(status.backend === 'cpp' || status.backend === 'js')
    assert.equal(typeof status.native, 'boolean')
    assert.equal(typeof status.fallback, 'boolean')
    if (process.env.NEXORA_TCP_BACKEND === 'js') assert.equal(status.backend, 'js')
  })

  await check('isTcpEligible yalnızca düz HTTP adreslerini kabul ediyor', () => {
    assert.equal(isTcpEligible('http://127.0.0.1:8080/dosya.bin'), true)
    assert.equal(isTcpEligible('https://ornek.test/dosya.bin'), false)
    assert.equal(isTcpEligible('file:///C:/dosya.bin'), false)
    assert.equal(isTcpEligible('bozuk'), false)
  })

  await check('TCP sunucu ve istemci loopback üzerinde yankı yapıyor', async () => {
    await echoRoundTrip()
  })

  const payload = crypto.randomBytes(192 * 1024)
  const expectedHash = crypto.createHash('sha256').update(payload).digest('hex')

  const fixture = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (url.pathname === '/file') {
      response.setHeader('Accept-Ranges', 'bytes')
      response.setHeader('ETag', '"nexora-tcp-fixture"')
      const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range || '')
      if (match) {
        const start = Number(match[1])
        const end = Number(match[2])
        response.statusCode = 206
        response.setHeader('Content-Range', `bytes ${start}-${end}/${payload.length}`)
        response.setHeader('Content-Length', end - start + 1)
        response.end(payload.subarray(start, end + 1))
        return
      }
      response.setHeader('Content-Length', payload.length)
      response.end(payload)
      return
    }
    if (url.pathname === '/redirect') {
      response.statusCode = 302
      response.setHeader('Location', '/file')
      response.end()
      return
    }
    response.statusCode = 404
    response.end('yok')
  })
  const httpPort = await listen(fixture)
  const base = `http://127.0.0.1:${httpPort}`
  const factory = createTcpRequestFactory(tcp)

  await check('aralık isteği 206 ve Content-Range üretiyor', async () => {
    const request = factory({ method: 'GET', url: `${base}/file`, redirect: 'follow' })
    request.setHeader('Range', 'bytes=100-199')
    const result = await requestBody(request)
    assert.equal(result.statusCode, 206)
    assert.equal(result.headers['content-range'], `bytes 100-199/${payload.length}`)
    assert.equal(result.body.length, 100)
    assert.deepEqual(result.body, payload.subarray(100, 200))
  })

  await check('yönlendirme izleniyor ve tam gövde okunuyor', async () => {
    const request = factory({ method: 'GET', url: `${base}/redirect`, redirect: 'follow' })
    request.setHeader('Range', 'bytes=0-0')
    const result = await requestBody(request)
    assert.equal(result.statusCode, 206)
    assert.equal(result.headers['content-range'], `bytes 0-0/${payload.length}`)
  })

  await check('probeRange TCP aktarımında toplam boyutu buluyor', async () => {
    const probe = await probeRange(`${base}/file`, null, factory)
    assert.ok(probe)
    assert.equal(probe.supported, true)
    assert.equal(probe.total, payload.length)
    assert.equal(probe.etag, '"nexora-tcp-fixture"')
  })

  await check('chunked yanıt parçaları birleştiriliyor', async () => {
    const chunked = net.createServer((socket) => {
      socket.once('data', () => {
        socket.write('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n')
        socket.write('6\r\nhello \r\n')
        setTimeout(() => socket.write('5\r\nworld\r\n'), 15)
        setTimeout(() => socket.end('0\r\n\r\n'), 30)
      })
    })
    const port = await listen(chunked)
    const result = await requestBody(factory({ method: 'GET', url: `http://127.0.0.1:${port}/` }))
    await closeServer(chunked)
    assert.equal(result.statusCode, 200)
    assert.equal(result.body.toString(), 'hello world')
  })

  await check('SegmentedDownload TCP isteğiyle dört parçayı birleştiriyor', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nexora-tcp-'))
    const target = path.join(dir, 'parcali.bin')
    try {
      const engine = new SegmentedDownload({
        url: `${base}/file`,
        targetPath: target,
        total: payload.length,
        etag: '"nexora-tcp-fixture"',
        segments: 4,
        request: factory
      })
      const result = await engine.start()
      assert.equal(result.received, payload.length)
      assert.equal(result.total, payload.length)
      assert.equal(result.hash, expectedHash)
      assert.equal(await sha256File(target), expectedHash)
      assert.deepEqual(await fsp.readFile(target), payload)
    } finally {
      await fsp.rm(dir, { recursive: true, force: true })
    }
  })

  await check('HTTPS adresi TCP motorunda reddediliyor', async () => {
    const request = factory({ method: 'GET', url: 'https://example.test/dosya.bin' })
    await assert.rejects(requestBody(request), /yalnızca http/)
  })

  await check('soket kapatıldıktan sonra gönderim hata veriyor', async () => {
    const server = tcp.createServer()
    server.on('connection', (connection) => connection.close())
    const address = await server.listen(0, '127.0.0.1')
    await new Promise((resolve, reject) => {
      const client = tcp.connect(address.address, address.port, { timeout: 3000 })
      const timer = setTimeout(() => reject(new Error('kapanma zaman aşımı')), 3000)
      timer.unref()
      client.on('close', () => {
        clearTimeout(timer)
        try {
          assert.throws(() => client.send('geç'), /kapalı/)
          resolve()
        } catch (error) {
          reject(error)
        }
      })
      client.on('error', reject)
    })
    server.close()
  })

  assert.ok(httpPort > 0)
  await closeServer(fixture)
}

main().then(() => {
  if (process.env.NEXORA_TCP_ONLY !== 'js' && process.env.NEXORA_TCP_BACKEND !== 'js') {
    console.log('  ·  JS yedeği alt süreçte sınanıyor')
    const child = spawnSync(process.execPath, [__filename], {
      env: { ...process.env, NEXORA_TCP_BACKEND: 'js', NEXORA_TCP_ONLY: 'js' },
      encoding: 'utf8'
    })
    if (child.status !== 0) {
      console.error(child.stdout || '')
      console.error(child.stderr || '')
      process.exitCode = 1
    } else {
      passed++
      console.log('  ok  JS yedeği (net) aynı sözleşmeyi sağlıyor')
    }
  }
  console.log(process.exitCode ? '\nSONUÇ: FAIL' : `\nSONUÇ: PASS — ${passed} kontrol geçti`)
  process.exit(process.exitCode || 0)
})
