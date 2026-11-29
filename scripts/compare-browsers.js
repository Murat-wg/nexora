'use strict'

/* Nexora, Edge ve varsa Chrome için tekrarlanabilir karşılaştırma ölçümü.
   Soğuk açılış, N sekme belleği ve sabit yükte CPU ölçer; sonuçları
   docs/performans-karsilastirma.md ve .json dosyalarına yazar.

   Kullanım:
     node scripts/compare-browsers.js
     NEXORA_COMPARE_TABS=30 NEXORA_COMPARE_SECONDS=15 node scripts/compare-browsers.js
     NEXORA_COMPARE_BROWSERS=nexora NEXORA_COMPARE_STARTUP_RUNS=1 node scripts/compare-browsers.js

   Ölçüm yereldir: geçici profiller, harici ağ yok, eklenti yok. */

const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')

const root = path.join(__dirname, '..')
const tempRoot = path.join(os.tmpdir(), 'opencode', `nexora-compare-${process.pid}-${Date.now()}`)
const artifactDir = path.join(root, 'artifacts', 'performance')
const docDir = path.join(root, 'docs')
const mdPath = path.join(docDir, 'performans-karsilastirma.md')
const jsonPath = path.join(docDir, 'performans-karsilastirma.json')

const startupRuns = positiveInt(process.env.NEXORA_COMPARE_STARTUP_RUNS, 3, 1, 10)
const tabCount = positiveInt(process.env.NEXORA_COMPARE_TABS, 20, 1, 100)
const holdSeconds = positiveInt(process.env.NEXORA_COMPARE_SECONDS, 10, 1, 120)
const workloadRuns = positiveInt(process.env.NEXORA_COMPARE_WORKLOAD_RUNS, 3, 1, 10)
const memoryTargetMiB = positiveInt(process.env.NEXORA_MEMORY_TARGET_MIB, 90, 1, 1024)
const memoryToleranceMiB = positiveInt(process.env.NEXORA_MEMORY_TOLERANCE_MIB, 4, 0, 64)
/* Çalışma kümesi işletim sistemi tarafından kırpılıp önbelleklendiği için
   tekrarlar arası ±4 MiB kayıyor. Özel bayt (commit) bu gürültüden etkilenmez;
   90 MiB çalışma kümesinin yaklaşık %25'i olan 24 MiB eşik kullanılır. */
const privateTargetMiB = positiveInt(process.env.NEXORA_PRIVATE_TARGET_MIB, 24, 1, 1024)
const privateToleranceMiB = positiveInt(process.env.NEXORA_PRIVATE_TOLERANCE_MIB, 2, 0, 64)
const writeDocs = process.env.NEXORA_COMPARE_NO_DOCS !== '1'
const launchTimeoutMs = 30000
const sockets = []
let fixtureServer = null
let fixtureOrigin = 'http://127.0.0.1'
let seq = 1

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function positiveInt(value, fallback, min, max) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback
  return Math.round(parsed)
}

function round(value, digits = 2) {
  return Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null
}

function mib(bytes) {
  return Number.isFinite(bytes) ? round(bytes / 1048576) : null
}

function median(values) {
  const clean = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b)
  if (!clean.length) return null
  const middle = Math.floor(clean.length / 2)
  return clean.length % 2 ? clean[middle] : round((clean[middle - 1] + clean[middle]) / 2)
}

function min(values) {
  const clean = values.filter((value) => Number.isFinite(value))
  return clean.length ? round(Math.min(...clean)) : null
}

function max(values) {
  const clean = values.filter((value) => Number.isFinite(value))
  return clean.length ? round(Math.max(...clean)) : null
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
  const only = (process.env.NEXORA_COMPARE_BROWSERS || '')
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
    { id: 'nexora', label: 'Nexora (paketli)', exe: nexora, color: '#5b6cff' },
    { id: 'edge', label: 'Microsoft Edge', exe: edge, color: '#0f7fbf' },
    { id: 'chrome', label: 'Google Chrome', exe: chrome, color: '#d94841' }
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

function call(ws, method, params = {}, timeoutMs = 15000) {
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

async function evaluate(ws, expression) {
  const result = await call(ws, 'Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  })
  if (!result) return null
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'Runtime.evaluate hatası')
  const value = result.result
  if (!value) return null
  if ('value' in value) return value.value
  if ('description' in value) return value.description
  return null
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

async function waitForPage(port) {
  const base = `http://127.0.0.1:${port}`
  return waitFor(async () => {
    const targets = await getJSON(`${base}/json/list`)
    const page = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl)
    if (!page) return null
    const ws = await connect(page.webSocketDebuggerUrl)
    const ready = await evaluate(ws, `document.readyState === 'complete' && !!document.body`)
    closeWS(ws)
    return ready ? page : null
  }, launchTimeoutMs, 'sayfa hedefi')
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
    '--disable-sync'
  ]
  if (browser.id === 'nexora') return common
  return [...common, '--new-window', 'about:blank']
}

async function launch(browser, label) {
  const port = await freePort()
  if (!port) throw new Error('Boş CDP portu bulunamadı')
  const userDataDir = path.join(tempRoot, `${browser.id}-${label}-${port}`)
  fs.mkdirSync(userDataDir, { recursive: true })
  const startedAt = Date.now()
  const child = spawn(browser.exe, launchArgs(browser, port, userDataDir), {
    cwd: root,
    env: { ...process.env },
    windowsHide: true,
    stdio: 'ignore'
  })
  const base = `http://127.0.0.1:${port}`
  let cdpMs = null
  try {
    await waitFor(async () => {
      const version = await getJSON(`${base}/json/version`)
      if (!version) return false
      if (cdpMs === null) cdpMs = Date.now() - startedAt
      return true
    }, launchTimeoutMs, 'CDP sunucusu')
    const page = await waitForPage(port)
    const version = await getJSON(`${base}/json/version`)
    return {
      browser,
      port,
      base,
      userDataDir,
      child,
      page,
      version,
      cdpMs: round(cdpMs),
      startupMs: Date.now() - startedAt
    }
  } catch (error) {
    killTree(child.pid)
    cleanDir(userDataDir)
    throw error
  }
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
      sleepSync(250)
    }
  }
}

