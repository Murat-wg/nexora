'use strict'

/* Güncelleme/yayın hattının uçtan uca kanıtı:
 *   dist (isteğe bağlı signed) → feed:prepare → yerel PUT yayın → sunucu
 *   → paketli uygulamada latest.yml / yeni sürüm / indirme / placeholder reddi
 *
 * Kullanım:
 *   npm run test:update                 # mevcut dist/ çıktısını kullanır
 *   npm run test:update -- --build      # önce npm run dist
 *   npm run test:update -- --build --signed
 *   npm run test:update -- --no-download
 *
 * İndirilen kurulum dosyası açılmaz; updateInstall() çağrılmaz ve uygulama
 * zorla sonlandırılır. Rapor: artifacts/update/update-pipeline.json
 */

const fs = require('fs')
const path = require('path')
const os = require('os')
const net = require('net')
const crypto = require('crypto')
const { spawn, spawnSync } = require('child_process')
const { validateFeedURL } = require('./feed-config')
const { safeFeedURL } = require('../src/main/feed-url')

const root = path.join(__dirname, '..')
const argv = process.argv.slice(2)
const options = {
  build: argv.includes('--build'),
  signed: argv.includes('--signed'),
  noDownload: argv.includes('--no-download')
}
const reportDir = path.join(root, 'artifacts', 'update')
const feedDir = path.join(reportDir, 'feed')
const tmpRoot = path.join(os.tmpdir(), 'opencode', `nexora-update-e2e-${process.pid}`)
const results = []
let stepLabel = 'başlatma'
let server = null
let serverOutput = ''
let appChild = null
let launchError = null
let cdpSeq = 1

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function step(label) {
  stepLabel = label
  console.log(`\n  adım: ${label}`)
}

function check(name, ok, detail = '') {
  const text = detail === undefined || detail === null ? '' : String(detail)
  results.push({ name, ok: !!ok, detail: text })
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${text ? ' — ' + text : ''}`)
  if (!ok) console.error(`::error::Güncelleme hattı kontrolü başarısız: ${name}${text ? ' — ' + text : ''}`)
  return !!ok
}

function writeReport(status, error) {
  const payload = {
    status,
    step: stepLabel,
    options,
    results,
    error: error
      ? { message: error.message || String(error), stack: error.stack || '' }
      : null,
    serverLogTail: serverOutput.slice(-16000),
    capturedAt: new Date().toISOString()
  }
  try {
    fs.mkdirSync(reportDir, { recursive: true })
    fs.writeFileSync(
      path.join(reportDir, 'update-pipeline.json'),
      JSON.stringify(payload, null, 2) + '\n'
    )
  } catch { /* rapor yazılamazsa test sonucunu etkilemez */ }

  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (!summaryPath) return
  try {
    const failed = results.filter((item) => !item.ok)
    const lines = [
      '### Güncelleme/yayın hattı',
      '',
      `- Durum: **${status}**`,
      `- Son adım: ${stepLabel}`,
      `- Kontroller: ${results.length - failed.length}/${results.length} geçti`,
      error ? `- Hata: \`${error.message || String(error)}\`` : null,
      ''
    ]
    if (failed.length) {
      lines.push('#### Başarısız kontroller', '')
      for (const item of failed) lines.push(`- ${item.name} — ${item.detail}`)
      lines.push('')
    }
    lines.push('Ayrıntı: `artifacts/update/update-pipeline.json`', '', '')
    fs.appendFileSync(summaryPath, lines.filter((line) => line !== null).join('\n'))
  } catch { /* summary yazılamazsa test sonucunu etkilemez */ }
}

async function waitFor(fn, timeout, label) {
  const until = Date.now() + timeout
  let last = null
  while (Date.now() < until) {
    try {
      last = await fn()
      if (last) return last
    } catch (err) {
      last = err
    }
    await sleep(250)
  }
  throw new Error(`${label} zaman aşımı${last ? ': ' + String(last.message || last) : ''}`)
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port
      probe.close(() => resolve(port))
    })
  })
}

function runNpm(scriptName, extraArgs = [], env = {}) {
  const command = process.platform === 'win32'
    ? { cmd: 'cmd.exe', args: ['/c', 'npm.cmd', 'run', scriptName, ...extraArgs] }
    : { cmd: 'npm', args: ['run', scriptName, ...extraArgs] }
  const run = spawnSync(command.cmd, command.args, {
    cwd: root,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    windowsHide: true
  })
  if (run.stdout) process.stdout.write(run.stdout)
  if (run.stderr) process.stderr.write(run.stderr)
  return run
}

