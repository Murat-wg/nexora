'use strict'

/*
 * Düz FTP istemcisi testleri.
 *
 * Tüm trafik 127.0.0.1 üzerindeki yerel fixture ile yapılır; dış ağ gerekmez.
 * Testler hem C++ TCP eklentisiyle hem de `NEXORA_TCP_BACKEND=js` yedeğiyle
 * çalıştırılır.
 */

const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')

const tcp = require('../src/main/tcp')
const { createFtpRequestFactory, isFtpEligible, parseFtpUrl } = require('../src/main/ftp')
const { SegmentedDownload, probeRange } = require('../src/main/segmented-download')
const { FtpStreamDownload } = require('../src/main/ftp-download')
const { sha256File } = require('../src/main/download-utils')
const { startFtpServer } = require('./ftp-fixture')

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

function requestBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    request.on('response', (response) => {
      response.on('data', (chunk) => chunks.push(chunk))
      response.once('end', () => resolve({
        statusCode: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks)
      }))
      response.once('error', reject)
      response.once('aborted', () => reject(new Error('yanıt iptal edildi')))
    })
    request.once('error', reject)
    request.end()
  })
}

async function streamBody(factory, url, total = 0) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nexora-ftp-stream-'))
  const target = path.join(dir, 'akis.bin')
  try {
    const engine = new FtpStreamDownload({
      url,
      targetPath: target,
      total,
      request: factory
    })
    const result = await engine.start()
    return { ...result, body: await fsp.readFile(target) }
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
  }
}

