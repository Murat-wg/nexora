'use strict'

/* Gizlilik kanıtı: temiz profille paketlenmiş Nexora'yı başlatır, tüm CDP
 * hedeflerinde ağ isteklerini izler ve ilk 14 saniyede dış istek olmadığını
 * doğrular. Bu süre yer tutucu güncelleme feed'inin 12 saniyelik denetim
 * penceresini de kapsar.
 *
 *   npm run test:privacy
 */

const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const root = path.join(__dirname, '..')
const exe = path.join(root, 'dist', 'win-unpacked', 'Nexora.exe')
const reportDir = path.join(root, 'artifacts', 'privacy')
const reportFile = path.join(reportDir, 'network-zero.json')
const updateURL = 'https://updates.nexora.example/win'
const WAIT_MS = 14000
const results = []
const sockets = []
let child = null
let port = 0
let testData = ''
let browser = null
const pendingBySocket = new WeakMap()
const attachedSessions = new Set()
const requests = []

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function record(name, ok, detail) {
  const row = { name, ok: !!ok, detail: detail === undefined ? '' : String(detail) }
  results.push(row)
  console.log(`${row.ok ? 'OK  ' : 'FAIL'} ${name}${row.detail ? ' — ' + row.detail : ''}`)
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const value = server.address().port
      server.close(() => resolve(value))
    })
  })
}

function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`HTTP ${res.statusCode}`))
          return
        }
        try { resolve(JSON.parse(body)) } catch (err) { reject(err) }
      })
    }).on('error', reject)
  })
}

function connectSocket(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    sockets.push(ws)
    pendingBySocket.set(ws, new Map())
    ws.addEventListener('open', () => resolve(ws), { once: true })
    ws.addEventListener('error', (event) => reject(new Error(event.message || 'WebSocket açılamadı')), { once: true })
    ws.addEventListener('message', (event) => {
      let msg
      try { msg = JSON.parse(event.data) } catch { return }
      if (!msg || typeof msg !== 'object') return
      const pending = pendingBySocket.get(ws)
      if (msg.id && pending && pending.has(msg.id)) {
        const entry = pending.get(msg.id)
        pending.delete(msg.id)
        clearTimeout(entry.timer)
        if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)))
        else entry.resolve(msg.result || {})
        return
      }
      if (msg.method === 'Network.requestWillBeSent') {
        const p = msg.params || {}
        requests.push({
          sessionId: msg.sessionId || '',
          requestId: p.requestId || '',
          url: p.request && p.request.url ? p.request.url : '',
          method: p.request && p.request.method ? p.request.method : '',
          type: p.type || '',
          timestamp: Number(p.timestamp) || 0
        })
      }
      if (msg.method === 'Target.attachedToTarget' && ws === browser) {
        const p = msg.params || {}
        if (p.sessionId) {
          attachedSessions.add(p.sessionId)
          if (p.waitingForDebugger) {
            send(ws, 'Runtime.runIfWaitingForDebugger', {}, p.sessionId).catch(() => {})
          }
          enableNetwork(p.sessionId).catch(() => {})
        }
      }
    })
  })
}

let seq = 1
function send(ws, method, params = {}, sessionId = '') {
  const id = seq++
  return new Promise((resolve, reject) => {
    const pending = pendingBySocket.get(ws)
    if (!pending) return reject(new Error('CDP bağlantısı kapalı'))
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`CDP zaman aşımı: ${method}`))
    }, 15000)
    pending.set(id, { resolve, reject, timer })
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
  })
}

async function enableNetwork(sessionId = '') {
  const params = { maxTotalBufferSize: 0, maxResourceBufferSize: 0 }
  await send(browser, 'Network.enable', params, sessionId)
  await send(browser, 'Runtime.enable', {}, sessionId).catch(() => {})
}

function external(url) {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    return !['localhost', '127.0.0.1', '::1'].includes(host)
  } catch {
    return false
  }
}

async function waitForCDP() {
  const until = Date.now() + 30000
  while (Date.now() < until) {
    try {
      const version = await getJSON(`http://127.0.0.1:${port}/json/version`)
      if (version.webSocketDebuggerUrl) return version
    } catch { /* henüz hazır değil */ }
    await sleep(250)
  }
  throw new Error('CDP sunucusu başlamadı')
}

async function waitForSetupTarget() {
  const until = Date.now() + 15000
  while (Date.now() < until) {
    try {
      const list = await getJSON(`http://127.0.0.1:${port}/json/list`)
      const target = list.find((item) => item.type === 'page' && item.url.includes('nexora://baslangic'))
      if (target && target.webSocketDebuggerUrl) return target
    } catch { /* henüz hazır değil */ }
    await sleep(250)
  }
  throw new Error('İlk kurulum sayfası CDP hedefi bulunamadı')
}

