'use strict'

/* Nexora standart benchmark seti.
   Aynı yerel fixture'ları Nexora, Edge ve varsa Chrome üzerinde çalıştırır;
   DOM güncelleme, JS hesaplama, Canvas çizim ve yerleşim (layout) puanlarını
   ölçer. Harici ağ, eklenti ve gerçek kullanıcı profili kullanmaz.

   Kullanım:
     node scripts/benchmark-suite.js
     NEXORA_BENCH_BROWSERS=nexora NEXORA_BENCH_RUNS=1 node scripts/benchmark-suite.js
     NEXORA_BENCH_DURATION_MS=5000 node scripts/benchmark-suite.js

   Sonuçlar:
     artifacts/performance/benchmark-standard.json
     artifacts/performance/benchmark-standard-<zaman>.json
     docs/benchmark-seti.md ve docs/benchmark-seti.json (NEXORA_BENCH_NO_DOCS=1 değilse) */

const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')

const root = path.join(__dirname, '..')
const tempRoot = path.join(os.tmpdir(), 'opencode', `nexora-bench-${process.pid}-${Date.now()}`)
const artifactDir = path.join(root, 'artifacts', 'performance')
const docDir = path.join(root, 'docs')
const mdPath = path.join(docDir, 'benchmark-seti.md')
const jsonPath = path.join(docDir, 'benchmark-seti.json')
const latestArtifactPath = path.join(artifactDir, 'benchmark-standard.json')

const runs = positiveInt(process.env.NEXORA_BENCH_RUNS, 3, 1, 10)
const durationMs = positiveInt(process.env.NEXORA_BENCH_DURATION_MS, 2000, 500, 10000)
const writeDocs = process.env.NEXORA_BENCH_NO_DOCS !== '1'
const benchmarkTimeoutMs = durationMs + 30000
const launchTimeoutMs = 30000
const sockets = []
let fixtureServer = null
let fixtureOrigin = 'http://127.0.0.1'
let seq = 1

const BENCHMARKS = [
  {
    id: 'dom',
    label: 'DOM güncelleme',
    unit: 'işlem/sn',
    metric: 'opsPerSec',
    description: '300 satırın her turda yeniden yazılması'
  },
  {
    id: 'js',
    label: 'JS hesaplama',
    unit: 'puan',
    metric: 'score',
    description: 'tam sayı, tipik dizi, metin ve sıralama iş yükü'
  },
  {
    id: 'canvas',
    label: 'Canvas çizim',
    unit: 'FPS',
    metric: 'fps',
    description: 'kare başına 200 daire çizimi'
  },
  {
    id: 'layout',
    label: 'Yerleşim (layout)',
    unit: 'işlem/sn',
    metric: 'opsPerSec',
    description: 'yazma/okuma dönüşümlü zorunlu yerleşim'
  }
]

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function positiveInt(value, fallback, min, max) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback
  return Math.round(parsed)
}

function round(value, digits = 2) {
  return Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null
}

function median(values) {
  const clean = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b)
  if (!clean.length) return null
  const middle = Math.floor(clean.length / 2)
  return clean.length % 2
    ? round(clean[middle], 1)
    : round((clean[middle - 1] + clean[middle]) / 2, 1)
}

function geometricMean(values) {
  const clean = values.filter((value) => Number.isFinite(value) && value > 0)
  if (!clean.length) return null
  return Math.exp(clean.reduce((sum, value) => sum + Math.log(value), 0) / clean.length)
}

function formatNumber(value, digits = 1) {
  if (!Number.isFinite(value)) return '—'
  return value.toLocaleString('tr-TR', { maximumFractionDigits: digits })
}

async function getJSON(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return response.json()
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    if (typeof WebSocket !== 'function') {
      reject(new Error('Bu Node sürümünde global WebSocket yok (Node 22+ gerekir)'))
      return
    }
    const ws = new WebSocket(wsUrl)
    sockets.push(ws)
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error('WebSocket zaman aşımı'))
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
      reject(new Error(event.message || 'WebSocket açılamadı'))
    }, { once: true })
  })
}