function sleepSync(ms) {
  const wait = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(wait, 0, 0, ms)
}

function stop(instance) {
  killTree(instance.child && instance.child.pid)
  cleanDir(instance.userDataDir)
}

async function processTree(rootPid) {
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
$all = @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,KernelModeTime,UserModeTime,WorkingSetSize,PageFileUsage)
$map = @{}
foreach ($p in $all) { $map[[int]$p.ProcessId] = $p }
$queue = New-Object 'System.Collections.Generic.Queue[int]'
$queue.Enqueue([int]${rootPid})
$seen = New-Object 'System.Collections.Generic.HashSet[int]'
$rows = @()
while ($queue.Count -gt 0) {
  $id = $queue.Dequeue()
  if (-not $seen.Add($id)) { continue }
  $p = $map[$id]
  if ($null -eq $p) { continue }
  $rows += [pscustomobject]@{
    pid = [int]$p.ProcessId
    parent = [int]$p.ParentProcessId
    name = [string]$p.Name
    ws = [int64]$p.WorkingSetSize
    private = [int64]([int64]$p.PageFileUsage * 1024)
    cpu100ns = [int64]([int64]$p.KernelModeTime + [int64]$p.UserModeTime)
  }
  foreach ($c in $all) { if ([int]$c.ParentProcessId -eq $id) { $queue.Enqueue([int]$c.ProcessId) } }
}
@($rows) | ConvertTo-Json -Compress -Depth 3
`
  const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  })
  if (result.status !== 0) throw new Error(result.stderr || 'Süreç ağacı okunamadı')
  const raw = (result.stdout || '').replace(/^\uFEFF/, '').trim()
  if (!raw) return []
  const parsed = JSON.parse(raw)
  return Array.isArray(parsed) ? parsed : [parsed]
}

function sumRows(rows, selector) {
  return rows.reduce((total, row) => total + (Number(selector(row)) || 0), 0)
}

function startFixtureServer() {
  const server = http.createServer((req, res) => {
    let label = 'sekme'
    try { label = decodeURIComponent(new URL(req.url || '/', fixtureOrigin).pathname) } catch { /* yoksay */ }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(`<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><title>${label}</title></head>
<body>
  <h1>Nexora karşılaştırma örneği</h1>
  <div id="kutu"></div><span id="sayac">0</span>
  <script>
    var kutu = document.getElementById('kutu')
    for (var i = 0; i < 60; i++) {
      var dugum = document.createElement('span')
      dugum.textContent = 'düğüm ' + i
      kutu.appendChild(dugum)
    }
    var sayac = 0
    setInterval(function () {
      document.getElementById('sayac').textContent = String(++sayac)
    }, 1000)
  </script>
