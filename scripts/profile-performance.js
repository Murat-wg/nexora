'use strict'

/* CDP tabanlı hafif performans profili.
   Harici paket kullanmaz: Node 22+ global WebSocket ve fetch API'sini kullanır.
   Electron zaten açıksa ona bağlanır, değilse geçici profille kendi başlatır.

   Kullanım:
     node scripts/profile-performance.js [cdp-portu]
     NEXORA_CDP_PORT=9224 NEXORA_PERF_TABS=20 NEXORA_PERF_SECONDS=10 node scripts/profile-performance.js
*/

const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const root = path.join(__dirname, '..')
const port = positiveInt(process.argv[2] || process.env.NEXORA_CDP_PORT, 9224, 1, 65535)
const tabCount = positiveInt(process.env.NEXORA_PERF_TABS, 20, 1, 200)
const sessionSeconds = positiveInt(process.env.NEXORA_PERF_SECONDS, 10, 1, 300)
const sampleEveryMs = 2000
const base = `http://127.0.0.1:${port}`
const tempDir = path.join(os.tmpdir(), 'opencode', `nexora-perf-${process.pid}-${Date.now()}`)
const reportDir = path.join(root, 'artifacts', 'performance')
const reportPath = path.join(
  reportDir,
  `nexora-perf-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
)

const CORE_METRICS = [
  'JSHeapUsedSize',
  'Nodes',
  'JSEventListeners',
  'LayoutCount',
  'RecalcStyleCount',
  'TaskDuration',
  'ScriptDuration'
]

const sockets = []
const warnings = []
const hardFailures = []
let seq = 1
let child = null
let ownApp = false
let fixtureServer = null
let fixtureOrigin = 'http://127.0.0.1'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function positiveInt(value, fallback, min, max) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback
  return Math.round(parsed)
}

function round(value) {
  return Number.isFinite(value) ? Math.round(value * 1000) / 1000 : null
}

function warn(message) {
  warnings.push(message)
  console.log('UYARI ' + message)
}

function hardFail(message) {
  hardFailures.push(message)
}

async function getJSON(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} yanıtı: HTTP ${response.status}`)
  return response.json()
}

const getTargets = () => getJSON(`${base}/json/list`)
const getVersion = () => getJSON(`${base}/json/version`)

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    sockets.push(ws)
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error('WebSocket bağlantı zaman aşımı'))
    }, 10000)

    ws.addEventListener('open', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(ws)
    }, { once: true })

    ws.addEventListener('error', (event) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error('WebSocket açılamadı: ' + (event.message || 'bilinmiyor')))
    }, { once: true })
  })
}

function call(ws, method, params = {}, timeoutMs = 20000) {
  const id = seq++
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => finish(new Error(`${method} zaman aşımı`)), timeoutMs)

    function onMessage(event) {
      let message
      try { message = JSON.parse(event.data) } catch { return }
      if (!message || message.id !== id) return
      if (message.error) return finish(new Error(`${method}: ${JSON.stringify(message.error)}`))
      finish(null, message.result)
    }

    function finish(error, result) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      ws.removeEventListener('message', onMessage)
      if (error) reject(error)
      else resolve(result)
    }

    ws.addEventListener('message', onMessage)
    try {
      ws.send(JSON.stringify({ id, method, params }))
    } catch (err) {
      finish(err)
    }
  })
}

async function evaluate(ws, expression, timeoutMs = 20000) {
  const result = await call(ws, 'Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
  }, timeoutMs)
  if (!result) return null
  if (result.exceptionDetails) {
    const ex = result.exceptionDetails
    const detail = ex.exception && ex.exception.description
    throw new Error(`${ex.text || 'Runtime.evaluate hatası'}${detail ? ' — ' + detail : ''}`)
  }
  const value = result.result
  if (!value) return null
  if ('value' in value) return value.value
  if ('description' in value) return value.description
  return null
}

async function evaluateJSON(ws, expression) {
  const raw = await evaluate(ws, expression)
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) } catch { return raw }
  }
  return raw == null ? null : raw
}