function closeWS(ws) {
  const index = sockets.indexOf(ws)
  if (index >= 0) sockets.splice(index, 1)
  try { ws.close() } catch { /* zaten kapalı */ }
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
    try { ws.send(JSON.stringify({ id, method, params })) } catch (error) { finish(error) }
  })
}

async function evaluate(ws, expression, timeoutMs = 60000) {
  const result = await call(ws, 'Runtime.evaluate', {
    expression,
    awaitPromise: false,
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

async function evaluateJSON(ws, expression, timeoutMs = 60000) {
  const raw = await evaluate(ws, expression, timeoutMs)
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) } catch { return raw }
  }
  return raw == null ? null : raw
}

async function waitFor(predicate, timeoutMs, label) {
  const until = Date.now() + timeoutMs
  let last = null
  while (Date.now() < until) {
    try {
      last = await predicate()
      if (last) return last
    } catch (error) {
      last = error
    }
    await sleep(200)
  }
  throw new Error(`${label} ${timeoutMs} ms içinde hazır olmadı`)
}

function fileVersion(exe) {
  if (!exe || !fs.existsSync(exe)) return null
  const result = spawnSync('powershell', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `(Get-Item -LiteralPath '${exe.replace(/'/g, "''")}').VersionInfo.ProductVersion`
  ], { encoding: 'utf8' })
  const value = (result.stdout || '').trim()
  return value || null
}

function findExecutable(candidates) {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate
  }
  return null
}

function browsers() {
  const only = (process.env.NEXORA_BENCH_BROWSERS || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  const nexora = path.join(root, 'dist', 'win-unpacked', 'Nexora.exe')
  const edge = findExecutable([
    path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  ])
  const chrome = findExecutable([
    path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')
  ])
  const list = [
    { id: 'nexora', label: 'Nexora (paketli)', exe: nexora },
    { id: 'edge', label: 'Microsoft Edge', exe: edge },
    { id: 'chrome', label: 'Google Chrome', exe: chrome }
  ]
  for (const item of list) {
    item.available = !!item.exe && fs.existsSync(item.exe)
    item.version = item.available ? fileVersion(item.exe) : null
  }
  return only.length ? list.filter((item) => only.includes(item.id)) : list
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolve(address && address.port))
    })
  })
}

function launchArgs(browser, port, userDataDir) {
  const common = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--window-size=1280,800',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-sync',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-features=CalculateNativeWinOcclusion'
  ]
  if (browser.id === 'nexora') return common
  return [...common, '--new-window', 'about:blank']
}

function killTree(pid) {
  if (!pid) return
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
}

function cleanDir(dir) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
      return
    } catch {
      const wait = new Int32Array(new SharedArrayBuffer(4))
      Atomics.wait(wait, 0, 0, 250)
    }
  }
}

async function waitForPage(port) {
  const base = `http://127.0.0.1:${port}`
  return waitFor(async () => {
    const targets = await getJSON(`${base}/json/list`)
    const page = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl)
    if (!page) return null
    const ws = await connect(page.webSocketDebuggerUrl)
    try {
      const ready = await evaluate(ws, `document.readyState === 'complete' && !!document.body`, 10000)
      return ready ? page : null
    } finally {
      closeWS(ws)
    }
  }, launchTimeoutMs, 'sayfa hedefi')
}

async function launch(browser, label) {
  const port = await freePort()
  if (!port) throw new Error('Boş CDP portu bulunamadı')
  const userDataDir = path.join(tempRoot, `${browser.id}-${label}-${port}`)
  fs.mkdirSync(userDataDir, { recursive: true })
  const child = spawn(browser.exe, launchArgs(browser, port, userDataDir), {
    cwd: root,
    env: { ...process.env },
    windowsHide: true,
    stdio: 'ignore'
  })
  const base = `http://127.0.0.1:${port}`
  try {
    await waitFor(async () => {
      await getJSON(`${base}/json/version`)
      return true
    }, launchTimeoutMs, 'CDP sunucusu')
    const page = await waitForPage(port)
    const version = await getJSON(`${base}/json/version`)
    const browserWs = await connect(version.webSocketDebuggerUrl)
    return { browser, port, base, userDataDir, child, page, version, browserWs }
  } catch (error) {
    killTree(child.pid)
    cleanDir(userDataDir)
    throw error
  }
}