function runNode(file, args = []) {
  const run = spawnSync(process.execPath, [path.join(root, 'scripts', file), ...args], {
    cwd: root,
    env: { ...process.env },
    encoding: 'utf8',
    windowsHide: true
  })
  if (run.stdout) process.stdout.write(run.stdout)
  if (run.stderr) process.stderr.write(run.stderr)
  return run
}

function latestInfo(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  const version = /^version:\s*(.+)$/m.exec(text)
  const pathMatch = /^path:\s*(.+)$/m.exec(text)
  const urlMatch = /^\s*-\s*url:\s*(.+)$/m.exec(text)
  const sha = /^sha512:\s*(.+)$/m.exec(text)
  return {
    text,
    version: version ? version[1].trim() : '',
    installer: (pathMatch || urlMatch ? (pathMatch || urlMatch)[1] : '').replace(/^['"]|['"]$/g, ''),
    sha512: sha ? sha[1].trim() : ''
  }
}

function appendServer(chunk) {
  const text = String(chunk)
  serverOutput += text
  process.stdout.write(`[feed] ${text}`)
}

async function startServer() {
  const port = await freePort()
  const token = crypto.randomBytes(12).toString('hex')
  server = spawn(
    process.execPath,
    [
      path.join(root, 'scripts', 'update-server.js'),
      `--port=${port}`,
      `--dir=${feedDir}`,
      '--upload',
      `--token=${token}`
    ],
    { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  )
  server.stdout.setEncoding('utf8')
  server.stderr.setEncoding('utf8')
  server.stdout.on('data', appendServer)
  server.stderr.on('data', appendServer)
  server.on('error', (err) => { launchError = err })
  await waitFor(() => serverOutput.includes('Güncelleme akışı:'), 15000, 'güncelleme sunucusu')
  return { port, token, base: `http://127.0.0.1:${port}` }
}

async function getTargets(cdpPort) {
  const response = await fetch(`http://127.0.0.1:${cdpPort}/json/list`, {
    signal: AbortSignal.timeout(5000)
  })
  if (!response.ok) throw new Error('CDP yanıtı: ' + response.status)
  return response.json()
}

async function waitForTarget(cdpPort, matcher, timeout) {
  return waitFor(async () => {
    const targets = await getTargets(cdpPort)
    return targets.find((target) => matcher(target) && target.webSocketDebuggerUrl) || null
  }, timeout, 'CDP hedefi')
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    ws.addEventListener('open', () => resolve(ws), { once: true })
    ws.addEventListener(
      'error',
      (event) => reject(new Error('WebSocket açılamadı: ' + (event.message || ''))),
      { once: true }
    )
  })
}

function evaluate(ws, expression, attempts = 5) {
  const id = cdpSeq++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeEventListener('message', onMessage)
      reject(new Error('CDP zaman aşımı: ' + expression.slice(0, 120)))
    }, 20000)
    const onMessage = (event) => {
      let message
      try { message = JSON.parse(event.data) } catch { return }
      if (!message || message.id !== id) return
      clearTimeout(timer)
      ws.removeEventListener('message', onMessage)
      if (message.error) {
        const text = JSON.stringify(message.error)
        if (attempts > 1 && /Execution context was destroyed|Cannot find context|Target closed|WebSocket is not open/.test(text)) {
          setTimeout(() => evaluate(ws, expression, attempts - 1).then(resolve, reject), 250)
          return
        }
        return reject(new Error(text))
      }
      if (message.result && message.result.exceptionDetails) {
        const ex = message.result.exceptionDetails
        return reject(new Error(ex.exception && ex.exception.description
          ? ex.exception.description
          : ex.text || 'CDP istisnası'))
      }
      const value = message.result && message.result.result
      if (!value) return resolve(null)
      if ('value' in value) return resolve(value.value)
      if ('description' in value) return resolve(value.description)
      resolve(null)
    }
    ws.addEventListener('message', onMessage)
    try {
      ws.send(JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true, userGesture: true }
      }))
    } catch (err) {
      clearTimeout(timer)
      ws.removeEventListener('message', onMessage)
      reject(err)
    }
  })
}