async function waitForTargets(match, count = 1, timeoutMs = 15000) {
  const until = Date.now() + timeoutMs
  let found = []
  while (Date.now() < until) {
    try {
      found = (await getTargets()).filter(match)
      if (found.length >= count) return found
    } catch { /* CDP henüz hazır değil */ }
    await sleep(200)
  }
  return found
}

async function waitForTarget(match, timeoutMs = 15000) {
  const found = await waitForTargets(match, 1, timeoutMs)
  const target = found.find((item) => item.webSocketDebuggerUrl)
  if (!target) throw new Error('CDP hedefi bulunamadı')
  return target
}

async function waitForBridge(ws, expression, timeoutMs = 8000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    try {
      if (await evaluate(ws, expression, 3000)) return true
    } catch { /* sayfa daha yükleniyor */ }
    await sleep(200)
  }
  return false
}

async function ensureApp() {
  try {
    await getTargets()
    return false
  } catch { /* sunucu yok, Electron'u biz başlatacağız */ }

  fs.mkdirSync(tempDir, { recursive: true })
  const electron = path.join(
    root, 'node_modules', 'electron', 'dist',
    process.platform === 'win32' ? 'electron.exe' : 'electron'
  )
  if (!fs.existsSync(electron)) throw new Error(`Electron bulunamadı: ${electron}`)

  /* Windows Electron kullanıcı dizinini SHGetKnownFolderPath ile aldığı için
     APPDATA tek başına yeterli değil; --user-data-dir ayırımı zorunludur. */
  const env = { ...process.env, APPDATA: tempDir, ELECTRON_ENABLE_LOGGING: '1' }
  child = spawn(electron, [
    '.',
    '--dev',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${tempDir}`,
    '--enable-logging=stderr'
  ], {
    cwd: root,
    env,
    windowsHide: true,
    stdio: 'ignore'
  })
  ownApp = true

  const until = Date.now() + 30000
  while (Date.now() < until) {
    try {
      await getTargets()
      return true
    } catch { /* CDP açılana kadar bekle */ }
    await sleep(250)
  }
  throw new Error('CDP sunucusu 30 sn içinde başlamadı')
}

function startFixtureServer() {
  const server = http.createServer((req, res) => {
    let label = 'perf'
    try { label = decodeURIComponent(new URL(req.url || '/', fixtureOrigin).pathname) } catch { /* yoksay */ }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(`<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><title>${label}</title></head>
<body>
  <h1>Nexora performans örneği</h1>
  <div id="box"></div><span id="tick">0</span>
  <script>
    var box = document.getElementById('box')
    for (var i = 0; i < 60; i++) {
      var node = document.createElement('span')
      node.textContent = 'düğüm ' + i
      box.appendChild(node)
    }
    document.addEventListener('click', function () { box.classList.toggle('clicked') })
    var tick = 0
    setInterval(function () {
      document.getElementById('tick').textContent = String(++tick)
    }, 1000)
  </script>
</body></html>`)
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      fixtureOrigin = `http://127.0.0.1:${server.address().port}`
      resolve(server)
    })
  })
}

async function readMetrics(ws) {
  const result = await call(ws, 'Performance.getMetrics')
  const metrics = {}
  for (const item of (result && result.metrics) || []) {
    if (item && typeof item.name === 'string') metrics[item.name] = item.value
  }
  if (!Object.keys(metrics).length) throw new Error('Performance.getMetrics boş döndü')
  return metrics
}

function deltas(before, after) {
  const result = {}
  for (const key of CORE_METRICS) {
    const a = Number(before && before[key])
    const b = Number(after && after[key])
    result[key] = Number.isFinite(a) && Number.isFinite(b) ? round(b - a) : null
  }
  return result
}

function metricsUsable(metrics) {
  return !!metrics && Number.isFinite(Number(metrics.JSHeapUsedSize))
}

function summarizeList(list) {
  if (!Array.isArray(list)) return null
  return list.reduce((sum, item) => sum + (Number(item && item.memory) || 0), 0)
}