function stop(instance) {
  if (!instance) return
  if (instance.browserWs) closeWS(instance.browserWs)
  killTree(instance.child && instance.child.pid)
  cleanDir(instance.userDataDir)
}

function startFixtureServer() {
  const server = http.createServer((req, res) => {
    let parsed = null
    try { parsed = new URL(req.url || '/', fixtureOrigin) } catch { parsed = null }
    if (!parsed) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('geçersiz istek')
      return
    }
    if (parsed.pathname === '/favicon.ico') {
      res.writeHead(204)
      res.end()
      return
    }
    const match = parsed.pathname.match(/^\/bench\/(blank|dom|js|canvas|layout)$/)
    if (!match) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('bulunamadı')
      return
    }
    const token = parsed.searchParams.get('token') || ''
    const page = benchmarkPage(match[1], token)
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    })
    res.end(page)
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      fixtureOrigin = `http://127.0.0.1:${server.address().port}`
      fixtureServer = server
      resolve(server)
    })
  })
}

function benchPrelude(token) {
  return `
    window.__bench = { token: ${JSON.stringify(token)}, status: 'idle', result: null, error: null }
    function __benchFail(err) {
      window.__bench.error = String(err && err.stack ? err.stack : err)
      window.__bench.status = 'error'
    }
  `
}