async function chromeBridge(cdpPort) {
  const target = await waitForTarget(
    cdpPort,
    (item) => item.type === 'page' && item.url.startsWith('file:') && /renderer\/index\.html/.test(item.url),
    25000
  )
  const ws = await connect(target.webSocketDebuggerUrl)
  const ready = await evaluate(ws, `(async () => {
    const due = Date.now() + 15000
    while (Date.now() < due && !(window.nexora && typeof window.nexora.updateCheck === 'function')) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return !!(window.nexora && typeof window.nexora.updateCheck === 'function')
  })()`)
  if (!ready) throw new Error('Chrome renderer güncelleme köprüsü hazır olmadı')
  return ws
}

async function triggerUpdate(ws, method) {
  await evaluate(ws, `window.__nexoraUpdates = []; window.nexora.${method}();`)
}

async function waitUpdateState(ws, predicate, timeout) {
  return waitFor(async () => {
    const raw = await evaluate(ws, 'JSON.stringify(window.__nexoraUpdates || [])')
    const events = JSON.parse(raw || '[]')
    return events.find((item) => predicate(item)) || null
  }, timeout, 'güncelleme durumu')
}

async function startApp(label, feedURL) {
  const app = path.join(root, 'dist', 'win-unpacked', process.platform === 'win32' ? 'Nexora.exe' : 'Nexora')
  if (!fs.existsSync(app)) throw new Error(`Paketli uygulama yok: ${app}`)
  const userData = path.join(tmpRoot, label)
  fs.mkdirSync(userData, { recursive: true })
  const cdpPort = await freePort()
  launchError = null
  const env = {
    ...process.env,
    APPDATA: userData,
    NEXORA_UPDATE_URL: feedURL,
    ELECTRON_ENABLE_LOGGING: '0'
  }
  appChild = spawn(
    app,
    [`--remote-debugging-port=${cdpPort}`, `--user-data-dir=${userData}`],
    { cwd: root, env, windowsHide: true, stdio: 'ignore' }
  )
  appChild.on('error', (err) => { launchError = err })
  await waitFor(async () => {
    if (launchError) throw launchError
    try {
      const targets = await getTargets(cdpPort)
      return targets.length ? cdpPort : null
    } catch {
      return null
    }
  }, 25000, 'paketli uygulama CDP')
  return { cdpPort, userData }
}

async function killApp() {
  if (!appChild) return
  const child = appChild
  appChild = null
  if (child.exitCode !== null) return
  try { child.kill() } catch { /* yoksay */ }
  await sleep(600)
  if (child.exitCode === null) {
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      } else {
        process.kill(child.pid, 'SIGKILL')
      }
    } catch { /* zaten kapandı */ }
  }
}

function stopServer() {
  if (!server) return
  const child = server
  server = null
  if (child.exitCode !== null) return
  try { child.kill() } catch { /* yoksay */ }
}

function countLines(pattern) {
  return (serverOutput.match(pattern) || []).length
}

async function fetchText(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) })
  return { status: response.status, text: await response.text() }
}