async function collectProcesses(cw) {
  const result = { available: false, reason: null, summary: null, raw: null }
  try {
    const canOpen = await evaluate(cw, `typeof window.nexora === 'object' && typeof window.nexora.openProcesses === 'function'`)
    if (canOpen) await evaluate(cw, `window.nexora.openProcesses()`)
    const target = await waitForTarget((item) => item.type === 'page' && item.url.startsWith('nexora://processes'), 8000)
    const ws = await connect(target.webSocketDebuggerUrl)
    const ready = await waitForBridge(ws, `typeof nexora === 'object' && !!(nexora.processes && typeof nexora.processes.list === 'function')`)
    if (!ready) throw new Error('nexora.processes.list köprüsü hazır olmadı')
    const raw = await evaluateJSON(ws, `(async () => JSON.stringify(await nexora.processes.list()))()`)
    result.raw = raw
    result.summary = {
      processes: Array.isArray(raw && raw.processes) ? raw.processes.length : null,
      tabs: Array.isArray(raw && raw.tabs) ? raw.tabs.length : null,
      utility: Array.isArray(raw && raw.utility) ? raw.utility.length : null,
      totalWorkingSetBytes: summarizeList(raw && raw.processes)
    }
    result.available = true
  } catch (err) {
    result.reason = err.message || String(err)
  }
  return result
}

async function collectGpu(cw) {
  const result = {
    available: false,
    reason: null,
    bridge: null,
    systemInfo: null,
    systemError: null
  }
  try {
    const canOpen = await evaluate(cw, `typeof window.nexora === 'object' && typeof window.nexora.openDevtools === 'function'`)
    if (canOpen) await evaluate(cw, `window.nexora.openDevtools()`)
    const target = await waitForTarget((item) => item.type === 'page' && item.url.startsWith('nexora://devtools'), 8000)
    const ws = await connect(target.webSocketDebuggerUrl)
    const ready = await waitForBridge(ws, `typeof nexora === 'object' && !!(nexora.devtools && typeof nexora.devtools.gpu === 'function')`)
    if (!ready) throw new Error('nexora.devtools.gpu köprüsü hazır olmadı')
    result.bridge = await evaluateJSON(ws, `(async () => JSON.stringify(await nexora.devtools.gpu()))()`)
  } catch (err) {
    result.reason = 'devtools köprüsü: ' + (err.message || String(err))
  }

  try {
    const version = await getVersion()
    if (!version.webSocketDebuggerUrl) throw new Error('tarayıcı WebSocket adresi yok')
    const browser = await connect(version.webSocketDebuggerUrl)
    const info = await call(browser, 'SystemInfo.getInfo', {}, 12000)
    const gpu = info && info.gpu
    result.systemInfo = gpu ? {
      devices: gpu.devices || [],
      featureStatus: gpu.featureStatus || null,
      auxiliaryAttributes: gpu.auxAttributes || null
    } : null
  } catch (err) {
    result.systemError = err.message || String(err)
  }

  result.available = !!(result.bridge || result.systemInfo)
  return result
}

function createReport() {
  return {
    startedAt: new Date().toISOString(),
    finishedAt: null,
    config: {
      cdpPort: port,
      tabs: tabCount,
      longSessionSeconds: sessionSeconds,
      sampleEveryMs
    },
    cdp: { connected: false, chromeTarget: null },
    scenarios: {
      baseline: { available: false, metrics: null },
      manyTabs: { available: false, requested: tabCount, opened: 0, before: null, after: null, deltas: null },
      longSession: { available: false, seconds: sessionSeconds, samples: [], deltas: null },
      gpu: { available: false, reason: null, bridge: null, systemInfo: null, systemError: null }
    },
    processes: { available: false, reason: null, summary: null, raw: null },
    summary: null,
    fatal: null
  }
}