function benchmarkPage(name, token) {
  const duration = durationMs
  if (name === 'blank') {
    return `<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Nexora benchmark</title></head>
<body style="margin:0;background:#111;color:#eee;font:14px system-ui">
<script>${benchPrelude(token)}</script>
</body></html>`
  }

  if (name === 'dom') {
    return `<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>DOM güncelleme</title>
<style>
  body { margin: 0; background: #111; color: #eee; font: 13px system-ui; }
  #root { padding: 8px; }
  .row { padding: 2px 0; border-bottom: 1px solid #2a2a2a; white-space: nowrap; }
</style></head>
<body><div id="root"></div>
<script>
${benchPrelude(token)}
window.addEventListener('load', function () {
  try {
    var root = document.getElementById('root')
    var rows = []
    for (var i = 0; i < 300; i++) {
      var row = document.createElement('div')
      row.className = 'row'
      row.textContent = 'satır ' + i
      root.appendChild(row)
      rows.push(row)
    }
    var duration = ${duration}
    var ops = 0
    var start = performance.now()
    function step() {
      for (var i = 0; i < rows.length; i++) {
        rows[i].textContent = 'satır ' + (ops + i)
        ops++
      }
      var elapsed = performance.now() - start
      if (elapsed < duration) {
        setTimeout(step, 0)
      } else {
        window.__bench.result = { ops: ops, ms: elapsed, opsPerSec: Math.round(ops / (elapsed / 1000)) }
        window.__bench.status = 'done'
      }
    }
    step()
  } catch (err) { __benchFail(err) }
})
</script></body></html>`
  }

  if (name === 'js') {
    return `<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>JS hesaplama</title>
<style>body { margin: 0; background: #111; color: #eee; font: 13px system-ui; padding: 12px; }</style>
</head><body><p>JS hesaplama sürüyor…</p>
<script>
${benchPrelude(token)}
window.addEventListener('load', function () {
  try {
    var duration = ${duration}
    var sinks = new Float64Array(64)
    var letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    function work() {
      var acc = 0
      for (var i = 0; i < 200000; i++) {
        acc = (acc + i * 3) % 1000003
        acc = Math.imul(acc ^ (acc >>> 3), 0x9e3779b1) >>> 0
      }
      for (var j = 0; j < sinks.length; j++) sinks[j] = acc + j
      var text = ''
      for (var k = 0; k < 50; k++) text += letters.charAt((acc + k) % letters.length)
      var list = [5, 3, 8, 1, 9, 2, 7, 4, 6, 0]
      list.sort(function (a, b) { return a - b })
      return acc + text.length + list[0]
    }
    var start = performance.now()
    var calls = 0
    var checksum = 0
    while (performance.now() - start < duration) {
      checksum += work()
      calls++
    }
    var elapsed = performance.now() - start
    window.__bench.result = {
      calls: calls,
      ms: elapsed,
      score: Math.round((calls * 200000) / (elapsed / 1000)),
      checksum: checksum
    }
    window.__bench.status = 'done'
  } catch (err) { __benchFail(err) }
})
</script></body></html>`
  }

  if (name === 'canvas') {
    return `<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Canvas çizim</title>
<style>body { margin: 0; background: #111; } canvas { display: block; width: 800px; height: 600px; }</style>
</head><body><canvas id="c" width="800" height="600"></canvas>
<script>
${benchPrelude(token)}
window.addEventListener('load', function () {
  try {
    var canvas = document.getElementById('c')
    var ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2D bağlamı açılamadı')
    var w = canvas.width
    var h = canvas.height
    var duration = ${duration}
    var frames = 0
    var shapes = 0
    var start = performance.now()
    function frame() {
      ctx.fillStyle = '#111'
      ctx.fillRect(0, 0, w, h)
      for (var i = 0; i < 200; i++) {
        var x = (i * 37 + frames * 7) % w
        var y = (i * 53 + frames * 11) % h
        ctx.fillStyle = 'hsl(' + ((i * 13) % 360) + ' 80% 60%)'
        ctx.beginPath()
        ctx.arc(x, y, 10, 0, Math.PI * 2)
        ctx.fill()
        shapes++
      }
      frames++
      var elapsed = performance.now() - start
      if (elapsed < duration) {
        requestAnimationFrame(frame)
      } else {
        window.__bench.result = {
          frames: frames,
          shapes: shapes,
          ms: elapsed,
          fps: Math.round((frames / (elapsed / 1000)) * 10) / 10,
          shapesPerSec: Math.round(shapes / (elapsed / 1000))
        }
        window.__bench.status = 'done'
      }
    }
    requestAnimationFrame(frame)
  } catch (err) { __benchFail(err) }
})
</script></body></html>`
  }

  return `<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Yerleşim</title>
<style>
  body { margin: 0; background: #111; color: #eee; font: 13px system-ui; }
  #root { padding: 8px; }
  .row { border-bottom: 1px solid #2a2a2a; overflow: hidden; }
</style></head>
<body><div id="root"></div>
<script>
${benchPrelude(token)}
window.addEventListener('load', function () {
  try {
    var root = document.getElementById('root')
    var rows = []
    for (var i = 0; i < 200; i++) {
      var row = document.createElement('div')
      row.className = 'row'
      row.textContent = 'yerleşim ' + i
      row.style.height = '30px'
      root.appendChild(row)
      rows.push(row)
    }
    var duration = ${duration}
    var ops = 0
    var start = performance.now()
    while (performance.now() - start < duration) {
      for (var j = 0; j < rows.length; j++) {
        rows[j].style.height = (20 + ((ops + j) % 40)) + 'px'
        if (rows[j].offsetHeight > 0) ops++
      }
    }
    var elapsed = performance.now() - start
    window.__bench.result = { ops: ops, ms: elapsed, opsPerSec: Math.round(ops / (elapsed / 1000)) }
    window.__bench.status = 'done'
  } catch (err) { __benchFail(err) }
})
</script></body></html>`
}

async function closeFixtureServer() {
  if (!fixtureServer) return
  const server = fixtureServer
  fixtureServer = null
  try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections() } catch { /* yoksay */ }
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 2000)
    server.close(() => { clearTimeout(timer); resolve() })
  })
}

async function waitForTargetByToken(instance, token, timeoutMs) {
  return waitFor(async () => {
    const targets = await getJSON(`${instance.base}/json/list`)
    return targets.find((item) =>
      item.type === 'page' && item.webSocketDebuggerUrl && String(item.url || '').includes(token)
    ) || null
  }, timeoutMs, `benchmark hedefi (${token.slice(0, 18)})`)
}