async function evaluate(ws, expression) {
  const result = await send(ws, 'Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
  })
  if (result.exceptionDetails) {
    const text = result.exceptionDetails.exception && result.exceptionDetails.exception.description
    throw new Error(text || result.exceptionDetails.text || 'Runtime.evaluate hatası')
  }
  return result.result && result.result.value
}

async function startApp() {
  if (process.platform !== 'win32') throw new Error('Bu test yalnızca Windows paketini denetler')
  if (!fs.existsSync(exe)) throw new Error(`${exe} bulunamadı; önce npm run dist:dir`)
  fs.rmSync(testData, { recursive: true, force: true })
  fs.mkdirSync(testData, { recursive: true })
  const env = {
    ...process.env,
    APPDATA: testData,
    NEXORA_UPDATE_URL: updateURL,
    ELECTRON_ENABLE_LOGGING: '1'
  }
  child = spawn(exe, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${testData}`,
    '--no-first-run'
  ], { cwd: root, env, windowsHide: true, stdio: 'ignore' })
}

async function stopApp() {
  for (const ws of sockets) {
    try { ws.close() } catch { /* zaten kapalı */ }
  }
  if (child && child.exitCode === null) {
    try { child.kill() } catch { /* yoksay */ }
    await sleep(600)
    if (child.exitCode === null) {
      try {
        if (process.platform === 'win32') {
          const { spawnSync } = require('node:child_process')
          spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
        } else {
          process.kill(child.pid, 'SIGKILL')
        }
      } catch { /* zaten kapandı */ }
      await sleep(400)
    }
  }
  /* Windows runner'da profil dosyaları kısa süre kilitli kalabilir; geçici
     dizin silinemese bile test sonucunu değiştirmemelidir. */
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      fs.rmSync(testData, { recursive: true, force: true })
      return
    } catch (err) {
      if (attempt === 7) console.error('Geçici profil temizlenemedi:', err.message)
      else await sleep(300)
    }
  }
}

function writeReport(snapshot) {
  const externalRequests = requests.filter((row) => external(row.url))
  const report = {
    generatedAt: new Date().toISOString(),
    exe: path.relative(root, exe),
    userData: 'geçici profil (rapora yazılmaz)',
    port,
    updateURL,
    waitMs: WAIT_MS,
    attachedSessions: [...attachedSessions].length,
    observedRequests: requests.length,
    externalRequests: externalRequests.length,
    requests: requests.map((row) => ({ ...row, url: require('../src/main/telemetry').redact(row.url) })).slice(0, 200),
    snapshot,
    results,
    pass: results.every((row) => row.ok) && externalRequests.length === 0
  }
  fs.mkdirSync(reportDir, { recursive: true })
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n')
  console.log(`\nRapor: ${path.relative(root, reportFile)}`)

  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (!summaryPath) return
  try {
    const failed = results.filter((row) => !row.ok)
    const lines = [
      '### Gizlilik kanıtı',
      '',
      `- Durum: **${report.pass ? 'PASS' : 'FAIL'}**`,
      `- Dış ağ isteği: ${externalRequests.length} / ${requests.length} toplam istek`,
      `- Kontroller: ${results.length - failed.length}/${results.length} geçti`,
      snapshot && snapshot.error ? `- Hata: \`${snapshot.error}\`` : null,
      '',
      'Ayrıntı: `artifacts/privacy/network-zero.json`', '',
      ''
    ]
    if (failed.length) {
      lines.push('#### Başarısız kontroller', '')
      for (const row of failed) lines.push(`- ${row.name} — ${row.detail}`)
      lines.push('')
    }
    fs.appendFileSync(summaryPath, lines.filter((line) => line !== null).join('\n'))
  } catch { /* özet yazılamazsa test sonucunu etkilemez */ }
}