</body></html>`)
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

async function browserWS(instance) {
  const version = await getJSON(`${instance.base}/json/version`)
  if (!version.webSocketDebuggerUrl) throw new Error('Tarayıcı WebSocket adresi yok')
  return connect(version.webSocketDebuggerUrl)
}

async function fixtureTargets(instance) {
  const targets = await getJSON(`${instance.base}/json/list`)
  return targets.filter((item) =>
    item.type === 'page' && item.url.startsWith(fixtureOrigin) && item.webSocketDebuggerUrl
  )
}

async function waitForFixtures(instance, count) {
  return waitFor(async () => {
    const targets = await fixtureTargets(instance)
    return targets.length >= count ? targets : null
  }, 20000, `${count} fixture sekmesi`)
}

async function readMetric(ws, name) {
  /* Tek bir yavaş CDP yanıtı tüm karşılaştırmayı düşürmesin. */
  let last = null
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const result = await call(ws, 'Performance.getMetrics', {}, 8000)
      const item = ((result && result.metrics) || []).find((entry) => entry && entry.name === name)
      return item && Number.isFinite(item.value) ? item.value : null
    } catch (error) {
      last = error
      if (ws.readyState !== WebSocket.OPEN) break
      await sleep(250 * attempt)
    }
  }
  console.warn(`  uyarı: ${name} okunamadı (${last && last.message ? last.message : last})`)
  return null
}

async function waitForBridgePage(instance) {
  return waitFor(async () => {
    const targets = await getJSON(`${instance.base}/json/list`)
    const pages = targets.filter((item) => item.type === 'page' && item.webSocketDebuggerUrl)
    for (const page of pages) {
      let ws = null
      try {
        ws = await connect(page.webSocketDebuggerUrl)
        const ready = await evaluate(ws, `typeof window.nexora === 'object' && typeof window.nexora.createTab === 'function'`)
        if (ready) return { page, ws }
      } catch { /* sayfa henüz yükleniyor */ }
      if (ws) closeWS(ws)
    }
    return null
  }, 15000, 'Nexora createTab köprüsü')
}

async function openTabs(instance) {
  const ws = await browserWS(instance)
  const urlFor = (index) => `${fixtureOrigin}/sekme-${index}`
  let mode = 'cdp'
  try {
    for (let index = 1; index <= tabCount; index++) {
      await call(ws, 'Target.createTarget', { url: urlFor(index), newWindow: false, background: false })
    }
  } catch (error) {
    mode = 'bridge'
  }
  if (mode === 'bridge') {
    let bridge = null
    try {
      bridge = await waitForBridgePage(instance)
      const existing = new Set((await fixtureTargets(instance)).map((item) => item.url))
      for (let index = 1; index <= tabCount; index++) {
        const url = urlFor(index)
        if (existing.has(url)) continue
        await evaluate(bridge.ws, `window.nexora.createTab({ url: ${JSON.stringify(url)} })`)
      }
    } catch (error) {
      closeWS(ws)
      throw new Error(`CDP Target.createTarget ve Nexora köprüsü kullanılamadı: ${error.message || error}`)
    } finally {
      if (bridge) closeWS(bridge.ws)
    }
  }
  closeWS(ws)
  const targets = await waitForFixtures(instance, tabCount)
  return { mode, opened: targets.length }
}

async function measureStartup(browser) {
  const runs = []
  for (let index = 1; index <= startupRuns; index++) {
    const instance = await launch(browser, `acilis-${index}`)
    try {
      runs.push({
        run: index,
        cdpMs: round(instance.cdpMs),
        startupMs: round(instance.startupMs),
        browser: (instance.version && instance.version.Browser) || null
      })
    } finally {
      stop(instance)
    }
  }
  return {
    runs,
    startupMsMedian: median(runs.map((item) => item.startupMs)),
    startupMsMin: min(runs.map((item) => item.startupMs)),
    startupMsMax: max(runs.map((item) => item.startupMs))
  }
}

async function processInfoMap(instance) {
  try {
    const ws = await browserWS(instance)
    let info = null
    try { info = await call(ws, 'SystemInfo.getProcessInfo') } finally { closeWS(ws) }
    const map = new Map()
    for (const item of (info && info.processInfo) || []) {
      if (item && Number.isFinite(item.id)) map.set(Number(item.id), item.type || 'unknown')
    }
    return map
  } catch {
    return new Map()
  }
}

async function measureWorkload(browser, label = 'yuk') {
  const instance = await launch(browser, label)
  let sampleWS = null
  try {
    /* Nexora'nın kendi arayüz renderer'ları sekme sayısına karışmasın: aynı
       örnekte, sekmeler açılmadan önceki boş durum ayrıca ölçülür. */
    await sleep(1500)
    const idleRows = await processTree(instance.child.pid)
    const opened = await openTabs(instance)
    await sleep(2000)
    const targets = await waitForFixtures(instance, tabCount)
    sampleWS = await connect(targets[0].webSocketDebuggerUrl)
    try { await call(sampleWS, 'Performance.enable', {}, 8000) } catch { /* ölçüm yine de sürer */ }

    const jsHeaps = []
    for (const target of targets) {
      const ws = await connect(target.webSocketDebuggerUrl)
      try {
        try { await call(ws, 'Performance.enable', {}, 8000) } catch { /* heap atlanır */ }
        const heap = await readMetric(ws, 'JSHeapUsedSize')
        if (Number.isFinite(heap)) jsHeaps.push(heap)
      } finally {
        closeWS(ws)
      }
    }

    const types = await processInfoMap(instance)
    const rootPid = Number(instance.child.pid)
    const classified = types.size > 0
    const rowsFor = (rows) => classified
      ? rows.filter((row) => types.get(Number(row.pid)) === 'renderer')
      : rows.filter((row) => Number(row.pid) !== rootPid)
    const rendererBytes = (rows) => sumRows(rowsFor(rows), (row) => row.ws)
    const idleRendererBytes = rendererBytes(idleRows)
    const rendererPrivateBytes = (rows) => sumRows(rowsFor(rows), (row) => row.private)
    const idleRendererPrivateBytes = rendererPrivateBytes(idleRows)
    const dividedByTabs = (bytes) => mib(bytes / Math.max(1, targets.length))
    const perTabOf = (rows) => dividedByTabs(rendererBytes(rows))
    const incrementalPerTabOf = (rows) => dividedByTabs(rendererBytes(rows) - idleRendererBytes)
    const incrementalPrivatePerTabOf = (rows) => dividedByTabs(rendererPrivateBytes(rows) - idleRendererPrivateBytes)
    const totalOf = (rows) => mib(sumRows(rows, (row) => row.ws))
    const rendererOf = (rows) => mib(rendererBytes(rows))

    const before = await processTree(instance.child.pid)
    const taskBefore = await readMetric(sampleWS, 'TaskDuration')
    const scriptBefore = await readMetric(sampleWS, 'ScriptDuration')
    const wallStarted = Date.now()
    /* Tek örneklem çöp toplama ve süreç birleştirmeden etkileniyor; sabit yük
       boyunca birden fazla örnek alıp medyanı kullanıyoruz. */
    const rounds = Math.max(2, Math.min(4, Math.round(holdSeconds / 3)))
    const stepMs = Math.max(500, Math.floor((holdSeconds * 1000) / rounds))
    const samples = []
    for (let index = 0; index < rounds; index += 1) {
      await sleep(stepMs)
      samples.push(await processTree(instance.child.pid))
    }
    const wallSeconds = (Date.now() - wallStarted) / 1000
    const after = samples[samples.length - 1] || before
    const taskAfter = await readMetric(sampleWS, 'TaskDuration')
    const scriptAfter = await readMetric(sampleWS, 'ScriptDuration')
    const allRows = [before, ...samples]
    const perTabSamples = allRows.map(incrementalPerTabOf).filter(Number.isFinite)
    const grossPerTabSamples = allRows.map(perTabOf).filter(Number.isFinite)
    const privatePerTabSamples = allRows.map(incrementalPrivatePerTabOf).filter(Number.isFinite)
    /* Süreç açılıp kapandığı için kümülatif toplamlar karşılaştırılamaz;
       ardışık örneklerde aynı PID'inCPU artışlarını topluyoruz. */
    const cpuDeltas = []
    for (let index = 1; index < allRows.length; index += 1) {
      const prior = new Map(allRows[index - 1].map((row) => [Number(row.pid), Number(row.cpu100ns) || 0]))
      for (const row of allRows[index]) {
        const beforeCpu = prior.get(Number(row.pid))
        if (!Number.isFinite(beforeCpu)) continue
        const delta = (Number(row.cpu100ns) || 0) - beforeCpu
        if (delta >= 0) cpuDeltas.push(delta)
      }
    }
    const cpuSeconds = round(cpuDeltas.reduce((total, value) => total + value, 0) / 1e7)
    const cores = os.cpus().length || 1
    const result = {
      tabs: tabCount,
      openedTabs: targets.length,
      creationMode: opened.mode,
      memory: {
        classification: classified ? 'cdp-process-info' : 'non-root-approx',
        processCount: after.length,
        rendererProcessCount: rowsFor(after).length || null,
        totalWorkingSetMiB: median(allRows.map(totalOf)),
        rendererWorkingSetMiB: median(allRows.map(rendererOf)),
        rendererPerTabMiB: median(perTabSamples),
        memorySamplesMiB: perTabSamples,
        grossRendererPerTabMiB: median(grossPerTabSamples),
        grossMemorySamplesMiB: grossPerTabSamples,
        privateRendererPerTabMiB: median(privatePerTabSamples),
        privateMemorySamplesMiB: privatePerTabSamples,
        idleRendererPrivateMiB: mib(idleRendererPrivateBytes),
        idleRendererMiB: mib(idleRendererBytes),
        idleRendererProcessCount: rowsFor(idleRows).length || null,
        jsHeapPerTabMedianMiB: mib(median(jsHeaps)),
        jsHeapPerTabMaxMiB: mib(max(jsHeaps))
      },
      cpu: {
        holdSeconds: round(wallSeconds),
        cpuSeconds,
        percentOfOneCore: round((cpuSeconds / Math.max(0.001, wallSeconds)) * 100),
        percentOfAllCores: round((cpuSeconds / (Math.max(0.001, wallSeconds) * cores)) * 100),
        logicalCores: cores,
        taskDurationMs: Number.isFinite(taskBefore) && Number.isFinite(taskAfter)
          ? round((taskAfter - taskBefore) * 1000)
          : null,
        scriptDurationMs: Number.isFinite(scriptBefore) && Number.isFinite(scriptAfter)
          ? round((scriptAfter - scriptBefore) * 1000)
          : null
      }
    }
    closeWS(sampleWS)
    sampleWS = null
    return result
  } finally {
    if (sampleWS) closeWS(sampleWS)
    stop(instance)
  }
}

async function measureWorkloadRepeated(browser) {
  const runs = []
  for (let index = 1; index <= workloadRuns; index += 1) {
    console.log(`  ${browser.label}: bellek tekrarı ${index}/${workloadRuns}`)
    runs.push({ run: index, ...await measureWorkload(browser, `yuk-${index}`) })
  }
  const perTab = runs.map((item) => item.memory.rendererPerTabMiB).filter(Number.isFinite)
  const privatePerTab = runs.map((item) => item.memory.privateRendererPerTabMiB).filter(Number.isFinite)
  const medianMiB = median(perTab)
  const representative = runs.find((item) => item.memory.rendererPerTabMiB === medianMiB) || runs[0]
  return {
    ...representative,
    runs,
    memory: {
      ...representative.memory,
      rendererPerTabMedianMiB: medianMiB,
      rendererPerTabMinMiB: min(perTab),
      rendererPerTabMaxMiB: max(perTab),
      rendererPerTabSpreadMiB: round((max(perTab) ?? 0) - (min(perTab) ?? 0)),
      runsWithinTarget: perTab.filter((value) => value <= memoryTargetMiB).length,
      runsWithinTolerance: perTab.filter((value) => value <= memoryTargetMiB + memoryToleranceMiB).length,
      privateRendererPerTabMedianMiB: median(privatePerTab),
      privateRendererPerTabMinMiB: min(privatePerTab),
      privateRendererPerTabMaxMiB: max(privatePerTab),
      privateRendererPerTabSpreadMiB: round((max(privatePerTab) ?? 0) - (min(privatePerTab) ?? 0)),
      runsWithinPrivateTarget: privatePerTab.filter((value) => value <= privateTargetMiB).length,
      runsWithinPrivateTolerance: privatePerTab.filter((value) => value <= privateTargetMiB + privateToleranceMiB).length
    }
  }
}

function stabilityOf(report) {
  const nexora = report.results.find((item) => item.id === 'nexora' && item.available)
  const memory = nexora && nexora.workload && nexora.workload.memory
  if (!memory || !Number.isFinite(memory.privateRendererPerTabMedianMiB)) return null
  const medianMiB = memory.privateRendererPerTabMedianMiB
  const maxMiB = memory.privateRendererPerTabMaxMiB
  const verdict = medianMiB <= privateTargetMiB && maxMiB <= privateTargetMiB + privateToleranceMiB
    ? 'hedef kararlı'
    : medianMiB <= privateTargetMiB + privateToleranceMiB
      ? 'hedef bandında'
      : 'hedef üstünde'
  return {
    targetMiB: privateTargetMiB,
    toleranceMiB: privateToleranceMiB,
    metric: 'renderer özel baytı (commit) / sekme',
    runs: workloadRuns,
    medianMiB,
    minMiB: memory.privateRendererPerTabMinMiB,
    maxMiB,
    spreadMiB: memory.privateRendererPerTabSpreadMiB,
    runsWithinTarget: memory.runsWithinPrivateTarget,
    runsWithinTolerance: memory.runsWithinPrivateTolerance,
    verdict,
    workingSet: {
      targetMiB: memoryTargetMiB,
      toleranceMiB: memoryToleranceMiB,
      metric: 'renderer çalışma kümesi artışı / sekme',
      medianMiB: memory.rendererPerTabMedianMiB,
      minMiB: memory.rendererPerTabMinMiB,
      maxMiB: memory.rendererPerTabMaxMiB,
      spreadMiB: memory.rendererPerTabSpreadMiB,
      runsWithinTarget: memory.runsWithinTarget,
      runsWithinTolerance: memory.runsWithinTolerance
    }
  }
}

function bar(value, maxValue, width = 24) {
  if (!Number.isFinite(value) || !Number.isFinite(maxValue) || maxValue <= 0) return ''
  const count = Math.max(0, Math.min(width, Math.round((value / maxValue) * width)))
  return '█'.repeat(count) + '░'.repeat(width - count)
}

function markdownReport(report) {
  const available = report.results.filter((item) => item.available)
  const missing = report.browsers.filter((item) => !item.available).map((item) => item.label)
  const bestStartup = Math.min(...available.map((item) => item.startup.startupMsMedian || Infinity))
  const bestPerTab = Math.min(...available.map((item) => item.workload.memory.rendererPerTabMiB || Infinity))
  const bestCPU = Math.min(...available.map((item) => item.workload.cpu.percentOfOneCore || Infinity))
  const lines = []
  lines.push('# Tarayıcı performans karşılaştırması')
  lines.push('')
  lines.push(`> Ölçüm tarihi: ${report.environment.measuredAt} · Nexora ${report.environment.nexoraVersion || '1.3.0'} · ${report.environment.os}`)
  lines.push('')
  lines.push('Bu rapor `npm run perf:compare` ile aynı makinede, geçici profillerle, harici ağ ve eklenti olmadan üretilmiştir. Tüm sayılar **düşük daha iyidir**. Kapsam üç tarayıcıdır: Nexora, Microsoft Edge ve Google Chrome. Edge, Chromium/Blink tabanlı olduğu için Chrome ölçülemediğinde Blink vekili olarak kullanılır; vekil sonucu Chrome sonucu yerine geçmez.')
  lines.push('')
  lines.push('| Tarayıcı | Durum | Sürüm / not |')
  lines.push('| --- | --- | --- |')
  for (const item of report.results) {
    if (item.available) {
      lines.push(`| ${item.label} | ölçüldü | ${item.version || '-'}${item.id === 'edge' ? ' · Blink vekili' : ''} |`)
    } else {
      lines.push(`| ${item.label} | ölçülmedi | ${item.reason || 'yürütülebilir dosya bulunamadı'} |`)
    }
  }
  lines.push('')
  lines.push('## Yöntem')
  lines.push('')
  lines.push(`- **Açılış:** Her tarayıcı ${report.config.startupRuns} kez yeni profille soğuk başlatıldı; ilk sayfanın \`document.readyState === 'complete'\` olmasına kadar geçen süre ölçüldü. Tablo medyan, en iyi ve en kötü değeri gösterir.`)
  lines.push(`- **Bellek:** Aynı yerel HTML örneğinden ${report.config.tabs} sekme açıldı; Windows işlem ağacının toplam çalışma kümesi ve CDP işlem türüne göre renderer çalışma kümesi kaydedildi. Sekme başına değer, aynı örnekte sekmeler açılmadan önceki renderer tabanı çıkarılarak bulunan **artış** / açık sekmedir; uygulamanın kendi arayüz renderer'ları sekme maliyeti sayılmaz. Brüt renderer/sekme değeri de raporda tutulur. Her yük ${report.config.workloadRuns} kez tekrarlandı; her tekrarda sabit yük boyunca ${report.config.memorySamples} örnek alınıp medyan kullanıldı.`)
  lines.push(`- **CPU:** ${report.config.tabs} sekme saniyede bir DOM güncellerken ${report.config.holdSeconds} sn boyunca tüm tarayıcı süreçlerinin kullanıcı+çekirdek CPU zamanı ölçüldü. Yüzde, tek çekirdeği 100 kabul eder.`)
  lines.push('- **JS yığını:** Her sekmede CDP `Performance.getMetrics` ile `JSHeapUsedSize` okundu; medyan sekme başına değer verildi.')
  lines.push('')
  lines.push('## Sonuçlar')
  lines.push('')
  lines.push('### Açılış süresi')
  lines.push('')
  lines.push('| Tarayıcı | Medyan | En iyi | En kötü | Göreli |')
  lines.push('| --- | ---: | ---: | ---: | --- |')
  for (const item of report.results) {
    if (!item.available) {
      lines.push(`| ${item.label} | ölçülmedi — ${item.reason || 'yürütülebilir dosya bulunamadı'} | — | — | — |`)
      continue
    }
    const value = item.startup.startupMsMedian
    const ratio = Number.isFinite(value) && Number.isFinite(bestStartup) ? `${round(value / bestStartup)}×` : '—'
    lines.push(`| ${item.label} | ${value} ms | ${item.startup.startupMsMin} ms | ${item.startup.startupMsMax} ms | ${ratio} |`)
  }
  lines.push('')
  lines.push('### Sekme belleği')
  lines.push('')
  lines.push('| Tarayıcı | Toplam çalışma kümesi | Renderer toplamı | Sekme başına renderer | JS yığını (medyan/sekme) | Süreç |')
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: |')
  for (const item of report.results) {
    if (!item.available) {
      lines.push(`| ${item.label} | ölçülmedi — ${item.reason || 'yürütülebilir dosya bulunamadı'} | — | — | — | — |`)
      continue
    }
    const mem = item.workload.memory
    const ratio = Number.isFinite(mem.rendererPerTabMiB) && Number.isFinite(bestPerTab) ? `${round(mem.rendererPerTabMiB / bestPerTab)}×` : '—'
    lines.push(`| ${item.label} | ${mem.totalWorkingSetMiB} MiB | ${mem.rendererWorkingSetMiB} MiB | ${mem.rendererPerTabMiB} MiB (${ratio}) | ${mem.jsHeapPerTabMedianMiB} MiB | ${mem.processCount} |`)
  }
  lines.push('')
  const stability = report.stability
  if (stability) {
    lines.push('### Bellek hedefi kararlılığı')
    lines.push('')
    const ws = stability.workingSet
    lines.push(`- Doğrulama ölçütü: **≤ ${stability.targetMiB} MiB/sekme özel bayt (commit)**, tolerans **±${stability.toleranceMiB} MiB**, **${stability.runs}** bağımsız yük tekrarı. Çalışma kümesi işletim sistemi tarafından kırpılıp önbelleklendiği için karar ölçütü olarak kullanılmaz.`)
    lines.push(`- Sonuç: **${stability.verdict}** — özel bayt medyanı ${stability.medianMiB} MiB, aralık ${stability.minMiB}–${stability.maxMiB} MiB (yayılım ${stability.spreadMiB} MiB).`)
    lines.push(`- Tekrarların ${stability.runsWithinTarget}/${stability.runs} tanesi özel bayt hedefinin altında, ${stability.runsWithinTolerance}/${stability.runs} tanesi tolerans bandında.`)
    lines.push(`- Çalışma kümesi artışı: medyan ${ws.medianMiB} MiB, aralık ${ws.minMiB}–${ws.maxMiB} MiB (yayılım ${ws.spreadMiB} MiB); ${ws.runsWithinTolerance}/${stability.runs} tekrar ${ws.targetMiB} MiB hedefinin ${ws.toleranceMiB} MiB tolerans bandında.`)
    lines.push('')
    lines.push('| Tekrar | Özel bayt/sekme | Çalışma kümesi/sekme | Brüt/sekme | Örnekler (MiB) |')
    lines.push('| --- | ---: | ---: | ---: | --- |')
    const nexora = report.results.find((item) => item.id === 'nexora' && item.available)
    for (const run of nexora.workload.runs) {
      lines.push(`| ${run.run} | ${run.memory.privateRendererPerTabMiB} MiB | ${run.memory.rendererPerTabMiB} MiB | ${run.memory.grossRendererPerTabMiB} MiB | ${(run.memory.memorySamplesMiB || []).join(', ')} |`)
    }
    lines.push('')
  }
  lines.push('### CPU (sabit yük)')
  lines.push('')
  lines.push('| Tarayıcı | CPU zamanı | Tek çekirdek | Tüm çekirdekler | CDP görev süresi | Grafik |')
  lines.push('| --- | ---: | ---: | ---: | ---: | --- |')
  for (const item of report.results) {
    if (!item.available) {
      lines.push(`| ${item.label} | ölçülmedi — ${item.reason || 'yürütülebilir dosya bulunamadı'} | — | — | — | — |`)
      continue
    }
    const cpu = item.workload.cpu
    const ratio = Number.isFinite(cpu.percentOfOneCore) && Number.isFinite(bestCPU) ? `${round(cpu.percentOfOneCore / bestCPU)}×` : '—'
    lines.push(`| ${item.label} | ${cpu.cpuSeconds} sn | ${cpu.percentOfOneCore}% (${ratio}) | ${cpu.percentOfAllCores}% | ${cpu.taskDurationMs} ms | ${bar(cpu.percentOfOneCore, Math.max(...available.map((x) => x.workload.cpu.percentOfOneCore) || [1]))} |`)
  }
  lines.push('')
  lines.push('## Yorum')
  lines.push('')
  const fastest = available.slice().sort((a, b) => (a.startup.startupMsMedian || Infinity) - (b.startup.startupMsMedian || Infinity))[0]
  const leanest = available.slice().sort((a, b) => (a.workload.memory.rendererPerTabMiB || Infinity) - (b.workload.memory.rendererPerTabMiB || Infinity))[0]
  const coolest = available.slice().sort((a, b) => (a.workload.cpu.percentOfOneCore || Infinity) - (b.workload.cpu.percentOfOneCore || Infinity))[0]
  if (fastest) lines.push(`- En hızlı soğuk açılış: **${fastest.label}** (${fastest.startup.startupMsMedian} ms).`)
  if (leanest) lines.push(`- Sekme başına en düşük renderer belleği: **${leanest.label}** (${leanest.workload.memory.rendererPerTabMiB} MiB).`)
  if (coolest) lines.push(`- Sabit yükte en düşük CPU: **${coolest.label}** (${coolest.workload.cpu.percentOfOneCore}% tek çekirdek).`)
  lines.push('- Nexora, aynı Blink motorunu kullandığı için saf sayfa işleme performansı benzerdir; farklar kabuk, arayüz ve arka plan servislerinden kaynaklanır.')
  lines.push('- Sekme belleği iyileştirmesi: arka plan sekmelerinin `WebContentsView`’leri görünüm hiyerarşisinden ayrılır; yalnızca etkin ve bölünmüş ekrandaki görünümler kompozitör yüzeyi tutar. Sayfa durumu ve `WebContents` korunur.')
  lines.push('- Bu veriler Chrome kopyası iddiası değil, [konumlandırma](konumlandirma.md) belgesindeki niş kullanıcı için açılış/CPU/iş akışı kanıtıdır; kalan bellek farkı iyileştirme alanı olarak açıkça durur.')
  lines.push('- Edge/Chrome, uzun süredir olgunlaştırılmış süreç birleştirme ve arka plan planlamasına sahiptir; Nexora ölçümleri bu olgunluk seviyesinin hedef değildir, iyileştirme alanlarını gösterir.')
  if (missing.length) lines.push(`- Üçlü kapsamda ölçülmeyen tarayıcı: ${missing.join(', ')} (yürütülebilir dosya bulunamadı); Edge sonuçları Blink vekili olarak raporlanır, Chrome yerine geçmez.`)
  lines.push('')
  lines.push('## Sınırlar')
  lines.push('')
  lines.push('- Tek makine, tek kullanıcı oturumu ve sınırlı tekrar sayısı; sonuçlar genel bir ürün sıralaması değildir.')
  lines.push('- CPU ve bellek Windows işlem sayaçlarından, JS yığını CDP’den gelir; farklı yöntemlerdir ve birbirleriyle toplanmamalıdır.')
  lines.push('- Gerçek günlük kullanımda eklentiler, senkronizasyon, uzantı servisleri, GPU sürücüsü ve ağ koşulları sonuçları değiştirir.')
  lines.push('- Ölçüm sırasında arka plan güncellemeleri ve telemetri devre dışı bırakıldı; Nexora’da güncelleme denetimi zaten yalnızca geçerli HTTPS feed varsa çalışır.')
  lines.push('')
  lines.push('Ham veri: [`performans-karsilastirma.json`](performans-karsilastirma.json) · betik: [`scripts/compare-browsers.js`](../scripts/compare-browsers.js) · konumlandırma: [`konumlandirma.md`](konumlandirma.md)')
  lines.push('')
  return lines.join('\n')
}

