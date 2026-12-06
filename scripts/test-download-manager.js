'use strict'

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const crypto = require('node:crypto')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const source = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const utils = require('../src/main/download-utils')
const {
  RateLimiter,
  SegmentedDownload,
  probeRange
} = require('../src/main/segmented-download')

let passed = 0
function check(name, fn) {
  try {
    fn()
    passed++
    console.log(`  ok  ${name}`)
  } catch (error) {
    console.error(`  FAIL ${name}: ${error.message}`)
    process.exitCode = 1
  }
}

/* ------------------------- kaynak sözleşmeleri ------------------------- */

check('indirme yöneticisi güvenli gezinme ve açma sözleşmesini koruyor', () => {
  const downloads = source('src/main/downloads.js')
  const patterns = [
    /session\.on\('will-download'/,
    /function uniquePath/,
    /retry\(id, mirrorIndex = 0\) \{/,
    /isExecutableFile\(rec\.path\)/,
    /setSavePath/,
    /event\.preventDefault\(\)[\s\S]{0,200}item\.cancel\(\)/,
    /sha256File\(rec\.path\)/,
    /normalizeHash\(value\)/,
    /enqueueScan\(/,
    /SegmentedDownload/,
    /probeRange\(/,
    /downloadConcurrency/,
    /downloadSpeedLimit/,
    /warnInstallers/,
    /scanDownloads/,
    /persistActive\(\)/,
    /cleanupTemp\(/,
    /transportFactory\(/,
    /tcpStatus\(\)/,
    /downloadTcpEngine/,
    /createFtpRequestFactory/,
    /FtpStreamDownload/,
    /startFtpStream\(/,
    /retryFtp\(/,
    /ftpVerifyTls/
  ]
  for (const pattern of patterns) assert.match(downloads, pattern)
})

check('ayarlar, IPC ve preload yeni indirme eylemlerini eşleştiriyor', () => {
  const store = source('src/main/store.js')
  assert.match(store, /downloadConcurrency:\s*3/)
  assert.match(store, /downloadSegments:\s*4/)
  assert.match(store, /downloadSpeedLimit:\s*0/)
  assert.match(store, /segmentedDownloads:\s*false/)
  assert.match(store, /scanDownloads:\s*true/)
  assert.match(store, /warnInstallers:\s*true/)
  assert.match(store, /downloadAutoRetry/)
  assert.match(store, /downloadMaxRetries/)
  assert.match(store, /downloadRetryDelay/)
  assert.match(store, /downloadProxy/)
  assert.match(store, /downloadSpeedGraph/)
  assert.match(store, /downloadTcpEngine/)
  assert.match(store, /ftpVerifyTls:\s*true/)

  const ipc = source('src/main/ipc.js')
  assert.match(ipc, /case 'verify':/)
  assert.match(ipc, /case 'scan':/)
  assert.match(ipc, /case 'mirrors':/)
  assert.match(ipc, /case 'schedule':/)
  assert.match(ipc, /case 'auto-retry':/)
  assert.match(ipc, /internal:downloads:tcp-status/)
  assert.match(ipc, /ctx\.downloads\.verifyHash\(id, value\)/)
  assert.match(source('src/preload/internal.js'), /action:\s*\(action, id, value\)/)
  assert.match(source('src/preload/internal.js'), /tcpStatus:/)
  assert.match(source('src/pages/settings.js'), /segmentedDownloads/)
  assert.match(source('src/pages/settings.js'), /downloadSpeedLimit/)
  assert.match(source('src/pages/settings.js'), /scanDownloads/)
  assert.match(source('src/pages/settings.js'), /downloadAutoRetry/)
  assert.match(source('src/pages/settings.js'), /downloadProxy/)
  assert.match(source('src/pages/settings.js'), /downloadTcpEngine/)
  assert.match(source('src/pages/downloads.js'), /verify/)
  assert.match(source('src/pages/downloads.js'), /SHA-256/)
  assert.match(source('src/pages/downloads.js'), /speedHistory/)
  assert.match(source('src/pages/downloads.js'), /categoryLabel/)
  assert.match(source('src/pages/downloads.js'), /Aktarım/)
})

/* --------------------------- saf yardımcılar --------------------------- */

check('Content-Range ve Content-Length ayrıştırma', () => {
  assert.deepEqual(utils.parseContentRange('bytes 10-19/100'), { start: 10, end: 19, total: 100, length: 10 })
  assert.deepEqual(utils.parseContentRange('bytes 0-0/*'), { start: 0, end: 0, total: null, length: 1 })
  assert.equal(utils.parseContentRange('bytes 5-4/10'), null)
  assert.equal(utils.parseContentRange('bytes 0-20/10'), null)
  assert.equal(utils.parseContentRange('items 0-1/2'), null)
  assert.equal(utils.parseContentLength('128'), 128)
  assert.equal(utils.parseContentLength('0'), 0)
  assert.equal(utils.parseContentLength('-1'), null)
  assert.equal(utils.parseContentLength('abc'), null)
})

check('SHA-256 normalizasyonu ve parça aralıkları', () => {
  const hash = 'a'.repeat(64)
  assert.equal(utils.normalizeHash(hash), hash)
  assert.equal(utils.normalizeHash(`SHA-256: ${hash.toUpperCase()}`), hash)
  assert.equal(utils.normalizeHash('sha256=' + hash), hash)
  assert.equal(utils.normalizeHash('abc'), null)

  assert.deepEqual(utils.segmentRanges(10, 3), [
    { index: 0, start: 0, end: 2, length: 3 },
    { index: 1, start: 3, end: 5, length: 3 },
    { index: 2, start: 6, end: 9, length: 4 }
  ])
  assert.deepEqual(utils.segmentRanges(2, 8), [
    { index: 0, start: 0, end: 0, length: 1 },
    { index: 1, start: 1, end: 1, length: 1 }
  ])
  assert.deepEqual(utils.segmentRanges(0, 4), [])
  assert.equal(utils.clampInt('9', 3, 1, 6), 6)
  assert.equal(utils.clampInt('abc', 3, 1, 6), 3)
})

check('yükleyici ve riskli dosya sınıflandırması', () => {
  assert.equal(utils.isInstallerFile('kurulum.exe'), true)
  assert.equal(utils.isInstallerFile('paket.MSI'), true)
  assert.equal(utils.isInstallerFile('resim.png'), false)
  assert.equal(utils.isExecutableName('betik.ps1'), true)
  assert.equal(utils.isRiskyDownload('arsiv.zip', ''), true)
  assert.equal(utils.isRiskyDownload('dosya.bin', 'application/x-7z-compressed'), true)
  assert.equal(utils.isRiskyDownload('not.txt', 'text/plain'), false)
})

check('Defender çıktısı yorumlanıyor', () => {
  assert.equal(utils.parseDefenderResult({ code: 0, stdout: 'no threats found', stderr: '' }).state, 'clean')
  assert.equal(utils.parseDefenderResult({ code: 2, stdout: 'Threat detected: Test', stderr: '' }).state, 'threat')
  assert.equal(utils.parseDefenderResult({ code: 0, stdout: 'Threat detected: Test', stderr: '' }).state, 'threat')
  assert.equal(utils.parseDefenderResult({ code: 1, stdout: '', stderr: 'hata' }).state, 'error')
  assert.equal(utils.parseDefenderResult({ code: 0, timedOut: true }).state, 'error')
})

check('RateLimiter bütçesi aşıldığında bekleme döndürüyor', () => {
  const limiter = new RateLimiter(1024)
  assert.equal(limiter.consume(1024), 0)
  assert.ok(limiter.consume(512 * 1024) > 0)
  assert.equal(new RateLimiter(0).consume(10 * 1024 * 1024), 0)
})

/* --------------------------- dosya işlemleri --------------------------- */

async function fileChecks() {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nexora-download-test-'))
  try {
    const target = path.join(dir, 'birlesik.bin')
    const partA = path.join(dir, 'a.part')
    const partB = path.join(dir, 'b.part')
    await fsp.writeFile(partA, Buffer.from('Nexora '))
    await fsp.writeFile(partB, Buffer.from('indirme testi'))
    await utils.mergeParts([partA, partB], target)
    assert.equal(await fsp.readFile(target, 'utf8'), 'Nexora indirme testi')

    const payload = crypto.randomBytes(64 * 1024)
    const hashed = path.join(dir, 'hash.bin')
    await fsp.writeFile(hashed, payload)
    const expected = crypto.createHash('sha256').update(payload).digest('hex')
    assert.equal(await utils.sha256File(hashed), expected)

    passed++
    console.log('  ok  mergeParts ve sha256File dosya içeriğini doğruluyor')
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
  }
}

/* --------------------- gerçek HTTP Range indirmesi --------------------- */

function rangeServer(payload) {
  const etag = '"nexora-range-test"'
  const lastModified = 'Wed, 02 Dec 2026 10:00:00 GMT'
  const server = http.createServer((req, res) => {
    if (req.url !== '/file.bin') {
      res.writeHead(404)
      res.end()
      return
    }
    const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range || ''))
    if (range) {
      const start = Number(range[1])
      const end = range[2] ? Math.min(Number(range[2]), payload.length - 1) : payload.length - 1
      if (start >= payload.length || end < start) {
        res.writeHead(416, { 'content-range': `bytes */${payload.length}` })
        res.end()
        return
      }
      const chunk = payload.subarray(start, end + 1)
      res.writeHead(206, {
        'content-type': 'application/octet-stream',
        'content-length': chunk.length,
        'content-range': `bytes ${start}-${end}/${payload.length}`,
        'accept-ranges': 'bytes',
        etag,
        'last-modified': lastModified
      })
      res.end(chunk)
      return
    }
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': payload.length,
      'accept-ranges': 'bytes',
      etag,
      'last-modified': lastModified
    })
    res.end(payload)
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

function nodeRequest(options) {
  const request = http.request(options.url, { method: options.method || 'GET' })
  return request
}

async function integrationChecks() {
  const payload = crypto.randomBytes(256 * 1024)
  const server = await rangeServer(payload)
  const port = server.address().port
  const url = `http://127.0.0.1:${port}/file.bin`
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nexora-segmented-test-'))
  try {
    const probe = await probeRange(url, null, nodeRequest)
    assert.ok(probe && probe.supported)
    assert.equal(probe.total, payload.length)
    assert.equal(probe.etag, '"nexora-range-test"')
    passed++
    console.log('  ok  probeRange toplam boyut ve aralık desteğini buluyor')

    const target = path.join(dir, 'parcali.bin')
    const engine = new SegmentedDownload({
      url,
      targetPath: target,
      total: probe.total,
      etag: probe.etag,
      lastModified: probe.lastModified,
      segments: 4,
      request: nodeRequest,
      tempDir: path.join(dir, 'parcali.part')
    })
    let progressed = 0
    engine.on('progress', (state) => {
      progressed = Math.max(progressed, state.received || 0)
    })
    const result = await engine.start()
    const written = await fsp.readFile(target)
    const expected = crypto.createHash('sha256').update(payload).digest('hex')
    assert.equal(written.length, payload.length)
    assert.ok(written.equals(payload))
    assert.equal(result.hash, expected)
    assert.ok(progressed > 0)
    assert.equal(fs.existsSync(path.join(dir, 'parcali.part')), false)
    passed++
    console.log('  ok  SegmentedDownload dört parçayı birleştirip SHA-256 üretiyor')

    const resumeTarget = path.join(dir, 'devam.bin')
    const resumeTemp = path.join(dir, 'devam.part')
    const ranges = utils.segmentRanges(payload.length, 4)
    await fsp.mkdir(resumeTemp, { recursive: true })
    await fsp.writeFile(path.join(resumeTemp, 'part-0'), payload.subarray(0, ranges[0].length))
    await fsp.writeFile(path.join(resumeTemp, 'state.json'), JSON.stringify({
      url,
      total: payload.length,
      etag: probe.etag,
      lastModified: probe.lastModified,
      startedAt: Date.now(),
      ranges
    }))
    const resumed = new SegmentedDownload({
      url,
      targetPath: resumeTarget,
      total: payload.length,
      etag: probe.etag,
      lastModified: probe.lastModified,
      segments: 4,
      request: nodeRequest,
      tempDir: resumeTemp
    })
    const resumedResult = await resumed.start()
    const resumedBytes = await fsp.readFile(resumeTarget)
    assert.ok(resumedBytes.equals(payload))
    assert.equal(resumedResult.hash, crypto.createHash('sha256').update(payload).digest('hex'))
    assert.equal(fs.existsSync(resumeTemp), false)
    passed++
    console.log('  ok  SegmentedDownload mevcut parçadan devam edip bütünlüğü koruyor')
  } finally {
    server.close()
    await fsp.rm(dir, { recursive: true, force: true })
  }
}

async function main() {
  console.log('İndirme yöneticisi testleri')
  await fileChecks()
  await integrationChecks()
  console.log(`\nSONUÇ: ${process.exitCode ? 'FAIL' : 'PASS'} — ${passed} kontrol geçti`)
}

main().catch((error) => {
  console.error(`SONUÇ: FAIL — ${error.message}`)
  process.exitCode = 1
})