async function waitForBridgePage(instance) {
  return waitFor(async () => {
    const targets = await getJSON(`${instance.base}/json/list`)
    for (const page of targets.filter((item) => item.type === 'page' && item.webSocketDebuggerUrl)) {
      let ws = null
      try {
        ws = await connect(page.webSocketDebuggerUrl)
        const ready = await evaluate(ws, `typeof window.nexora === 'object' && typeof window.nexora.createTab === 'function'`, 5000)
        if (ready) return { page, ws }
      } catch { /* sayfa henüz yükleniyor */ }
      if (ws) closeWS(ws)
    }
    return null
  }, 15000, 'Nexora createTab köprüsü')
}

async function createWorkTab(instance) {
  const token = `work-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const url = `${fixtureOrigin}/bench/blank?token=${encodeURIComponent(token)}`
  let target = null

  if (instance.browser.id !== 'nexora') {
    try {
      const created = await call(instance.browserWs, 'Target.createTarget', {
        url,
        newWindow: false,
        background: false
      }, 10000)
      if (created && created.targetId) {
        target = await waitForTargetByToken(instance, token, 15000)
      }
    } catch { /* köprüye düş */ }
  }

  if (!target) {
    const bridge = await waitForBridgePage(instance)
    try {
      await evaluate(bridge.ws, `window.nexora.createTab({ url: ${JSON.stringify(url)} })`, 10000)
    } finally {
      closeWS(bridge.ws)
    }
    target = await waitForTargetByToken(instance, token, 15000)
  }

  const ws = await connect(target.webSocketDebuggerUrl)
  try {
    await call(ws, 'Page.enable', {}, 5000)
  } catch { /* bazı sürümlerde gerekmez */ }
  return { target, ws, token }
}

async function closeWorkTab(instance, tab) {
  if (!tab) return
  closeWS(tab.ws)
  try {
    await call(instance.browserWs, 'Target.closeTarget', { targetId: tab.target.id }, 5000)
  } catch { /* sekme zaten kapanmış olabilir */ }
}

async function waitForBenchDone(ws, token, timeoutMs) {
  const until = Date.now() + timeoutMs
  let last = null
  while (Date.now() < until) {
    try {
      const state = await evaluateJSON(ws, `JSON.stringify({
        token: window.__bench && window.__bench.token,
        status: window.__bench && window.__bench.status,
        error: window.__bench && window.__bench.error
      })`, timeoutMs)
      if (state && state.token === token) {
        if (state.status === 'done') return
        if (state.status === 'error') throw new Error(state.error || 'benchmark hatası')
      }
      last = state
    } catch (error) {
      if (/benchmark hatası/.test(error.message)) throw error
      last = error.message || String(error)
    }
    await sleep(200)
  }
  throw new Error(`benchmark zaman aşımı (${last ? JSON.stringify(last) : 'durum yok'})`)
}

async function runBenchmark(instance, tab, benchmark, runIndex) {
  const token = `${benchmark.id}-${runIndex}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const url = `${fixtureOrigin}/bench/${benchmark.id}?token=${encodeURIComponent(token)}`
  const navigation = await call(tab.ws, 'Page.navigate', { url }, 15000)
  if (navigation && navigation.errorText) throw new Error(navigation.errorText)
  await waitForBenchDone(tab.ws, token, benchmarkTimeoutMs)
  const result = await evaluateJSON(tab.ws, `JSON.stringify(window.__bench.result)`, 30000)
  const value = Number(result && result[benchmark.metric])
  if (!Number.isFinite(value)) {
    throw new Error(`geçersiz ${benchmark.metric} değeri: ${JSON.stringify(result)}`)
  }
  return { value, result }
}