async function main() {
  console.log('FTP istemcisi')

  await check('parseFtpUrl kullanıcı, parola, port ve dosya adını çözüyor', () => {
    const parsed = parseFtpUrl('ftp://kullanici:parola@127.0.0.1:2121/dizin/dosya%20adi.bin')
    assert.ok(parsed)
    assert.equal(parsed.host, '127.0.0.1')
    assert.equal(parsed.port, 2121)
    assert.equal(parsed.user, 'kullanici')
    assert.equal(parsed.password, 'parola')
    assert.equal(parsed.path, '/dizin/dosya adi.bin')
    assert.equal(parsed.filename, 'dosya adi.bin')
    assert.equal(parsed.directory, false)
    assert.equal(parsed.tls, 'none')
    assert.equal(parseFtpUrl('ftpes://127.0.0.1/dosya.bin').tls, 'explicit')
    const implicit = parseFtpUrl('ftps://127.0.0.1/dosya.bin')
    assert.equal(implicit.tls, 'implicit')
    assert.equal(implicit.port, 990)
  })

  await check('parseFtpUrl anonim ve geçersiz adresleri ayırıyor', () => {
    const anon = parseFtpUrl('ftp://127.0.0.1/dosya.bin')
    assert.equal(anon.user, 'anonymous')
    assert.equal(anon.anonymous, true)
    assert.equal(parseFtpUrl('ftp://127.0.0.1/').directory, true)
    assert.equal(parseFtpUrl('ftp://127.0.0.1/dizin/').directory, true)
    assert.equal(parseFtpUrl('http://127.0.0.1/dosya.bin'), null)
    assert.equal(parseFtpUrl('ftp://127.0.0.1/%0D%0AUSER%20x'), null)
  })

  await check('isFtpEligible ftp, ftps ve ftpes şemalarını kabul ediyor', () => {
    assert.equal(isFtpEligible('ftp://127.0.0.1/dosya.bin'), true)
    assert.equal(isFtpEligible('ftps://127.0.0.1/dosya.bin'), true)
    assert.equal(isFtpEligible('ftpes://127.0.0.1/dosya.bin'), true)
    assert.equal(isFtpEligible('http://127.0.0.1/dosya.bin'), false)
    assert.equal(isFtpEligible('bozuk'), false)
  })

  const payload = crypto.randomBytes(160 * 1024 + 37)
  const expectedHash = crypto.createHash('sha256').update(payload).digest('hex')
  const fixture = await startFtpServer({ payload, filePath: '/file.bin' })
  const factory = createFtpRequestFactory(tcp)
  const url = fixture.url()

  try {
    await check('aralık isteği REST ile 206 ve Content-Range üretiyor', async () => {
      const request = factory({ method: 'GET', url })
      request.setHeader('Range', 'bytes=100-199')
      const result = await requestBody(request)
      assert.equal(result.statusCode, 206)
      assert.equal(result.headers['content-range'], `bytes 100-199/${payload.length}`)
      assert.equal(result.headers['content-length'], '100')
      assert.deepEqual(result.body, payload.subarray(100, 200))
    })

    await check('sona kadar aralık isteği tam gövdeyi okuyor', async () => {
      const request = factory({ method: 'GET', url })
      request.setHeader('Range', `bytes=1000-${payload.length - 1}`)
      const result = await requestBody(request)
      assert.equal(result.statusCode, 206)
      assert.deepEqual(result.body, payload.subarray(1000))
    })

    await check('probeRange FTP üzerinde toplam boyutu buluyor', async () => {
      const probe = await probeRange(url, null, factory)
      assert.ok(probe)
      assert.equal(probe.supported, true)
      assert.equal(probe.total, payload.length)
      assert.match(probe.etag, /^"ftp-/)
    })

    await check('SegmentedDownload FTP üzerinde dört parçayı birleştiriyor', async () => {
      const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nexora-ftp-'))
      const target = path.join(dir, 'parcali.bin')
      try {
        const engine = new SegmentedDownload({
          url,
          targetPath: target,
          total: payload.length,
          etag: `"ftp-${payload.length}-1791000000000"`,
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

    await check('yanıt iptal edildiğinde aborted olayı yayınlanıyor', async () => {
      await new Promise((resolve, reject) => {
        const request = factory({ method: 'GET', url })
        request.setHeader('Range', 'bytes=0-1023')
        const timer = setTimeout(() => reject(new Error('iptal zaman aşımı')), 5000)
        timer.unref()
        request.on('response', (response) => {
          response.once('aborted', () => {
            clearTimeout(timer)
            resolve()
          })
          request.abort()
        })
        request.once('error', (error) => {
          clearTimeout(timer)
          reject(error)
        })
        request.end()
      })
    })
  } finally {
    await fixture.close()
  }

  await check('EPSV kapalıyken PASV ile indirme yapıyor', async () => {
    const server = await startFtpServer({ payload, filePath: '/file.bin', epsv: false })
    try {
      const result = await requestBody(factory({ method: 'GET', url: server.url() }))
      assert.equal(result.statusCode, 200)
      assert.deepEqual(result.body, payload)
    } finally {
      await server.close()
    }
  })

  await check('pasif mod kapalıyken aktif mod (EPRT) ile indirme yapıyor', async () => {
    const server = await startFtpServer({ payload, filePath: '/file.bin', epsv: false, pasv: false })
    try {
      const result = await requestBody(factory({ method: 'GET', url: server.url() }))
      assert.equal(result.statusCode, 200)
      assert.deepEqual(result.body, payload)
      assert.ok(server.commands.includes('EPRT'))
      assert.ok(!server.commands.includes('PORT'))
    } finally {
      await server.close()
    }
  })

  await check('SIZE yoksa probe aralığı reddediyor, akış indirmesi tamamlıyor', async () => {
    const server = await startFtpServer({ payload, filePath: '/file.bin', size: false })
    try {
      const url = server.url()
      const probe = await probeRange(url, null, factory)
      assert.ok(probe)
      assert.equal(probe.supported, false)
      assert.equal(probe.acceptRanges, 'none')
      const result = await streamBody(factory, url)
      assert.equal(result.hash, expectedHash)
      assert.deepEqual(result.body, payload)
    } finally {
      await server.close()
    }
  })

  await check('REST yoksa boyut bilinir ama akış indirmesine geçiliyor', async () => {
    const server = await startFtpServer({ payload, filePath: '/file.bin', rest: false })
    try {
      const url = server.url()
      const probe = await probeRange(url, null, factory)
      assert.ok(probe)
      assert.equal(probe.supported, false)
      assert.equal(probe.total, payload.length)
      assert.equal(probe.acceptRanges, 'none')
      const result = await streamBody(factory, url, probe.total)
      assert.equal(result.hash, expectedHash)
      assert.deepEqual(result.body, payload)
    } finally {
      await server.close()
    }
  })

  await check('açık FTPS (AUTH TLS) indirmesi çalışıyor', async () => {
    const server = await startFtpServer({ payload, filePath: '/file.bin', tls: 'explicit' })
    try {
      const tlsFactory = createFtpRequestFactory(tcp, { verifyTls: false })
      const url = server.url()
      const probe = await probeRange(url, null, tlsFactory)
      assert.equal(probe.supported, true)
      assert.equal(probe.total, payload.length)
      const result = await requestBody(tlsFactory({ method: 'GET', url }))
      assert.equal(result.statusCode, 200)
      assert.deepEqual(result.body, payload)
    } finally {
      await server.close()
    }
  })

  await check('örtük FTPS (990 benzeri TLS) indirmesi çalışıyor', async () => {
    const server = await startFtpServer({ payload, filePath: '/file.bin', tls: 'implicit' })
    try {
      const tlsFactory = createFtpRequestFactory(tcp, { verifyTls: false })
      const url = server.url()
      const probe = await probeRange(url, null, tlsFactory)
      assert.equal(probe.supported, true)
      assert.equal(probe.total, payload.length)
      const result = await requestBody(tlsFactory({ method: 'GET', url }))
      assert.equal(result.statusCode, 200)
      assert.deepEqual(result.body, payload)
    } finally {
      await server.close()
    }
  })

  await check('aktif FTPS (EPRT + PROT P) indirmesi çalışıyor', async () => {
    const server = await startFtpServer({ payload, filePath: '/file.bin', tls: 'explicit', epsv: false, pasv: false })
    try {
      const tlsFactory = createFtpRequestFactory(tcp, { verifyTls: false })
      const url = server.url()
      const probe = await probeRange(url, null, tlsFactory)
      assert.equal(probe.supported, true)
      assert.equal(probe.total, payload.length)
      const result = await requestBody(tlsFactory({ method: 'GET', url }))
      assert.equal(result.statusCode, 200)
      assert.deepEqual(result.body, payload)
      assert.ok(server.commands.includes('EPRT'))
      assert.ok(server.commands.includes('PROT'))
    } finally {
      await server.close()
    }
  })

  await check('yanlış parola reddediliyor', async () => {
    const server = await startFtpServer({ payload, filePath: '/file.bin' })
    try {
      const request = factory({ method: 'GET', url: server.url('/file.bin', 'kullanici:yanlis') })
      await assert.rejects(requestBody(request), /parolası reddedildi/)
    } finally {
      await server.close()
    }
  })

  await check('olmayan dosya hata veriyor', async () => {
    const server = await startFtpServer({ payload, filePath: '/file.bin' })
    try {
      const request = factory({ method: 'GET', url: server.url('/yok.bin') })
      await assert.rejects(requestBody(request), /boyutunu bildirmedi|dosyası açılamadı/)
    } finally {
      await server.close()
    }
  })

  await check('SIZE desteklenmiyorsa probe aralık desteğini reddediyor', async () => {
    const server = await startFtpServer({ payload, filePath: '/file.bin', size: false })
    try {
      const probe = await probeRange(server.url(), null, factory)
      assert.ok(probe)
      assert.equal(probe.supported, false)
      assert.equal(probe.acceptRanges, 'none')
    } finally {
      await server.close()
    }
  })

  await check('yalnızca GET ve FTP şemaları FTP isteğinde kabul ediliyor', async () => {
    const request = factory({ method: 'POST', url: 'ftp://127.0.0.1/dosya.bin' })
    await assert.rejects(requestBody(request), /yalnızca GET/)
    const other = factory({ method: 'GET', url: 'http://127.0.0.1/dosya.bin' })
    await assert.rejects(requestBody(other), /Geçersiz FTP adresi/)
  })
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
      console.log('  ok  JS yedeği (net) aynı FTP sözleşmesini sağlıyor')
    }
  }
  console.log(process.exitCode ? '\nSONUÇ: FAIL' : `\nSONUÇ: PASS — ${passed} kontrol geçti`)
  process.exit(process.exitCode || 0)
})