async function main() {
  port = await freePort()
  testData = path.join(os.tmpdir(), 'opencode', `nexora-privacy-${process.pid}`)

  /* Statik savunmalar: placeholder feed reddedilmeli, loglar kırmızılanmalı. */
  const { safeFeedURL } = require('../src/main/updater')
  const { redact } = require('../src/main/telemetry')
  record('placeholder güncelleme adresi reddediliyor', safeFeedURL(updateURL) === null, updateURL)
  const redacted = redact('şifre: hunter2 token=abc123 Bearer zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz')
  record('tanılama girdileri kırmızılanıyor',
    !redacted.includes('hunter2') && !redacted.includes('abc123') &&
    !redacted.includes('zzzz') && redacted.includes('[redacted]'))

  await startApp()
  const version = await waitForCDP()
  browser = await connectSocket(version.webSocketDebuggerUrl)
  await send(browser, 'Target.setDiscoverTargets', { discover: true })
  await send(browser, 'Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: true,
    flatten: true
  })
  /* Network alanı yalnızca sayfa/hedef oturumlarında geçerlidir; tarayıcı
     kökünde çağrılırsa CDP -32601 döndürür. */
  const targets = await send(browser, 'Target.getTargets')
  for (const target of (targets.targetInfos || [])) {
    if (target.type === 'page' || target.type === 'iframe' || target.type === 'service_worker') {
      await send(browser, 'Target.attachToTarget', { targetId: target.targetId, flatten: true }).catch(() => {})
    }
  }

  /* Doğrudan sayfa bağlantıları, auto-attach olaylarını kaçırmamak için yedek Izleyici. */
  const list = await getJSON(`http://127.0.0.1:${port}/json/list`)
  for (const target of list) {
    if (target.type !== 'page' || !target.webSocketDebuggerUrl) continue
    const ws = await connectSocket(target.webSocketDebuggerUrl)
    await send(ws, 'Network.enable').catch(() => {})
  }

  record('CDP otomatik ekleme etkin', attachedSessions.size > 0 || list.length > 0,
    `${attachedSessions.size} ekli oturum, ${list.length} hedef`)

  const setupTarget = await waitForSetupTarget()
  const setupWs = await connectSocket(setupTarget.webSocketDebuggerUrl)
  await send(setupWs, 'Runtime.enable').catch(() => {})
  const snapshot = await evaluate(setupWs, `(async () => {
    const nexora = window.nexora || {}
    const settings = nexora.settings && nexora.settings.get ? await nexora.settings.get() : {}
    const telemetry = nexora.telemetry && nexora.telemetry.status ? await nexora.telemetry.status() : {}
    const setup = nexora.setup && nexora.setup.status ? await nexora.setup.status() : {}
    const pick = (key) => settings && Object.prototype.hasOwnProperty.call(settings, key) ? settings[key] : undefined
    return {
      settings: {
        telemetryEnabled: pick('telemetryEnabled'),
        telemetryEndpoint: pick('telemetryEndpoint'),
        fileAssociations: pick('fileAssociations'),
        aiKey: pick('aiKey'),
        syncPass: pick('syncPass'),
        translationKey: pick('translationKey'),
        telemetryId: pick('telemetryId')
      },
      telemetry: {
        enabled: telemetry.enabled,
        endpointHas: telemetry.endpointHas,
        pending: telemetry.pending,
        reports: telemetry.reports,
        sent: telemetry.sent
      },
      setup: { setupHost: setup.setupHost, completed: setup.completed }
    }
  })()`)

  console.log(`  bilgi: ${WAIT_MS / 1000} saniyelik ağ gözlem penceresi başladı`)
  await sleep(WAIT_MS)
  const externalRequests = requests.filter((row) => external(row.url))
  record('14 saniyede dış ağ isteği yapılmadı', externalRequests.length === 0,
    `${externalRequests.length} dış istek / ${requests.length} toplam istek`)
  record('güncelleme denetimi ağ isteği üretmedi',
    externalRequests.every((row) => !/updates\.nexora|latest\.yml|update/i.test(row.url)))
  record('varsayılan ayarlar gizlilik odaklı',
    snapshot.settings.telemetryEnabled === false &&
    snapshot.settings.fileAssociations === false &&
    !snapshot.settings.telemetryEndpoint &&
    !snapshot.settings.aiKey &&
    !snapshot.settings.syncPass &&
    !snapshot.settings.translationKey &&
    !snapshot.settings.telemetryId,
    JSON.stringify(snapshot.settings))
  record('tanılama kuyruğu ve raporları boş',
    snapshot.telemetry.enabled === false &&
    snapshot.telemetry.endpointHas === false &&
    snapshot.telemetry.pending === 0 &&
    snapshot.telemetry.reports === 0 &&
    snapshot.telemetry.sent === 0,
    JSON.stringify(snapshot.telemetry))
  record('ilk kurulum dahili sayfası açıldı', snapshot.setup.setupHost === 'baslangic',
    JSON.stringify(snapshot.setup))

  writeReport(snapshot)
  if (results.some((row) => !row.ok) || externalRequests.length) {
    throw new Error('Gizlilik kanıtı denetimi başarısız')
  }
  console.log('\nPASS — gizlilik kanıtı denetimi geçti.')
}

main().catch((err) => {
  console.error('FAIL — gizlilik kanıtı denetimi:', err && err.message ? err.message : err)
  if (results.length) {
    try { writeReport({ error: String(err && err.message ? err.message : err) }) } catch { /* rapor yazılamadı */ }
  }
  process.exitCode = 1
}).finally(() => stopApp().catch((err) => {
  console.error('Kapanış temizliği başarısız:', err && err.message ? err.message : err)
}))