async function measureBrowser(browser) {
  const instance = await launch(browser, 'bench')
  let tab = null
  const measured = {}
  try {
    tab = await createWorkTab(instance)
    for (const benchmark of BENCHMARKS) {
      const samples = []
      const errors = []
      for (let runIndex = 1; runIndex <= runs; runIndex++) {
        if (!tab || tab.ws.readyState !== WebSocket.OPEN) {
          if (tab) await closeWorkTab(instance, tab)
          tab = await createWorkTab(instance)
        }
        try {
          const { value } = await runBenchmark(instance, tab, benchmark, runIndex)
          samples.push(value)
        } catch (error) {
          errors.push({ run: runIndex, error: error.message || String(error) })
          try { await call(tab.ws, 'Page.navigate', { url: 'about:blank' }, 5000) } catch { /* yoksay */ }
        }
      }
      if (!samples.length) {
        measured[benchmark.id] = {
          available: false,
          reason: errors[0] ? errors[0].error : 'ölçüm alınamadı',
          errors
        }
        continue
      }
      measured[benchmark.id] = {
        available: true,
        metric: benchmark.metric,
        unit: benchmark.unit,
        score: median(samples),
        min: Math.min(...samples),
        max: Math.max(...samples),
        samples,
        errors
      }
    }
  } finally {
    await closeWorkTab(instance, tab)
    stop(instance)
  }
  return measured
}

function withIndexes(results) {
  const available = results.filter((item) => item.available && item.benchmarks)
  const baseline = available.find((item) => item.id === 'nexora') || available[0]
  for (const item of results) {
    if (!item.available || !item.benchmarks) {
      item.index = null
      continue
    }
    const source = baseline && baseline.benchmarks
    const ratios = []
    for (const benchmark of BENCHMARKS) {
      const base = source && source[benchmark.id]
      const live = item.benchmarks[benchmark.id]
      if (base && base.available && live && live.available && base.score > 0) {
        ratios.push(live.score / base.score)
      }
    }
    item.index = ratios.length ? round(geometricMean(ratios) * 100, 1) : null
  }
  return baseline ? baseline.id : null
}

