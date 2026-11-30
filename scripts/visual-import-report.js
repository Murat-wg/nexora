'use strict'

/* Görsel doğrulama: nexora://import sayfasındaki "Ne geri kurulamadı?" kartını
   gerçek CDP oturumunda açar, nexora.import.applySessions köprüsüyle örnek bir
   rapor oluşturur ve kartın ekran görüntüsünü artifacts/visual altına yazar.

   Kullanım:
     node scripts/visual-import-report.js
     node scripts/visual-import-report.js 9231
*/

const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')

const root = path.join(__dirname, '..')
const port = Number(process.argv[2] || process.env.NEXORA_VISUAL_PORT || 9231)
const base = `http://127.0.0.1:${port}`
const outDir = path.join(root, 'artifacts', 'visual')
const sockets = []
let child = null
let seq = 1
let launchError = null
let visualReport = null

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function targets() {
  const res = await fetch(`${base}/json/list`)
  if (!res.ok) throw new Error(`CDP yanıtı: ${res.status}`)
  return res.json()
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    sockets.push(ws)
    ws.addEventListener('open', () => resolve(ws), { once: true })
    ws.addEventListener('error', (event) => reject(new Error('WebSocket açılamadı: ' + (event.message || ''))), { once: true })
  })
}

function command(ws, method, params = {}, attempts = 6) {
  const id = seq++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeEventListener('message', onMessage)
      reject(new Error(`CDP zaman aşımı: ${method}`))
    }, 20000)
    const onMessage = (event) => {
      let msg
      try { msg = JSON.parse(event.data) } catch { return }
      if (!msg || msg.id !== id) return
      clearTimeout(timer)
      ws.removeEventListener('message', onMessage)
      if (msg.error) {
        const text = JSON.stringify(msg.error)
        if (attempts > 1 && /Execution context was destroyed|Cannot find context with specified id/.test(text)) {
          setTimeout(() => { command(ws, method, params, attempts - 1).then(resolve, reject) }, 250)
          return
        }
        return reject(new Error(`${method}: ${text}`))
      }
      resolve(msg.result || {})
    }
    ws.addEventListener('message', onMessage)
    ws.send(JSON.stringify({ id, method, params }))
  })
}

async function evaluate(ws, expression) {
  const result = await command(ws, 'Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
  })
  if (result.exceptionDetails) {
    const ex = result.exceptionDetails
    const detail = ex.exception && ex.exception.description ? ex.exception.description : ''
    throw new Error(`${ex.text} ${detail} | ifade: ${expression.slice(0, 300)}`)
  }
  const value = result.result
  if (!value) return null
  if ('value' in value) return value.value
  if ('description' in value) return value.description
  return null
}

async function waitForServer() {
  const until = Date.now() + 25000
  while (Date.now() < until) {
    if (launchError) throw launchError
    try { await targets(); return } catch { await sleep(250) }
  }
  throw new Error('CDP sunucusu başlamadı')
}

async function waitForTarget(match, timeout = 15000) {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    try {
      const target = (await targets()).find(match)
      if (target && target.webSocketDebuggerUrl) return target
    } catch { /* CDP henüz hazır değil */ }
    await sleep(200)
  }
  throw new Error('CDP hedefi bulunamadı')
}

async function startApp() {
  const testData = path.join(os.tmpdir(), 'opencode', `nexora-visual-import-${process.pid}`)
  fs.mkdirSync(testData, { recursive: true })
  /* CDP duman testiyle aynı sırayı izle: dağıtım paketi varsa onu kullan. */
  const packaged = path.join(root, 'dist', 'win-unpacked', process.platform === 'win32' ? 'Nexora.exe' : 'Nexora')
  const dev = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
  const app = fs.existsSync(packaged) ? packaged : dev
  if (!fs.existsSync(app)) throw new Error(`Başlatılacak uygulama bulunamadı: ${app}`)
  const args = app === packaged
    ? [`--remote-debugging-port=${port}`, `--user-data-dir=${testData}`, '--enable-logging=stderr']
    : ['.', '--dev', `--remote-debugging-port=${port}`, `--user-data-dir=${testData}`, '--enable-logging=stderr']
  /* Görsel doğrulama güncelleme ağını sınamaz; gerçek feed ile derlenmiş bir
     pakette arka plan denetimi sayfa yükünü etkilemesin diye placeholder verilir. */
  const env = {
    ...process.env,
    APPDATA: testData,
    ELECTRON_ENABLE_LOGGING: '1',
    NEXORA_UPDATE_URL: 'https://updates.nexora.example/win'
  }
  console.log(`  uygulama: ${path.relative(root, app)}`)
  child = spawn(app, args, {
    cwd: root,
    env,
    windowsHide: true,
    stdio: 'ignore'
  })
  child.on('error', (err) => {
    launchError = err
    console.error(`::error::Görsel doğrulama uygulaması başlatılamadı: ${err.message}`)
  })
  await waitForServer()
}

async function stopApp() {
  for (const ws of sockets) {
    try { ws.close() } catch { /* yoksay */ }
  }
  if (!child || child.exitCode !== null) return
  try { child.kill() } catch { /* yoksay */ }
  await sleep(400)
  if (child.exitCode === null) {
    try { process.kill(child.pid, 'SIGKILL') } catch { /* yoksay */ }
  }
}

const SAMPLE = {
  entries: [
    { reason: 'duplicate', url: 'https://yinelenen.example/ayni', count: 5 },
    { reason: 'protocol', url: 'chrome://extensions/', count: 3 },
    { reason: 'empty', url: '', count: 4 },
    { reason: 'parse', url: 'https://bozuk.example/%E0%A4%A', count: 2 },
    { reason: 'cap', url: 'https://sinir.example/', count: 2 },
    { reason: 'limit', url: 'https://uzun.example/' + 'cok-uzuun'.repeat(24), count: 1 },
    { reason: 'file', url: 'C:\\Kullanicilar\\Belgeler\\eksik.html', count: 1 },
    { reason: 'permission', url: '*://*.example/*', count: 1 }
  ]
}