async function main() {
  const list = browsers()
  if (!list.find((item) => item.id === 'nexora' && item.available)) {
    throw new Error('Önce npm run dist:signed ile paketlenmiş Nexora.exe oluşturun')
  }
  const available = list.filter((item) => item.available)
  fs.mkdirSync(tempRoot, { recursive: true })
  fs.mkdirSync(artifactDir, { recursive: true })
  fs.mkdirSync(docDir, { recursive: true })
  await startFixtureServer()

  const report = {
    environment: {
      measuredAt: new Date().toISOString(),
      os: `${os.platform()} ${os.release()} (${os.arch()})`,
      cpuModel: ((os.cpus()[0] && os.cpus()[0].model) || 'bilinmiyor').trim(),
      logicalCores: os.cpus().length,
      totalMemoryGiB: round(os.totalmem() / 1073741824),
      nodeVersion: process.version,
      nexoraVersion: list.find((item) => item.id === 'nexora').version,
      note: 'Makine adı, kullanıcı adı ve mutlak profil yolu rapora yazılmaz.'
    },
    config: {
      startupRuns,
      workloadRuns,
      memorySamples: Math.max(2, Math.min(4, Math.round(holdSeconds / 3))) + 1,
      memoryTargetMiB,
      memoryToleranceMiB,
      privateTargetMiB,
      privateToleranceMiB,
      tabs: tabCount,
      holdSeconds,
      fixture: 'yerel HTTP, no-store, 60 düğüm + 1 sn setInterval',
      flags: 'geçici profil, eklenti yok, arka plan ağı kapalı'
    },
    browsers: list.map((item) => ({
      id: item.id,
      label: item.label,
      available: item.available,
      version: item.version
    })),
    results: []
  }

  console.log(`Karşılaştırma: ${available.map((item) => item.label).join(', ')}`)
  for (const browser of available) {
    console.log(`  ${browser.label}: soğuk açılış ölçülüyor`)
    const startup = await measureStartup(browser)
    console.log(`  ${browser.label}: açılış medyan ${startup.startupMsMedian} ms`)
    console.log(`  ${browser.label}: ${tabCount} sekme yükü ölçülüyor`)
    const workload = await measureWorkloadRepeated(browser)
    report.results.push({
      id: browser.id,
      label: browser.label,
      version: browser.version,
      available: true,
      startup,
      workload
    })
  }
  report.stability = stabilityOf(report)

  for (const browser of list.filter((item) => !item.available)) {
    report.results.push({
      id: browser.id,
      label: browser.label,
      available: false,
      reason: 'Bu makinede yürütülebilir dosya bulunamadı'
    })
  }

  const stamp = report.environment.measuredAt.replace(/[:.]/g, '-')
  const artifactPath = writeDocs
    ? path.join(artifactDir, `comparison-${stamp}.json`)
    : path.join(artifactDir, 'memory-target.json')
  fs.writeFileSync(artifactPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
  if (writeDocs) {
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
    fs.writeFileSync(mdPath, markdownReport(report), 'utf8')
  }

  console.log('\nNexora tarayıcı karşılaştırması')
  for (const item of report.results) {
    if (!item.available) {
      console.log(`  ${item.label}: ölçülmedi — ${item.reason}`)
      continue
    }
    console.log(`  ${item.label}: açılış ${item.startup.startupMsMedian} ms · renderer/sekme ${item.workload.memory.rendererPerTabMiB} MiB · CPU ${item.workload.cpu.percentOfOneCore}%`)
  }
  if (writeDocs) {
    console.log(`Rapor: ${path.relative(root, mdPath)}`)
    console.log(`Veri: ${path.relative(root, jsonPath)}`)
  } else {
    console.log(`Veri: ${path.relative(root, artifactPath)}`)
  }
  if (report.stability) {
    const s = report.stability
    console.log(`Kararlılık özeti (özel bayt): ${s.verdict} — medyan ${s.medianMiB} MiB, aralık ${s.minMiB}–${s.maxMiB} MiB (${s.runs} tekrar)`)
  }
}

async function cleanup() {
  for (const ws of sockets.slice()) closeWS(ws)
  await closeFixtureServer()
  cleanDir(tempRoot)
}

main().catch((error) => {
  console.error('Karşılaştırma başarısız:', error.message || error)
  process.exitCode = 1
}).finally(cleanup)