function markdownReport(report) {
  const available = report.results.filter((item) => item.available)
  const lines = []
  lines.push('# Nexora standart benchmark seti')
  lines.push('')
  lines.push(`> Ölçüm tarihi: ${report.environment.measuredAt} · ${report.environment.nexoraVersion ? `Nexora ${report.environment.nexoraVersion}` : 'Nexora ölçülmedi'} · ${report.environment.os}`)
  lines.push('')
  lines.push('Bu rapor `npm run bench:standard` ile aynı makinede, geçici profillerle, harici ağ ve eklenti olmadan üretilmiştir. Tüm sayılar **yüksek daha iyidir**. Dizin, varsa Nexora; yoksa ilk ölçülen tarayıcı 100 kabul edilerek hesaplanır.')
  lines.push('')
  lines.push('| Tarayıcı | Durum | Sürüm / not |')
  lines.push('| --- | --- | --- |')
  for (const item of report.results) {
    if (item.available) {
      lines.push(`| ${item.label} | ölçüldü | ${item.version || '-'} |`)
    } else {
      lines.push(`| ${item.label} | ölçülmedi | ${item.reason || 'yürütülebilir dosya bulunamadı'} |`)
    }
  }
  lines.push('')
  lines.push('## Yöntem')
  lines.push('')
  lines.push(`- Her senaryo ${report.config.runs} kez, her tekrar için sayfa yeniden yüklenerek ${report.config.durationMs} ms boyunca çalıştırıldı; tabloda medyan kullanılır.`)
  lines.push('- Senaryolar yerel bir HTTP fixture sunucusundan gelir; dış ağ isteği, eklenti ve gerçek kullanıcı profili yoktur.')
  lines.push('- **DOM güncelleme:** 300 satırın her turda yeniden yazılması; işlem/sn.')
  lines.push('- **JS hesaplama:** tam sayı, tipik dizi, metin ve sıralama iş yükü; puan (yaklaşık iç işlem/sn).')
  lines.push('- **Canvas çizim:** kare başına 200 daire; FPS.')
  lines.push('- **Yerleşim (layout):** 200 satırda yazma/okuma dönüşümlü zorunlu yerleşim; işlem/sn.')
  lines.push('- Arka plan zamanlayıcı ve pencere kısıtlamaları Chromium anahtarlarıyla azaltıldı; yine de sonuçlar pencere görünürlüğüne ve vsync’e duyarlıdır.')
  lines.push('')
  lines.push('## Sonuçlar')
  lines.push('')
  lines.push('| Tarayıcı | DOM (işlem/sn) | JS (puan) | Canvas (FPS) | Yerleşim (işlem/sn) | Dizin |')
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: |')
  for (const item of report.results) {
    if (!item.available) {
      lines.push(`| ${item.label} | — | — | — | — | — |`)
      continue
    }
    const cells = BENCHMARKS.map((benchmark) => {
      const result = item.benchmarks[benchmark.id]
      return result && result.available ? formatNumber(result.score) : 'ölçülmedi'
    })
    lines.push(`| ${item.label} | ${cells.join(' | ')} | ${item.index == null ? '—' : formatNumber(item.index)} |`)
  }
  lines.push('')
  lines.push('## Yorum')
  lines.push('')
  for (const benchmark of BENCHMARKS) {
    let best = null
    for (const item of available) {
      const result = item.benchmarks[benchmark.id]
      if (!result || !result.available) continue
      if (!best || result.score > best.result.score) best = { item, result }
    }
    if (best) {
      lines.push(`- En yüksek ${benchmark.label}: **${best.item.label}** (${formatNumber(best.result.score)} ${benchmark.unit}).`)
    }
  }
  if (report.baselineId) {
    lines.push(`- Göreli dizin tabanı: **${report.results.find((item) => item.id === report.baselineId)?.label || report.baselineId}** = 100.`)
  }
  lines.push('')
  lines.push('## Sınırlar')
  lines.push('')
  lines.push('- Bu set resmî Speedometer, JetStream veya MotionMark sonuçları değildir; aynı fikirlere dayanan yerel ve tekrarlanabilir sentetik bir settir.')
  lines.push('- Tek makine ve tek oturum; arka plan yükleri, güç profili ve sürücüler sonuçları değiştirir.')
  lines.push('- Canvas FPS’i pencere görünürlüğüne ve vsync’e bağlıdır; CI ortamında dalgalanabilir.')
  lines.push('- JS ve yerleşim senaryoları tek iş parçacığında çalışır; tarayıcıların süreç/izolasyon mimarisi tam yansıtılmaz.')
  lines.push('- Sonuçlar genel bir ürün sıralaması değildir; aynı makinede tekrarlanan turlar arasındaki farkı gösterir.')
  lines.push('')
  lines.push(`Ham veri: [\`benchmark-seti.json\`](benchmark-seti.json) · betik: [\`scripts/benchmark-suite.js\`](../scripts/benchmark-suite.js)`)
  lines.push('')
  return lines.join('\n')
}

async function cleanup() {
  for (const ws of sockets.slice()) {
    try { ws.close() } catch { /* yoksay */ }
  }
  sockets.length = 0
  await closeFixtureServer()
  cleanDir(tempRoot)
}