function finalizeReport(report) {
  const baseline = report.scenarios.baseline.metrics
  const many = report.scenarios.manyTabs
  const long = report.scenarios.longSession
  const lastSample = long.samples.length ? long.samples[long.samples.length - 1] : null
  report.summary = {
    metrics: CORE_METRICS,
    deltas: {
      manyTabs: many.deltas,
      longSession: long.deltas,
      fullRun: metricsUsable(baseline) && lastSample && metricsUsable(lastSample.metrics)
        ? deltas(baseline, lastSample.metrics)
        : null
    },
    warnings: warnings.slice(),
    hardFailures: hardFailures.slice()
  }
  report.finishedAt = new Date().toISOString()
}

function printDelta(label, delta) {
  if (delta == null || !Number.isFinite(Number(delta))) {
    console.log(`  ${label}: alınamadı`)
    return
  }
  const suffix = label === 'JSHeapUsedSize' ? ` (${round(delta / 1048576)} MiB)` : ''
  console.log(`  ${label}: ${delta}${suffix}`)
}

async function closeFixtureServer() {
  if (!fixtureServer) return
  const server = fixtureServer
  fixtureServer = null
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 2000)
    try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections() } catch { /* yoksay */ }
    server.close(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

async function stopApp() {
  if (!child || child.exitCode !== null) return
  try { child.kill() } catch { /* yoksay */ }
  await sleep(400)
  if (child.exitCode === null) {
    try { process.kill(child.pid, 'SIGKILL') } catch { /* yoksay */ }
  }
}

async function cleanup() {
  for (const ws of sockets.slice()) {
    try { ws.close() } catch { /* yoksay */ }
  }
  sockets.length = 0
  await closeFixtureServer()
  await stopApp()
  if (ownApp) {
    try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch { /* kilitli olabilir */ }
  }
}

async function main() {
  const report = createReport()
  try {
    await ensureApp()
    const target = await waitForTarget(
      (item) => item.type === 'page' && item.url.startsWith('file:') && /renderer\/index\.html/.test(item.url)
    )
    report.cdp.connected = true
    report.cdp.chromeTarget = target.url
    const cw = await connect(target.webSocketDebuggerUrl)

    const ready = await waitForBridge(cw, `typeof window.nexora === 'object' && typeof window.nexora.createTab === 'function'`)
    if (!ready) throw new Error('chrome köprüsünde window.nexora.createTab bulunamadı')

    /* Temel ölçüm: uygulama açıldıktan sonraki durağan durum. */
    await call(cw, 'Performance.enable')
    await sleep(1000)
    const baseline = await readMetrics(cw)
    report.scenarios.baseline = { available: true, metrics: baseline }
    if (!metricsUsable(baseline)) hardFail('Performans metrikleri kullanılamıyor (JSHeapUsedSize yok)')

    /* Çok sekme senaryosu: yerel fixture sayfalarını gerçek sekmelerde aç. */
    fixtureServer = await startFixtureServer()
    const beforeTabs = await readMetrics(cw)
    const opened = []
    for (let index = 1; index <= tabCount; index++) {
      const url = JSON.stringify(`${fixtureOrigin}/fixture/${index}`)
      await evaluate(cw, `window.nexora.createTab({ url: ${url} })`)
      opened.push(url)
      if (index % 5 === 0) await sleep(100)
    }
    const targets = await waitForTargets(
      (item) => item.type === 'page' && item.url.startsWith(`${fixtureOrigin}/fixture/`),
      tabCount,
      15000
    )
    await sleep(1500)
    const afterTabs = await readMetrics(cw)
    report.scenarios.manyTabs = {
      available: true,
      requested: tabCount,
      opened: targets.length,
      before: beforeTabs,
      after: afterTabs,
      deltas: deltas(beforeTabs, afterTabs)
    }
    if (targets.length < tabCount) {
      warn(`${tabCount} sekme istenmesine karşın ${targets.length} fixture hedefi görüldü`)
    }

    /* Süreç anlık görüntüsü: köprü yoksa uygulama metrikleri "kullanılamıyor" olarak kaydedilir. */
    report.processes = await collectProcesses(cw)
    if (!report.processes.available) {
      warn(`Süreç anlık görüntüsü alınamadı: ${report.processes.reason || 'bilinmiyor'}`)
    }

    /* GPU / WebGPU: dahili köprü ve CDP SystemInfo; ikisi de yoksa uyarı, hata değil. */
    const gpu = await collectGpu(cw)
    report.scenarios.gpu = {
      available: gpu.available,
      reason: gpu.reason,
      bridge: gpu.bridge,
      systemInfo: gpu.systemInfo,
      systemError: gpu.systemError
    }
    if (!gpu.available) {
      warn(`GPU bilgisi alınamadı: ${gpu.reason || gpu.systemError || 'bilinmiyor'}`)
    }
    if (gpu.systemError) warn(`CDP SystemInfo.getInfo kullanılamadı: ${gpu.systemError}`)

    /* Uzun oturum: metrikleri aralıklı olarak örnekleyip ilk/son farkını çıkar. */
    await call(cw, 'Performance.enable')
    const samples = []
    const sampleErrors = []
    const started = Date.now()
    const durationMs = sessionSeconds * 1000
    while (Date.now() - started < durationMs) {
      try {
        samples.push({ tMs: Date.now() - started, metrics: await readMetrics(cw) })
      } catch (err) {
        sampleErrors.push(err.message || String(err))
      }
      const remaining = durationMs - (Date.now() - started)
      if (remaining <= 0) break
      await sleep(Math.min(sampleEveryMs, remaining))
    }
    if (samples.length < 2) {
      try { samples.push({ tMs: Date.now() - started, metrics: await readMetrics(cw) }) } catch (err) {
        sampleErrors.push(err.message || String(err))
      }
    }
    const firstMetrics = samples.length ? samples[0].metrics : null
    const lastMetrics = samples.length ? samples[samples.length - 1].metrics : null
    report.scenarios.longSession = {
      available: samples.length > 0,
      seconds: sessionSeconds,
      samples,
      errors: sampleErrors,
      deltas: firstMetrics && lastMetrics ? deltas(firstMetrics, lastMetrics) : null
    }
    if (!samples.length) hardFail('Uzun oturum için performans metrikleri alınamadı')
  } catch (err) {
    report.fatal = err.message || String(err)
    hardFail(`CDP veya ölçüm çalıştırılamadı: ${report.fatal}`)
  } finally {
    finalizeReport(report)
    try {
      fs.mkdirSync(reportDir, { recursive: true })
      fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
      console.log(`Rapor: ${path.relative(root, reportPath)}`)
    } catch (err) {
      hardFail(`Rapor yazılamadı: ${err.message || String(err)}`)
      console.error('Rapor yazılamadı:', err.message || String(err))
    }
    await cleanup()
  }

  console.log('\nNexora performans profili')
  console.log(`  CDP bağlantısı       : ${report.cdp.connected ? 'var' : 'yok'}`)
  console.log(`  Açılan sekme         : ${report.scenarios.manyTabs.opened}/${tabCount}`)
  console.log(`  Süreç görüntüsü      : ${report.processes.available ? 'var' : 'kullanılamıyor'}`)
  console.log(`  GPU / WebGPU         : ${report.scenarios.gpu.available ? 'var' : 'kullanılamıyor'}`)
  console.log('  Çok sekme farkları   :')
  for (const key of CORE_METRICS) printDelta(key, report.summary.deltas.manyTabs && report.summary.deltas.manyTabs[key])
  console.log('  Uzun oturum farkları :')
  for (const key of CORE_METRICS) printDelta(key, report.summary.deltas.longSession && report.summary.deltas.longSession[key])

  if (hardFailures.length) {
    for (const failure of hardFailures) console.error(`HATA ${failure}`)
    console.log(`\nSONUÇ: FAIL — ${hardFailures.length} kritik sorun`)
    process.exitCode = 1
  } else {
    console.log('\nSONUÇ: PASS — CDP ve performans metrikleri kullanılabilir')
  }
}

main().catch((err) => {
  console.error('Beklenmeyen hata:', err)
  process.exitCode = 1
})