async function main() {
  await startApp()
  const renderer = await waitForTarget((target) => target.type === 'page' && target.url.startsWith('file:') && /renderer\/index\.html/.test(target.url))
  const chromeWs = await connect(renderer.webSocketDebuggerUrl)
  const ready = await evaluate(chromeWs, `(async () => {
    const due = Date.now() + 15000
    while (Date.now() < due && !(window.nexora && typeof window.nexora.openImport === 'function')) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (!window.nexora || typeof window.nexora.openImport !== 'function') return false
    await window.nexora.openImport()
    return true
  })()`)
  if (!ready) throw new Error('Chrome renderer köprüsü hazır olmadı')

  const importTarget = await waitForTarget((target) => target.type === 'page' && target.url.startsWith('nexora://import/'))
  const ws = await connect(importTarget.webSocketDebuggerUrl)
  await command(ws, 'Page.enable')
  const pageReady = await evaluate(ws, `(async () => {
    const due = Date.now() + 15000
    while (Date.now() < due && document.readyState !== 'complete') {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return {
      ready: document.readyState === 'complete',
      bridge: !!(window.nexora && window.nexora.import && typeof window.nexora.import.applySessions === 'function'),
      renderer: typeof renderSkipped,
      url: location.href
    }
  })()`)
  if (!pageReady || !pageReady.ready || !pageReady.bridge || pageReady.renderer !== 'function') {
    throw new Error('İçe aktarma sayfası köprüsü hazır olmadı: ' + JSON.stringify(pageReady))
  }

  const report = await evaluate(ws, `(async () => {
    const sample = ${JSON.stringify(SAMPLE)};
    const urls = ['https://gecerli.example/bir', 'chrome://flags', 'https://gecerli.example/bir'];
    const result = await nexora.import.applySessions({ urls, skipped: sample });
    sessionUrls = urls;
    skippedData = result && result.skipped ? result.skipped : null;
    skippedSeen = true;
    renderPreview();
    renderSkipped();
    const apply = document.querySelector('#applyCount');
    if (apply) apply.textContent = (result.added || 0) + ' yer imi eklendi';
    const status = document.querySelector('#status');
    if (status) {
      status.textContent = 'Açık sekmeler yer imlerine eklendi';
      status.className = 'notice done';
      status.hidden = false;
    }
    document.querySelector('#skippedCard').scrollIntoView({ block: 'start' });
    return {
      ok: !!(result && result.ok),
      added: result ? result.added : -1,
      total: skippedData ? skippedData.total : -1,
      groups: skippedData && skippedData.groups ? skippedData.groups.length : -1,
      hidden: document.querySelector('#skippedCard').hidden,
      text: document.querySelector('#skippedReport').innerText.slice(0, 900)
    };
  })()`)
  if (!report || !report.ok || report.hidden || report.total < 1 || report.groups < 1) {
    throw new Error('Rapor kartı beklenen şekilde oluşmadı: ' + JSON.stringify(report))
  }

  await command(ws, 'Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false })
  const height = await evaluate(ws, 'Math.min(2600, Math.max(1000, document.documentElement.scrollHeight))')
  await command(ws, 'Emulation.setDeviceMetricsOverride', { width: 1280, height, deviceScaleFactor: 1, mobile: false })
  await sleep(400)
  const shot = await command(ws, 'Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, fromSurface: true })
  if (!shot || !shot.data) throw new Error('Ekran görüntüsü alınamadı')

  fs.mkdirSync(outDir, { recursive: true })
  const pngPath = path.join(outDir, 'import-skipped.png')
  const jsonPath = path.join(outDir, 'import-skipped.json')
  fs.writeFileSync(pngPath, Buffer.from(shot.data, 'base64'))
  fs.writeFileSync(jsonPath, JSON.stringify({ port, report, capturedAt: new Date().toISOString() }, null, 2) + '\n')
  visualReport = report
  console.log('Görsel doğrulama tamam:')
  console.log(`  kart: ${report.groups} neden · ${report.total} öğe · gizli=${report.hidden}`)
  console.log(`  png : ${pngPath}`)
  console.log(`  json: ${jsonPath}`)
  console.log('\n' + report.text.split('\n').map((line) => '  ' + line).join('\n'))
}

function writeSummary(status, report, error) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (!summaryPath) return
  try {
    const lines = [
      '### İçe aktarma raporu görsel doğrulaması',
      '',
      `- Durum: **${status}**`,
      report ? `- Kart: ${report.groups} neden · ${report.total} öğe · gizli=${report.hidden}` : null,
      error ? `- Hata: \`${error.message || String(error)}\`` : null,
      '',
      'Ekran görüntüsü: `artifacts/visual/import-skipped.png`',
      '',
      ''
    ]
    fs.appendFileSync(summaryPath, lines.filter((line) => line !== null).join('\n'))
  } catch { /* summary yazılamazsa sonucu etkilemez */ }
}

main()
  .then(() => { writeSummary('PASS', visualReport, null); return stopApp() })
  .then(() => { process.exit(0) })
  .catch(async (error) => {
    const message = error && error.message ? error.message : String(error)
    console.error('Görsel doğrulama hatası:', message)
    console.error(`::error::Görsel doğrulama başarısız: ${message}`)
    writeSummary('FAIL', visualReport, error)
    await stopApp()
    process.exit(1)
  })