async function main() {
  const list = browsers()
  const nexora = list.find((item) => item.id === 'nexora')
  if (nexora && !nexora.available) {
    throw new Error('Paketlenmiş Nexora bulunamadı; önce `npm run dist:dir` çalıştırın')
  }
  const available = list.filter((item) => item.available)
  if (!available.length) {
    throw new Error('Ölçülecek tarayıcı bulunamadı; `NEXORA_BENCH_BROWSERS` değerini denetleyin')
  }
  fs.mkdirSync(tempRoot, { recursive: true })
  fs.mkdirSync(artifactDir, { recursive: true })
  await startFixtureServer()

  const report = {
    environment: {
      measuredAt: new Date().toISOString(),
      os: `${os.platform()} ${os.release()} (${os.arch()})`,
      cpuModel: ((os.cpus()[0] && os.cpus()[0].model) || 'bilinmiyor').trim(),
      logicalCores: os.cpus().length,
      totalMemoryGiB: round(os.totalmem() / 1073741824, 2),
      nodeVersion: process.version,
      nexoraVersion: nexora ? nexora.version : null,
      note: 'Makine adı, kullanıcı adı ve mutlak profil yolu rapora yazılmaz.'
    },
    config: {
      runs,
      durationMs,
      benchmarks: BENCHMARKS.map((benchmark) => ({
        id: benchmark.id,
        label: benchmark.label,
        unit: benchmark.unit,
        metric: benchmark.metric,
        description: benchmark.description
      })),
      flags: 'geçici profil, eklenti yok, arka plan ağı kapalı, arka plan kısıtlamaları azaltıldı'
    },
    browsers: list.map((item) => ({
      id: item.id,
      label: item.label,
      available: item.available,
      version: item.version
    })),
    baselineId: null,
    results: []
  }

  console.log(`Benchmark: ${available.map((item) => item.label).join(', ')}`)
  for (const browser of available) {
    console.log(`  ${browser.label}: ölçüm başlıyor`)
    try {
      const benchmarks = await measureBrowser(browser)
      const measured = BENCHMARKS
        .filter((benchmark) => benchmarks[benchmark.id] && benchmarks[benchmark.id].available)
        .map((benchmark) => `${benchmark.label} ${formatNumber(benchmarks[benchmark.id].score)}`)
      report.results.push({
        id: browser.id,
        label: browser.label,
        version: browser.version,
        available: true,
        benchmarks,
        index: null
      })
      console.log(`  ${browser.label}: ${measured.length ? measured.join(' · ') : 'hiçbir senaryo ölçülemedi'}`)
    } catch (error) {
      report.results.push({
        id: browser.id,
        label: browser.label,
        available: false,
        reason: error.message || String(error)
      })
      console.log(`  ${browser.label}: ölçülemedi — ${error.message || error}`)
    }
  }

  for (const browser of list.filter((item) => !item.available)) {
    report.results.push({
      id: browser.id,
      label: browser.label,
      available: false,
      reason: 'Bu makinede yürütülebilir dosya bulunamadı'
    })
  }

  report.baselineId = withIndexes(report.results)

  const stamp = report.environment.measuredAt.replace(/[:.]/g, '-')
  const artifactPath = path.join(artifactDir, `benchmark-standard-${stamp}.json`)
  fs.writeFileSync(latestArtifactPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
  fs.writeFileSync(artifactPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
  if (writeDocs) {
    fs.mkdirSync(docDir, { recursive: true })
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
    fs.writeFileSync(mdPath, markdownReport(report), 'utf8')
  }

  console.log('\nNexora standart benchmark seti')
  for (const item of report.results) {
    if (!item.available) {
      console.log(`  ${item.label}: ölçülmedi — ${item.reason}`)
      continue
    }
    const parts = BENCHMARKS.map((benchmark) => {
      const result = item.benchmarks[benchmark.id]
      return `${benchmark.label} ${result && result.available ? formatNumber(result.score) : '—'}`
    })
    console.log(`  ${item.label}: ${parts.join(' · ')} · dizin ${item.index == null ? '—' : formatNumber(item.index)}`)
  }
  console.log(`\nVeri: ${path.relative(root, latestArtifactPath)}`)
  if (writeDocs) console.log(`Rapor: ${path.relative(root, mdPath)}`)

  const primaryResult = report.results.find((item) => item.id === 'nexora' && item.available) ||
    report.results.find((item) => item.available)
  const anyMeasured = report.results.some((item) =>
    item.available && BENCHMARKS.some((benchmark) => item.benchmarks && item.benchmarks[benchmark.id] && item.benchmarks[benchmark.id].available)
  )
  if (!primaryResult || !anyMeasured) {
    console.error('\nSONUÇ: FAIL — hiçbir benchmark senaryosu ölçülemedi')
    process.exitCode = 1
    return
  }
  const missing = BENCHMARKS.filter((benchmark) => {
    const result = primaryResult.benchmarks[benchmark.id]
    return !result || !result.available
  })
  if (missing.length) {
    console.log(`\nSONUÇ: PASS (uyarı) — şu senaryolar ölçülemedi: ${missing.map((item) => item.label).join(', ')}`)
  } else {
    console.log('\nSONUÇ: PASS — tüm benchmark senaryoları ölçüldü')
  }
}

main().catch((error) => {
  console.error('Benchmark başarısız:', error.message || error)
  process.exitCode = 1
}).finally(cleanup)