async function main() {
  step('adres kuralları')
  check('gerçek HTTPS feed kabul ediliyor',
    !!validateFeedURL('https://guncelleme.sirket.com/win').url)
  check('.example yer tutucusu reddediliyor',
    !!validateFeedURL('https://updates.nexora.example/win').error)
  check('.ornek yer tutucusu reddediliyor',
    !!validateFeedURL('https://guncelleme.ornek.com/win').error)
  check('düz HTTP derlemede reddediliyor',
    !!validateFeedURL('http://127.0.0.1:8787').error)
  check('çalışma zamanında yerel HTTP kabul ediliyor',
    !!safeFeedURL('http://127.0.0.1:8787'))
  check('çalışma zamanında yer tutucu reddediliyor',
    safeFeedURL('https://updates.nexora.example/win') === null)

  const packagedApp = path.join(
    root, 'dist', 'win-unpacked', process.platform === 'win32' ? 'Nexora.exe' : 'Nexora'
  )

  if (options.build) {
    step(options.signed ? 'imzalı derleme' : 'derleme')
    const script = options.signed ? 'dist:signed' : 'dist'
    const build = runNpm(script, [], { NEXORA_UPDATE_URL: 'https://guncelleme.sirket.com/win' })
    check(`${script} başarılı`, build.status === 0, `çıkış kodu ${build.status}`)
    const appUpdate = path.join(root, 'dist', 'win-unpacked', 'resources', 'app-update.yml')
    const configured = fs.existsSync(appUpdate) ? fs.readFileSync(appUpdate, 'utf8') : ''
    check('app-update.yml gerçek HTTPS adresini taşıyor',
      configured.includes('https://guncelleme.sirket.com/win'), configured.trim().split(/\r?\n/)[1] || '')
    const leftovers = fs.readdirSync(root).filter((name) => name.startsWith('.nexora-build-'))
    check('geçici derleme yapılandırması temizlendi', leftovers.length === 0, leftovers.join(', '))
  }

  step('paket ve feed')
  check('paketli uygulama hazır', fs.existsSync(packagedApp), path.relative(root, packagedApp))
  if (!fs.existsSync(packagedApp)) throw new Error('dist/win-unpacked çıktısı yok')

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const distLatest = path.join(root, 'dist', 'latest.yml')
  if (!fs.existsSync(distLatest)) throw new Error('dist/latest.yml yok')
  const distInfo = latestInfo(distLatest)
  check('latest.yml sürümü package.json ile aynı',
    distInfo.version === pkg.version, `${distInfo.version} / ${pkg.version}`)

  const prepared = runNode('prepare-feed.js', [
    `--from=${path.join(root, 'dist')}`,
    `--to=${feedDir}`
  ])
  check('feed:prepare başarılı', prepared.status === 0, `çıkış kodu ${prepared.status}`)
  const feedLatest = path.join(feedDir, 'latest.yml')
  const installerPath = path.join(feedDir, distInfo.installer)
  check('feed kurulum dosyasını içeriyor', fs.existsSync(installerPath), distInfo.installer)
  if (fs.existsSync(installerPath) && distInfo.sha512) {
    const digest = crypto.createHash('sha512').update(fs.readFileSync(installerPath)).digest('base64')
    check('latest.yml SHA-256/SHA-512 imzası doğru', digest === distInfo.sha512)
  }

  step('yerel feed sunucusu')
  const { port, token, base } = await startServer()

  step('placeholder yayın reddi')
  const putBeforeReject = countLines(/PUT \//g)
  const rejected = runNode('publish-feed.js', [
    `--dir=${feedDir}`,
    '--url=https://updates.nexora.example/win'
  ])
  check('publish-feed yer tutucuyu reddediyor',
    rejected.status === 1 && /yer tutucu/.test(rejected.stderr || ''),
    `çıkış kodu ${rejected.status}`)
  check('reddedilen yayın sunucuya dosya göndermedi',
    countLines(/PUT \//g) === putBeforeReject)

  step('generic feed yayını')
  const published = runNode('publish-feed.js', [
    `--dir=${feedDir}`,
    `--url=${base}`,
    `--token=${token}`
  ])
  check('publish-feed yükleyip doğruladı',
    published.status === 0 && /Doğrulandı/.test(published.stdout || ''),
    `çıkış kodu ${published.status}`)
  let putCount = putBeforeReject
  try {
    putCount = await waitFor(
      () => countLines(/PUT \//g) >= putBeforeReject + 3 ? countLines(/PUT \//g) : null,
      10000,
      'PUT sunucu günlüğü'
    )
  } catch { /* aşağıdaki kontrol hatayı raporlar */ }
  check('latest.yml, kurulum ve blockmap PUT ile yüklendi',
    putCount >= putBeforeReject + 3,
    `${putCount - putBeforeReject} PUT`)

  try {
    const remote = await fetchText(base + '/latest.yml')
    check('yayınlanan latest.yml GET ile okunuyor',
      remote.status === 200 && remote.text === fs.readFileSync(feedLatest, 'utf8'),
      `HTTP ${remote.status}`)
  } catch (err) {
    check('yayınlanan latest.yml GET ile okunuyor', false, err.message)
  }

  let originalLatest = null
  try {
    step('paketli uygulama: güncel feed')
    const latestGetBefore = countLines(/GET \/latest\.yml/g)
    const current = await startApp('current', base)
    const currentWs = await chromeBridge(current.cdpPort)
    await evaluate(currentWs, `
      window.__nexoraUpdates = [];
      window.nexora.onUpdateStatus((item) => window.__nexoraUpdates.push(item));
      window.nexora.updateCheck();
    `)
    const currentState = await waitUpdateState(
      currentWs,
      (item) => ['none', 'available', 'error'].includes(item.state),
      60000
    )
    check('paketli uygulama feed sonucunu aldı',
      currentState.state === 'none',
      `${currentState.state}: ${currentState.message || ''}`)
    let latestGets = 0
    try {
      latestGets = await waitFor(
        () => countLines(/GET \/latest\.yml/g) > latestGetBefore ? countLines(/GET \/latest\.yml/g) : null,
        10000,
        'paketli uygulama latest.yml isteği'
      )
    } catch { /* aşağıdaki kontrol hatayı raporlar */ }
    check('paketli uygulama latest.yml isteği sunucuya ulaştı',
      latestGets > latestGetBefore,
      `${latestGets - latestGetBefore} GET`)
    await killApp()
  } catch (err) {
    check('paketli uygulama: güncel feed', false, err.message)
    await killApp()
  }

  try {
    step('yeni sürüm bildirimi ve indirme')
    originalLatest = fs.readFileSync(feedLatest, 'utf8')
    fs.writeFileSync(feedLatest, originalLatest.replace(/^version:\s*(.+)$/m, 'version: 999.0.0'))
    const newer = await startApp('newer', base)
    const newerWs = await chromeBridge(newer.cdpPort)
    await evaluate(newerWs, `
      window.__nexoraUpdates = [];
      window.nexora.onUpdateStatus((item) => window.__nexoraUpdates.push(item));
      window.nexora.updateCheck();
    `)
    const available = await waitUpdateState(
      newerWs,
      (item) => ['available', 'none', 'error'].includes(item.state),
      60000
    )
    check('yeni sürüm bildirimi alındı',
      available.state === 'available' && available.version === '999.0.0',
      `${available.state}: ${available.version || available.message || ''}`)

    if (!options.noDownload && available.state === 'available') {
      const getBefore = countLines(/GET \//g)
      await triggerUpdate(newerWs, 'updateDownload')
      const downloaded = await waitUpdateState(
        newerWs,
        (item) => ['downloaded', 'error'].includes(item.state),
        180000
      )
      check('güncelleme indirildi', downloaded.state === 'downloaded',
        `${downloaded.state}: ${downloaded.message || ''}`)
      let downloadLogged = false
      try {
        await waitFor(
          () => (countLines(/GET \//g) > getBefore || serverOutput.includes('GET /' + distInfo.installer)) && serverOutput.includes(distInfo.installer) || null,
          10000,
          'kurulum dosyası indirme günlüğü'
        )
        downloadLogged = true
      } catch { /* aşağıdaki kontrol hatayı raporlar */ }
      check('kurulum dosyası sunucudan alındı', downloadLogged, distInfo.installer)
    }
    /* Kurulum dosyası hiçbir zaman çalıştırılmaz: updateInstall() çağrılmaz,
       uygulama zorla sonlandırılır (autoInstallOnAppQuit tetiklenmez). */
    await killApp()
  } catch (err) {
    check('yeni sürüm bildirimi ve indirme', false, err.message)
    await killApp()
  } finally {
    if (originalLatest !== null) fs.writeFileSync(feedLatest, originalLatest)
  }

  try {
    step('çalışma zamanı placeholder reddi')
    const getBefore = countLines(/GET \//g)
    const placeholder = await startApp('placeholder', 'https://updates.nexora.example/win')
    const placeholderWs = await chromeBridge(placeholder.cdpPort)
    await evaluate(placeholderWs, `
      window.__nexoraUpdates = [];
      window.nexora.onUpdateStatus((item) => window.__nexoraUpdates.push(item));
      window.nexora.updateCheck();
    `)
    const rejectedState = await waitUpdateState(
      placeholderWs,
      (item) => ['error', 'none', 'available', 'downloaded'].includes(item.state),
      30000
    )
    check('yer tutucu feed çalışma zamanında reddedildi',
      rejectedState.state === 'error' && /güvensiz|placeholder/.test(rejectedState.message || ''),
      `${rejectedState.state}: ${rejectedState.message || ''}`)
    await sleep(1000)
    check('yer tutucu feed için ağ isteği yapılmadı',
      countLines(/GET \//g) === getBefore,
      `${countLines(/GET \//g) - getBefore} GET`)
    await killApp()
  } catch (err) {
    check('çalışma zamanı placeholder reddi', false, err.message)
    await killApp()
  }
}

main()
  .then(() => {
    const failed = results.filter((item) => !item.ok)
    writeReport(failed.length ? 'FAIL' : 'PASS', null)
    if (failed.length) process.exitCode = 1
  })
  .catch((err) => {
    check('uçtan uca akış tamamlandı', false, err.message)
    writeReport('ERROR', err)
    process.exitCode = 1
  })
  .finally(() => {
    killApp()
    stopServer()
  })
