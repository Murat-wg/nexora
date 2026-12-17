'use strict'

/* CDP duman testi: gerçek Electron sürecinde chrome ve dahili sayfa köprülerini
   çağırır, profil/şifre/izin/oturum/çeviri/senkronizasyon akışlarını doğrular.

   Kullanım:
     node scripts/smoke-cdp.js            // gerekirse Electron'u kendisi başlatır
     node scripts/smoke-cdp.js 9223       // hazır bir --remote-debugging-port'a bağlanır
*/

const fs = require('fs')
const crypto = require('node:crypto')
const http = require('node:http')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')

const rangePayload = Buffer.from(
  Array.from({ length: 4096 }, (_, index) => `Nexora CDP Range satırı ${index}\n`).join(''),
  'utf8'
)
const rangePayloadHash = crypto.createHash('sha256').update(rangePayload).digest('hex')

const root = path.join(__dirname, '..')
const pageTranslateScripts = require(path.join(root, 'src', 'main', 'page-translate'))
const port = Number(process.argv[2] || process.env.NEXORA_CDP_PORT || 9223)
const base = `http://127.0.0.1:${port}`
const results = []
let child = null
let chromeWs = null
let loginServer = null
let pwaServer = null
let fixtureServer = null
let storeServer = null
let smokeData = null
const sockets = []
let seq = 1
let stepLabel = 'başlatma'
let launchError = null

const step = (label) => { stepLabel = label; console.log(`  adım: ${label}`) }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail === undefined ? '' : String(detail) })
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail === undefined ? '' : ' — ' + detail}`)
  /* GitHub Actions bu satırı check annotation olarak gösterir; girişsiz
     log erişimi olmadığında bile hangi kontrolün düştüğü okunabilir. */
  if (!ok) console.error(`::error::CDP kontrolü başarısız: ${name}${detail === undefined ? '' : ' — ' + detail}`)
}

/* CI artefaktında adım adım kanıt bırak; loglar girişsiz okunamadığında
   hangi kontrolün düştüğü bu dosyadan görülebilir. */
function writeReport(status, error) {
  const payload = {
    status,
    step: stepLabel,
    error: error ? { message: error.message || String(error), stack: error.stack || '' } : null,
    results,
    capturedAt: new Date().toISOString()
  }
  const dir = path.join(root, 'artifacts', 'cdp')
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'smoke-cdp.json'), JSON.stringify(payload, null, 2) + '\n')
  } catch { /* rapor yazılamazsa test sonucunu etkilemez */ }

  /* Job log'una girişsiz erişilemediğinde bile sonuç iş sayfasında görünsün. */
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (!summaryPath) return
  try {
    const failed = results.filter((item) => !item.ok)
    const lines = [
      '### CDP duman testi',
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
    lines.push('Ayrıntı: `artifacts/cdp/smoke-cdp.json`', '', '')
    fs.appendFileSync(summaryPath, lines.filter((line) => line !== null).join('\n'))
  } catch { /* summary yazılamazsa test sonucunu etkilemez */ }
}

async function getTargets() {
  const res = await fetch(`${base}/json/list`)
  if (!res.ok) throw new Error(`CDP yanıtı: ${res.status}`)
  return res.json()
}

const wsMatcher = new WeakMap()
const wsNext = new WeakMap()

function resolveWs(ws) {
  let live = ws
  const seen = new Set()
  while (wsNext.has(live) && !seen.has(live)) {
    seen.add(live)
    live = wsNext.get(live)
  }
  return live
}

function connect(wsUrl, matcher = null) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    sockets.push(ws)
    if (matcher) wsMatcher.set(ws, matcher)
    ws.addEventListener('open', () => resolve(ws), { once: true })
    ws.addEventListener('error', (e) => reject(new Error('WebSocket açılamadı: ' + (e.message || ''))), { once: true })
  })
}

/* Sayfa bağlamı yeniden oluştuğunda CDP soketi de kapanabilir. Hedef eşleşmesini
   saklayıp yeniden bağlanır; çağıran eski ws referansını kullanmaya devam eder. */
async function reconnect(ws) {
  const original = resolveWs(ws)
  const matcher = wsMatcher.get(original) || wsMatcher.get(ws)
  if (!matcher) throw new Error('CDP soketi için hedef eşleşmesi yok')
  const target = await waitForTarget(matcher, 15000)
  const next = await connect(target.webSocketDebuggerUrl, matcher)
  wsNext.set(original, next)
  return next
}

function retryEvaluate(ws, expression, attempts, resolve, reject) {
  setTimeout(async () => {
    try {
      let live = resolveWs(ws)
      if (!live || live.readyState !== WebSocket.OPEN) live = await reconnect(ws)
      evaluate(live, expression, attempts - 1).then(resolve, reject)
    } catch (err) {
      reject(err)
    }
  }, 250)
}

function evaluate(ws, expression, attempts = 6) {
  const live = resolveWs(ws)
  const id = seq++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      live.removeEventListener('message', onMessage)
      reject(new Error(`CDP zaman aşımı (${stepLabel}) | ifade: ${expression.slice(0, 200)}`))
    }, 20000)
    const onMessage = (event) => {
      let msg
      try { msg = JSON.parse(event.data) } catch { return }
      if (!msg || msg.id !== id) return
      clearTimeout(timer)
      live.removeEventListener('message', onMessage)
      if (msg.error) {
        const text = JSON.stringify(msg.error)
        /* İlk sayfa yüklenirken CDP bağlamı yeniden oluşabilir veya hedef
           yeniden yayınlanabilir; komut çalıştırılmadan döner. Kısa süre
           bekleyip yeniden dene. */
        if (attempts > 1 && /Execution context was destroyed|Cannot find context with specified id|Inspected target navigated or closed|Target closed|WebSocket is not open/.test(text)) {
          retryEvaluate(live, expression, attempts, resolve, reject)
          return
        }
        return reject(new Error(text))
      }
      if (msg.result && msg.result.exceptionDetails) {
        const ex = msg.result.exceptionDetails
        const detail = ex.exception && ex.exception.description ? ex.exception.description : ''
        return reject(new Error(`${ex.text} ${detail} | ifade: ${expression.slice(0, 400)}`))
      }
      const value = msg.result && msg.result.result
      if (!value) return resolve(null)
      if ('value' in value) return resolve(value.value)
      if ('description' in value) return resolve(value.description)
      resolve(null)
    }
    live.addEventListener('message', onMessage)
    try {
      live.send(JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true, userGesture: true }
      }))
    } catch (err) {
      clearTimeout(timer)
      live.removeEventListener('message', onMessage)
      if (attempts > 1) retryEvaluate(live, expression, attempts, resolve, reject)
      else reject(err)
    }
  })
}

function sendCommand(ws, method, params = {}) {
  const live = resolveWs(ws)
  const id = seq++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      live.removeEventListener('message', onMessage)
      reject(new Error(`CDP komut zaman aşımı (${stepLabel}) | ${method}`))
    }, 15000)
    const onMessage = (event) => {
      let msg
      try { msg = JSON.parse(event.data) } catch { return }
      if (!msg || msg.id !== id) return
      clearTimeout(timer)
      live.removeEventListener('message', onMessage)
      if (msg.error) reject(new Error(JSON.stringify(msg.error)))
      else resolve(msg.result)
    }
    live.addEventListener('message', onMessage)
    live.send(JSON.stringify({ id, method, params }))
  })
}

async function waitForTarget(match, timeout = 12000) {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    try {
      const target = (await getTargets()).find(match)
      if (target && target.webSocketDebuggerUrl) return target
    } catch { /* CDP henüz hazır değil */ }
    await sleep(200)
  }
  throw new Error('CDP hedefi bulunamadı')
}

async function waitForServer() {
  const until = Date.now() + 25000
  while (Date.now() < until) {
    if (launchError) throw launchError
    try { await getTargets(); return } catch { await sleep(250) }
  }
  throw new Error('CDP sunucusu başlamadı')
}

async function startApp() {
  const testData = path.join(os.tmpdir(), 'opencode', `nexora-smoke-cdp-${process.pid}`)
  fs.mkdirSync(testData, { recursive: true })

  /* Bu test dağıtım paketini sınar. Önce npm run dist çıktısını kullan; geliştirme
     Electron ikilisi eksikse (CI'da postinstall atlanabiliyor) paketli exe hâlâ
     vardır ve aynı köprüleri sunar. Yalnızca paket yoksa dev ikilisine düş. */
  const packaged = path.join(root, 'dist', 'win-unpacked', process.platform === 'win32' ? 'Nexora.exe' : 'Nexora')
  const dev = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
  const app = fs.existsSync(packaged) ? packaged : dev
  if (!fs.existsSync(app)) {
    throw new Error(`Başlatılacak uygulama bulunamadı: ${app} (önce npm run dist çalıştırın)`)
  }
  const args = app === packaged
    ? [`--remote-debugging-port=${port}`, `--user-data-dir=${testData}`, '--enable-logging=stderr']
    : ['.', '--dev', `--remote-debugging-port=${port}`, `--user-data-dir=${testData}`, '--enable-logging=stderr']

  /* Windows'ta Electron kullanıcı dizinini SHGetKnownFolderPath ile alır; APPDATA
     ortam değişkeni yeterli değildir. Ayrım için --user-data-dir zorunludur. */
  /* CDP regresyonu güncelleme trafiğini sınamaz (o ayrı test:test:update);
     gerçek feed ile derlenmiş pakette arka plan denetimi köprüleri etkilemesin. */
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
  /* spawn ENOENT gibi hatalarda 'error' olayı yakalanmazsa Node süreci hiçbir
     annotation yazmadan anında çıkıyor; CI'da adım 1 saniyede düşüyordu. */
  child.on('error', (err) => {
    launchError = err
    console.error(`::error::CDP uygulaması başlatılamadı (${path.relative(root, app)}): ${err.message}`)
    writeReport('ERROR', err)
  })
  await waitForServer()
}

async function stopApp() {
  if (!child || child.exitCode !== null) return
  try { child.kill() } catch { /* yoksay */ }
  await sleep(400)
  if (child.exitCode === null) {
    try { process.kill(child.pid, 'SIGKILL') } catch { /* yoksay */ }
  }
}

async function chrome() {
  if (chromeWs) return chromeWs
  const matcher = (t) => t.type === 'page' && t.url.startsWith('file:') && /renderer\/index\.html/.test(t.url)
  const target = await waitForTarget(matcher)
  const ws = await connect(target.webSocketDebuggerUrl, matcher)
  /* Hedef URL'si yayınlandığında preload köprüsü henüz enjekte edilmemiş
     olabilir; yalnızca CDP hedefine güvenmek yerine bridge'i bekleyin. */
  const ready = await evaluate(ws, `(async () => {
    const due = Date.now() + 15000
    while (Date.now() < due && !(window.nexora && typeof window.nexora.createTab === 'function')) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return !!(window.nexora && typeof window.nexora.createTab === 'function')
  })()`)
  if (!ready) throw new Error('Chrome renderer bridge hazır olmadı')
  chromeWs = ws
  return chromeWs
}

async function openInternal(host, openMethod) {
  const ws = await chrome()
  await evaluate(ws, `window.nexora.${openMethod}()`)
  const matcher = (t) => t.type === 'page' && t.url.startsWith(`nexora://${host}/`)
  const target = await waitForTarget(matcher)
  const internal = await connect(target.webSocketDebuggerUrl, matcher)
  /* Hedef URL yayınlandığında preload köprüsü henüz enjekte edilmemiş
     olabilir; çağıranlar nexora.* kullandığı için bridge'i burada bekleyin. */
  const ready = await evaluate(internal, `(async () => {
    const due = Date.now() + 15000
    while (Date.now() < due && !window.nexora) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return !!window.nexora
  })()`)
  if (!ready) throw new Error(`${host} internal bridge hazır olmadı`)
  return internal
}

function startLoginServer() {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>CDP Smoke</title></head><body>' +
        '<form><input id="u" type="text" autocomplete="username"><input id="p" type="password" autocomplete="current-password"></form>' +
        '</body></html>')
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

function startPwaServer() {
  let version = '1'
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (url.pathname === '/manifest.webmanifest') {
      res.writeHead(200, { 'content-type': 'application/manifest+json' })
      res.end(JSON.stringify({
        name: 'CDP Smoke PWA',
        short_name: 'Smoke',
        start_url: '/app/',
        scope: '/app/',
        version,
        theme_color: '#7c5cff',
        icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }]
      }))
      return
    }
    if (url.pathname === '/icon.svg') {
      res.writeHead(200, { 'content-type': 'image/svg+xml' })
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192"><rect width="192" height="192" fill="#7c5cff"/></svg>')
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="manifest" href="/manifest.webmanifest"><title>CDP PWA</title></head><body>CDP PWA</body></html>')
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, setVersion: (v) => { version = String(v) } }))
  })
}

/* Testler için bağımlılıksız ZIP (store yöntemi) üretir. */
function crc32(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(String(input))
  let crc = -1
  for (const byte of buffer) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ -1) >>> 0
}

function makeZip(entries) {
  const date = new Date()
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)
  const dosDate = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  const parts = []
  const centralEntries = []
  let offset = 0
  for (const [name, text] of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const data = Buffer.from(text, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    parts.push(local, nameBuf, data)
    centralEntries.push({ nameBuf, crc, size: data.length, offset })
    offset += local.length + nameBuf.length + data.length
  }
  let centralSize = 0
  for (const entry of centralEntries) {
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(dosTime, 12)
    central.writeUInt16LE(dosDate, 14)
    central.writeUInt32LE(entry.crc, 16)
    central.writeUInt32LE(entry.size, 20)
    central.writeUInt32LE(entry.size, 24)
    central.writeUInt16LE(entry.nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(entry.offset, 42)
    parts.push(central, entry.nameBuf)
    centralSize += central.length + entry.nameBuf.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(centralEntries.length, 8)
  end.writeUInt16LE(centralEntries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  parts.push(end)
  return Buffer.concat(parts)
}

function startFixtureServer(zip) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (url.pathname === '/download.txt') {
      res.writeHead(200, {
        'content-type': 'text/plain; charset=utf-8',
        'content-disposition': 'attachment; filename="nexora-smoke.txt"'
      })
      res.end('Nexora CDP indirme testi\n')
      return
    }
    if (url.pathname === '/range.bin' || url.pathname === '/tcp.bin') {
      const filename = url.pathname === '/tcp.bin' ? 'nexora-smoke-tcp.bin' : 'nexora-smoke-range.bin'
      const match = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range || ''))
      if (match) {
        const start = Number(match[1])
        const end = match[2] ? Math.min(Number(match[2]), rangePayload.length - 1) : rangePayload.length - 1
        if (start >= rangePayload.length || end < start) {
          res.writeHead(416, { 'content-range': `bytes */${rangePayload.length}` })
          res.end()
          return
        }
        const chunk = rangePayload.subarray(start, end + 1)
        res.writeHead(206, {
          'content-type': 'application/octet-stream',
          'content-length': chunk.length,
          'content-range': `bytes ${start}-${end}/${rangePayload.length}`,
          'accept-ranges': 'bytes',
          'content-disposition': `attachment; filename="${filename}"`,
          etag: '"nexora-cdp-range"',
          'last-modified': 'Wed, 02 Dec 2026 10:00:00 GMT'
        })
        res.end(chunk)
        return
      }
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': rangePayload.length,
        'accept-ranges': 'bytes',
        'content-disposition': `attachment; filename="${filename}"`,
        etag: '"nexora-cdp-range"',
        'last-modified': 'Wed, 02 Dec 2026 10:00:00 GMT'
      })
      res.end(rangePayload)
      return
    }
    if (url.pathname === '/bundle.zip') {
      res.writeHead(200, {
        'content-type': 'application/zip',
        'content-disposition': 'attachment; filename="nexora-smoke-bundle.zip"'
      })
      res.end(zip)
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><html lang="tr"><meta charset="utf-8"><title>CDP Fixture</title><body>CDP fixture</body></html>')
  })
  return new Promise((resolve) => {
    server.listen(0, '0.0.0.0', () => resolve({ server, port: server.address().port }))
  })
}

function startStoreServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (url.pathname === '/store/catalog.json') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({
        name: 'Nexora Eklenti Mağazası',
        version: '1.0.0',
        updated: '2026-12-02T09:00:00.000Z',
        source: 'fixture',
        items: [
          {
            id: 'gece-gozu',
            name: 'Gece Gözü',
            version: '9.9.9',
            author: 'Nexora',
            category: 'Görüm',
            icon: 'nexora://assets/store-icons/moon.svg',
            description: 'CDP Smoke Web Store katalog akışı için fixture eklentisi.',
            longDescription: 'Uzak katalogdan indirilen eklentinin senkron sürüm bilgisi.',
            permissions: ['<all_urls>'],
            rating: 4.8,
            installs: '12,4 B',
            featured: true,
            path: 'gece-gozu'
          }
        ]
      }))
      return
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
  })
  return new Promise((resolve) => {
    server.listen(0, '0.0.0.0', () => resolve({ server, port: server.address().port }))
  })
}

async function waitFor(predicate, timeout = 10000, interval = 200) {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    const value = await predicate()
    if (value) return value
    await sleep(interval)
  }
  return null
}

async function main() {
  let ownApp = false
  try {
    await getTargets()
  } catch {
    await startApp()
    ownApp = true
  }
  if (!ownApp) child = null

  const cw = await chrome()
  const bridge = await evaluate(cw, `JSON.stringify(['openProfiles','openImport','openPasswords','openPermissions','openSessions','openTranslate','openShortcuts','toggleReader','printPreview','saveWorkspace','openSession','openUrls','installExtension','checkExtensionUpdates','checkPwaUpdates','precachePwa','installPwa'].filter((k) => typeof window.nexora[k] !== 'function'))`)
  check('chrome bridge yeni metodları', bridge === '[]', bridge)

  const state = await evaluate(cw, `JSON.stringify((window.__nexoraState || {}).tabs ? Object.keys(window.__nexoraState) : Object.keys(window))`)
  check('chrome renderer yüklendi', typeof state === 'string' && state.length > 2, String(state).slice(0, 120))

  // Profiller
  {
    const ws = await openInternal('profiles', 'openProfiles')
    const r = await evaluate(ws, `(async () => {
      const list = await nexora.profiles.list();
      const current = await nexora.profiles.current();
      const made = await nexora.profiles.create('CDP Smoke');
      const id = made && made.profile ? made.profile.id : null;
      const after = await nexora.profiles.list();
      const renamed = id ? await nexora.profiles.rename(id, 'CDP Smoke 2') : null;
      const afterRename = await nexora.profiles.list();
      const removed = id ? await nexora.profiles.remove(id) : null;
      const afterRemove = await nexora.profiles.list();
      /* Liste uzunluğu yerine kimliğe göre doğrula; eşzamanlı profil
         değişiklikleri sıralamayı kaydırsa da sonuç kararlı kalır. */
      const grown = !!id && after.some((p) => p.id === id);
      const renamedOk = !!(renamed && renamed.ok) &&
        afterRename.some((p) => p.id === id && p.name === 'CDP Smoke 2');
      const removedOk = !!(removed && removed.ok) &&
        !afterRemove.some((p) => p.id === id);
      return { list: list.length, active: current && current.active, made: !!(made && made.ok), renamed: renamedOk, grown, removed: removedOk };
    })()`)
    check('profil list/current', r && r.list >= 1 && r.active === true, JSON.stringify(r))
    check('profil create/rename/remove', r && r.made && r.renamed && r.grown && r.removed, JSON.stringify(r))
  }

  // Yer imi klasörleri: gerçek IPC üzerinden ekle, taşı, sil
  {
    const ws = await openInternal('bookmarks', 'openBookmarks')
    const r = await evaluate(ws, `(async () => {
      const name = 'CDP Klasör ' + Date.now();
      const made = await nexora.bookmarks.folders.add({ name });
      const folderId = made && made.folder ? made.folder.id : null;
      const url = 'https://cdp-bookmark.example/';
      const added = await nexora.bookmarks.add({ url, title: 'CDP Yer İmi', folderId });
      const bookmark = (await nexora.bookmarks.list()).find((item) => item.url === url);
      const listed = (await nexora.bookmarks.folders.list()).some((folder) => folder.id === folderId);
      /* Sayfayı gerçek bir kullanıcı tıklamasıyla yenile; DOM'da klasör adını ara. */
      const rootRow = document.querySelector('[data-folder="root"]');
      if (rootRow) rootRow.click();
      const deadline = Date.now() + 4000;
      let rendered = false;
      while (Date.now() < deadline) {
        const host = document.querySelector('#folders');
        if (host && host.textContent.includes(name)) {
          rendered = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      /* Çift tıklayarak yeniden adlandır; yeni adı IPC'den doğrula. */
      let renamed = false;
      const nameEl = [...document.querySelectorAll('[data-folder-name]')]
        .find((element) => element.textContent === name);
      if (nameEl) {
        nameEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 120));
        nameEl.textContent = name + ' X';
        nameEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        const renameDeadline = Date.now() + 4000;
        while (Date.now() < renameDeadline) {
          const folderList = await nexora.bookmarks.folders.list();
          if (folderList.some((folder) => folder.id === folderId && folder.name === name + ' X')) {
            renamed = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      const moved = bookmark ? await nexora.bookmarks.move({ id: bookmark.id, folderId: null }) : null;
      const afterMove = (await nexora.bookmarks.list()).find((item) => item.url === url);
      const removedFolder = folderId ? await nexora.bookmarks.folders.remove(folderId) : null;
      if (bookmark) await nexora.bookmarks.remove(bookmark.id);
      return {
        made: !!(made && made.ok),
        listed,
        added: Array.isArray(added),
        rendered,
        renamed,
        bound: !!(bookmark && bookmark.folderId === folderId),
        moved: !!(moved && moved.ok && afterMove && !afterMove.folderId),
        removed: !!(removedFolder && removedFolder.ok)
      };
    })()`)
    check('yer imi klasörü ekle/adlandır/taşı/sil', r && r.made && r.listed && r.added && r.rendered && r.renamed && r.bound && r.moved && r.removed, JSON.stringify(r))
  }

  // İçe aktarma
  {
    const ws = await openInternal('import', 'openImport')
    const r = await evaluate(ws, `(async () => {
      const found = await nexora.import.detect('chrome');
      return { ok: Array.isArray(found), count: Array.isArray(found) ? found.length : -1 };
    })()`)
    check('içe aktarma profil taraması', r && r.ok, JSON.stringify(r))

    const sessionRecord = {
      name: 'CDP Smoke Oturum',
      source: 'snss',
      tabs: [
        { url: 'https://cdp-smoke.example/bir', title: 'Bir', groupId: 'g1', pinned: true },
        { url: 'https://cdp-smoke.example/iki', title: 'İki' },
        { url: 'nexora://newtab', title: 'Yeni sekme' }
      ],
      windows: [
        {
          tabs: [
            { url: 'https://cdp-smoke.example/bir', title: 'Bir', groupId: 'g1', pinned: true },
            { url: 'https://cdp-smoke.example/iki', title: 'İki' }
          ],
          activeIndex: 0,
          groups: [{ id: 'g1', name: 'Grup', color: 'blue' }]
        },
        { tabs: [{ url: 'nexora://newtab', title: 'Yeni sekme' }], activeIndex: 0 }
      ],
      groups: [{ id: 'g1', name: 'Grup', color: 'blue' }]
    }
    const applied = await evaluate(ws, `(async () => {
      const hasBridge = typeof nexora.import.applySession === 'function';
      const record = ${JSON.stringify(sessionRecord)};
      const result = hasBridge ? await nexora.import.applySession(record, false) : null;
      const invalid = hasBridge ? await nexora.import.applySession({ tabs: 'bozuk' }, false) : null;
      const list = result && result.ok ? await nexora.sessions.list() : [];
      const row = result && result.ok ? list.find((x) => x.id === result.id) : null;
      const removed = row ? await nexora.sessions.remove(result.id) : false;
      return {
        hasBridge,
        ok: !!(result && result.ok),
        rejected: !!(invalid && invalid.ok === false),
        windows: row ? row.windowCount : -1,
        count: row ? row.count : -1,
        source: row ? row.source : '',
        removed: !!removed
      };
    })()`)
    check('import.applySession çoklu pencere oturumunu kaydediyor',
      !!(applied.hasBridge && applied.ok && applied.rejected && applied.windows === 2 && applied.count === 3 && applied.source === 'snss' && applied.removed),
      JSON.stringify(applied))
  }

  // Şifre yöneticisi
  {
    const ws = await openInternal('passwords', 'openPasswords')
    const r = await evaluate(ws, `(async () => {
      const available = await nexora.passwords.available();
      const saved = await nexora.passwords.save({ origin: 'https://cdp-smoke.example', username: 'user', password: 's3cret' });
      const list = await nexora.passwords.list();
      const found = await nexora.passwords.find('https://cdp-smoke.example');
      const revealed = saved && saved.id ? await nexora.passwords.reveal(saved.id) : null;
      const removed = saved && saved.id ? await nexora.passwords.remove(saved.id) : null;
      const generated = await nexora.passwords.generate({ length: 24 });
      const strength = generated && generated.password ? await nexora.passwords.strength(generated.password) : null;
      const noPassword = await nexora.passwords.checkBreach({});
      return {
        available,
        saved: !!(saved && saved.ok),
        listed: list.some((x) => x.origin === 'https://cdp-smoke.example'),
        found: found.length,
        revealed: revealed && revealed.password === 's3cret',
        removed: !!removed,
        generated: !!(generated && generated.ok && generated.password.length === 24),
        strength: strength ? strength.score : -1,
        breachGuard: !!(noPassword && noPassword.ok === false && /gerekli/i.test(noPassword.error || '')),
        ui: !!document.querySelector('#genLength') && !!document.querySelector('#genOutput') && !!document.querySelector('#breachBtn')
      };
    })()`)
    check('şifre safeStorage uygunluğu', r && r.available === true, JSON.stringify(r))
    check('şifre save/list/find/reveal/remove', r && r.saved && r.listed && r.found >= 1 && r.revealed && r.removed, JSON.stringify(r))
    check('parola üret/güç/sızıntı koruması ve arayüzü', r && r.generated && r.strength >= 3 && r.breachGuard && r.ui, JSON.stringify(r))
  }

  // Reklam filtresi abonelikleri
  {
    const ws = await openInternal('adblock', 'openAdblock')
    const r = await evaluate(ws, `(async () => {
      const added = await nexora.adblock.addSubscription('https://cdp-smoke.example/filters.txt', 'CDP liste');
      const has = !!(added && added.ok && added.id);
      const listed = has ? (await nexora.adblock.status()).subscriptions.some((x) => x.id === added.id) : false;
      const toggled = has ? await nexora.adblock.setSubscriptionEnabled(added.id, false) : null;
      const disabled = !!(toggled && toggled.ok && (toggled.status.subscriptions || []).some((x) => x.id === added.id && x.enabled === false));
      const removed = has ? await nexora.adblock.removeSubscription(added.id) : null;
      const gone = !!(removed && removed.ok && !(removed.status.subscriptions || []).some((x) => x.id === added.id));
      const invalid = await nexora.adblock.addSubscription('http://cdp-smoke.example/filters.txt');
      return {
        ui: !!document.querySelector('#subscriptionForm') && !!document.querySelector('#subscriptionList'),
        has,
        listed,
        disabled,
        gone,
        rejected: !!(invalid && invalid.ok === false),
        noAutoFetch: !!(added && added.status.subscriptionRules === 0)
      };
    })()`)
    check('reklam aboneliği ekle/aç-kapat/kaldır ve arayüzü', r && r.ui && r.has && r.listed && r.disabled && r.gone && r.rejected && r.noAutoFetch, JSON.stringify(r))
  }

  // Site izinleri
  {
    const ws = await openInternal('permissions', 'openPermissions')
    const r = await evaluate(ws, `(async () => {
      const set = await nexora.permissions.set({ origin: 'https://cdp-smoke.example', type: 'camera', value: 'allow' });
      const list = await nexora.permissions.list();
      const row = list.find((x) => x.origin === 'https://cdp-smoke.example');
      const removed = await nexora.permissions.remove({ origin: 'https://cdp-smoke.example', type: 'camera' });
      await nexora.permissions.clear();
      return { set: !!set, allow: row && row.camera === 'allow', removed: !!removed };
    })()`)
    check('izin set/list/remove/clear', r && r.set && r.allow && r.removed, JSON.stringify(r))
  }

  // Oturumlar
  {
    const ws = await openInternal('sessions', 'openSessions')
    const r = await evaluate(ws, `(async () => {
      const saved = await nexora.sessions.save('CDP Smoke');
      const list = await nexora.sessions.list();
      const exported = saved ? await nexora.sessions.export(saved.id) : null;
      const text = exported && exported.text ? exported.text : null;
      const imported = text ? await nexora.sessions.import(text) : null;
      const renamed = saved ? await nexora.sessions.rename(saved.id, 'CDP Smoke 2') : false;
      const removed = saved ? await nexora.sessions.remove(saved.id) : false;
      const importedRemoved = imported && imported.ok ? await nexora.sessions.remove(imported.id) : false;
      return { saved: !!saved, listed: list.some((x) => x.id === (saved && saved.id)), exported: !!text, imported: !!(imported && imported.ok), renamed: !!renamed, removed: !!removed, importedRemoved: !!importedRemoved };
    })()`)
    check('oturum save/list/export/import', r && r.saved && r.listed && r.exported && r.imported, JSON.stringify(r))
    check('oturum rename/remove', r && r.renamed && r.removed && r.importedRemoved, JSON.stringify(r))
  }

  // Çeviri
  {
    const ws = await openInternal('translate', 'openTranslate')
    const r = await evaluate(ws, `(async () => {
      const languages = await nexora.translate.languages();
      const detected = await nexora.translate.detect('Hello world');
      const translated = await nexora.translate.translate('hello', 'tr');
      return { languages: Array.isArray(languages) ? languages.length : -1, detected: detected || '', text: translated && translated.text, ok: !!(translated && translated.ok) };
    })()`)
    check('çeviri languages/detect/translate', r && r.languages >= 2 && /^(tr|en|de|fr)$/.test(r.detected) && r.ok && /merhaba/i.test(String(r.text || '')), JSON.stringify(r))
  }

  // Tam sayfa çeviri betikleri: gerçek DOM'da uygula ve geri al
  {
    const ws = await openInternal('translate', 'openTranslate')
    /* Dahili sayfa bağlanır bağlanmaz hazır olmayabilir; betikler ve i18n
       uygulaması bitmeden okunan metin, geri yükleme karşılaştırmasını
       yanıltıyordu. Yükleme tamamlanana ve iki ardışık okuma aynı kalana dek
       bekleyin. */
    let beforeText = null
    let previousText = null
    for (let attempt = 0; attempt < 80 && beforeText === null; attempt += 1) {
      const state = await evaluate(ws, `(() => {
        if (!document.body) return null
        return {
          complete: document.readyState === 'complete',
          text: document.body.innerText,
          options: document.querySelectorAll('#targetLang option').length
        }
      })()`)
      if (state && state.complete && state.options > 0 && state.text) {
        if (state.text === previousText) beforeText = state.text
        previousText = state.text
      }
      if (beforeText === null) await new Promise((resolve) => setTimeout(resolve, 120))
    }
    const collected = await evaluate(ws, pageTranslateScripts.COLLECT_SCRIPT)
    const nodes = collected && Array.isArray(collected.nodes) ? collected.nodes.slice(0, 3) : []
    const items = nodes.map((node) => ({ id: node.id, text: 'CDP çeviri ' + node.id }))
    const applied = await evaluate(ws, pageTranslateScripts.buildApplyScript({ items, title: '', target: 'tr' }, 'tr'))
    const appliedText = await evaluate(ws, 'document.body.innerText')
    const restored = await evaluate(ws, pageTranslateScripts.RESTORE_SCRIPT)
    const restoredText = await evaluate(ws, 'document.body.innerText')
    const ok = nodes.length >= 1 && applied >= 1 &&
      appliedText.includes('CDP çeviri') && restored >= 1 && restoredText === beforeText
    check('tam sayfa çeviri betikleri uygular ve geri alır', ok,
      JSON.stringify({ nodes: nodes.length, applied, restored, restoredEqual: restoredText === beforeText }))
  }

  // Senkronizasyon
  {
    const ws = await openInternal('sync', 'openSync')
    const r = await evaluate(ws, `(async () => {
      const status = await nexora.sync.status();
      const conflicts = await nexora.sync.conflicts();
      return {
        status: !!status,
        conflicts: Array.isArray(conflicts),
        hasSecretApi: typeof nexora.sync.exportEncrypted === 'function' && typeof nexora.sync.importEncrypted === 'function',
        keys: status && Array.isArray(status.keys) ? status.keys : [],
        retry: status && typeof status.retryAttempt === 'number' ? status.retryAttempt : -1,
        revision: status && typeof status.revision === 'number' ? status.revision : -1,
        hasProfile: !!status && (status.profile === null || typeof status.profile === 'object')
      };
    })()`)
    const scope = ['savedSessions', 'sitePermissions', 'pwaApps'].every((key) => r.keys.includes(key))
    check('senkronizasyon status/conflicts ve v2 kapsamı',
      !!(r.status && r.conflicts && r.hasSecretApi && scope && r.retry === 0 && r.revision >= 0 && r.hasProfile),
      JSON.stringify(r))
  }

  // PWA / eklenti köprüleri
  {
    const ws = await openInternal('apps', 'openApps')
    const r = await evaluate(ws, `(async () => {
      const list = await nexora.apps.list();
      return { list: Array.isArray(list), hasUpdates: typeof nexora.apps.checkUpdates === 'function', hasCache: typeof nexora.apps.cacheStatus === 'function' };
    })()`)
    check('PWA list/update/cache köprüsü', r && r.list && r.hasUpdates && r.hasCache, JSON.stringify(r))
  }
  {
    const ws = await openInternal('extensions', 'openExtensions')
    const r = await evaluate(ws, `(async () => {
      const list = await nexora.extensions.list();
      return { list: Array.isArray(list), hasInstall: typeof nexora.extensions.installFile === 'function', hasUpdates: typeof nexora.extensions.checkUpdates === 'function' };
    })()`)
    check('eklenti list/install/update köprüsü', r && r.list && r.hasInstall && r.hasUpdates, JSON.stringify(r))
  }

  // Web Store akışı: uzak katalog -> kurulum -> güncelleme.
  {
    const started = await startStoreServer()
    storeServer = started.server
    const storeOrigin = `http://127.0.0.1:${started.port}`
    const catalogUrl = `${storeOrigin}/store/catalog.json`

    const extensionsWs = await openInternal('extensions', 'openExtensions')
    const hadCatalogUrl = JSON.parse(await evaluate(extensionsWs, `(async () => JSON.stringify(await nexora.settings.get()))()`)).extensionCatalogUrl || ''
    await evaluate(extensionsWs, `(async () => { await nexora.settings.set('extensionCatalogUrl', ${JSON.stringify(catalogUrl)}); return true })()`)
    const refreshed = JSON.parse(await evaluate(extensionsWs, `(async () => JSON.stringify(await nexora.extensions.refreshCatalog()))()`))
    const catalog = JSON.parse(await evaluate(extensionsWs, `(async () => JSON.stringify(await nexora.extensions.catalog()))()`))
    const storeItem = catalog && Array.isArray(catalog.items) ? catalog.items[0] : null
    check('Web Store uzak katalog listeliyor',
      !!(refreshed && Array.isArray(refreshed.items) && refreshed.items.length === 1 && storeItem && storeItem.version === '9.9.9' && Number(storeItem.rating) > 0 && storeItem.featured === true),
      JSON.stringify({ count: refreshed && refreshed.items ? refreshed.items.length : -1, version: storeItem && storeItem.version, rating: storeItem && storeItem.rating }))

    await evaluate(await chrome(), `window.nexora.createTab({ url: 'nexora://store' })`)
    const storeTarget = await waitForTarget((t) => t.type === 'page' && /^nexora:\/\/store(\/|$)/.test(t.url))
    const storeWs = await connect(storeTarget.webSocketDebuggerUrl, (t) => /^nexora:\/\/store(\/|$)/.test(t.url))
    const storeUi = JSON.parse(await evaluate(storeWs, `(async () => {
      const due = Date.now() + 15000
      while (Date.now() < due && !document.querySelector('.store-card')) {
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      const card = document.querySelector('.store-card')
      return JSON.stringify({
        title: (document.querySelector('#top h1') || {}).textContent || '',
        cards: document.querySelectorAll('.store-card').length,
        cardId: card ? card.dataset.id : '',
        version: card ? ((card.querySelector('.meta') || {}).textContent || '') : ''
      })
    })()`))
    check('Web Store mağaza sayfası render ediliyor', storeUi.cards >= 1 && storeUi.cardId === 'gece-gozu' && /9\.9\.9/.test(storeUi.version), JSON.stringify(storeUi))

    const storeStats = JSON.parse(await evaluate(storeWs, `(async () => {
      const text = (selector) => {
        const el = document.querySelector(selector)
        return el ? el.textContent.trim() : ''
      }
      return JSON.stringify({
        panel: !!document.querySelector('#storeStats'),
        catalog: text('[data-stat="catalog"]'),
        featured: text('[data-stat="featured"]'),
        rating: text('[data-stat="rating"]'),
        installs: text('[data-stat="installs"]'),
        installed: text('[data-stat="installed"]'),
        updates: text('[data-stat="updates"]'),
        categories: document.querySelectorAll('[data-category-bar]').length,
        source: text('.stats-source')
      })
    })()`))
    check('Web Store istatistik paneli katalog özetini gösteriyor',
      storeStats.panel && storeStats.catalog === '1' && storeStats.featured === '1' && storeStats.rating === '4,8' &&
        storeStats.installs === '12,4 B' && storeStats.installed === '0' && storeStats.updates === '0' &&
        storeStats.categories === 1 && /fixture/.test(storeStats.source),
      JSON.stringify(storeStats))

    const storeControls = JSON.parse(await evaluate(storeWs, `JSON.stringify({
      sortOptions: document.querySelectorAll('#sortSelect option').length,
      filters: document.querySelectorAll('#statusFilter [data-status]').length,
      refresh: !!document.querySelector('#refreshBtn'),
      dialog: (document.querySelector('#detail') || {}).getAttribute('role') || ''
    })`))
    check('Web Store sıralama ve durum filtreleri hazır',
      storeControls.sortOptions === 4 && storeControls.filters === 3 && storeControls.refresh && storeControls.dialog === 'dialog',
      JSON.stringify(storeControls))

    const installed = JSON.parse(await evaluate(extensionsWs, `(async () => JSON.stringify(await nexora.extensions.installStore('gece-gozu')))()`))
    check('Web Store mağazadan uzak eklenti kuruluyor', !!(installed && installed.ok), JSON.stringify(installed))

    const afterInstall = JSON.parse(await evaluate(storeWs, `(async () => {
      document.querySelector('#refreshBtn').click()
      const due = Date.now() + 15000
      while (Date.now() < due) {
        const current = (document.querySelector('[data-stat="installed"]') || {}).textContent || ''
        if (current.trim() === '1') break
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      return JSON.stringify({
        installed: (document.querySelector('[data-stat="installed"]') || {}).textContent.trim(),
        updates: (document.querySelector('[data-stat="updates"]') || {}).textContent.trim(),
        badges: [...document.querySelectorAll('.store-card .store-badge')].map((el) => el.textContent.trim()),
        action: (document.querySelector('.store-card [data-action]') || {}).textContent.trim()
      })
    })()`))
    check('Web Store kurulum sonrası rozet ve sayaçları güncelliyor',
      afterInstall.installed === '1' && afterInstall.updates === '1' &&
        afterInstall.badges.includes('Kurulu') && afterInstall.badges.includes('Güncelleme') &&
        afterInstall.action === 'Güncelle', JSON.stringify(afterInstall))

    const filterResult = JSON.parse(await evaluate(storeWs, `(async () => {
      const click = async (status) => {
        const button = document.querySelector('[data-status="' + status + '"]')
        button.click()
        await new Promise((resolve) => setTimeout(resolve, 50))
        return { cards: document.querySelectorAll('.store-card').length, pressed: button.getAttribute('aria-pressed') }
      }
      const updates = await click('updates')
      const installedOnly = await click('installed')
      const all = await click('all')
      const sort = document.querySelector('#sortSelect')
      sort.value = 'name'
      sort.dispatchEvent(new Event('change', { bubbles: true }))
      return JSON.stringify({ updates, installed: installedOnly, all, sort: sort.value, cards: document.querySelectorAll('.store-card').length })
    })()`))
    check('Web Store durum filtresi ve sıralama çalışıyor',
      filterResult.updates.cards === 1 && filterResult.updates.pressed === 'true' &&
        filterResult.installed.cards === 1 && filterResult.all.cards === 1 &&
        filterResult.sort === 'name' && filterResult.cards === 1,
      JSON.stringify(filterResult))

    const storeDetail = JSON.parse(await evaluate(storeWs, `(async () => {
      const card = document.querySelector('.store-card')
      card.focus()
      card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 80))
      const dialog = document.querySelector('#detail')
      const result = {
        open: !dialog.hidden,
        title: (document.querySelector('#detailTitle') || {}).textContent || '',
        flags: [...document.querySelectorAll('#detail .store-badge')].map((el) => el.textContent.trim()),
        actions: [...document.querySelectorAll('#detail [data-detail-action]')].map((el) => el.dataset.detailAction)
      }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      result.closed = dialog.hidden
      return JSON.stringify(result)
    })()`))
    check('Web Store ayrıntı diyaloğu klavye ile açılıp kapanıyor',
      storeDetail.open && storeDetail.title === 'Gece Gözü' && storeDetail.closed &&
        storeDetail.flags.includes('Kurulu') && storeDetail.flags.includes('Güncelleme var') &&
        storeDetail.actions.includes('update') && storeDetail.actions.includes('remove'),
      JSON.stringify(storeDetail))
    const updates = JSON.parse(await evaluate(extensionsWs, `(async () => JSON.stringify(await nexora.extensions.checkUpdates()))()`))
    const updateId = updates && updates[0] ? updates[0].id : ''
    check('Web Store güncelleme denetimi kurulan sürümü buluyor', Array.isArray(updates) && updates.length === 1 && updates[0].available === '9.9.9', JSON.stringify(updates))
    const applied = JSON.parse(await evaluate(extensionsWs, `(async () => JSON.stringify(await nexora.extensions.installUpdate(${JSON.stringify(updateId)})))()`))
    check('Web Store güncelleme kuruluyor', !!(applied && applied.ok), JSON.stringify(applied))
    const removed = JSON.parse(await evaluate(extensionsWs, `(async () => JSON.stringify(await nexora.extensions.remove(${JSON.stringify(updateId)})))()`))
    check('Web Store kurulum sonrası temizleniyor', Array.isArray(removed), JSON.stringify(removed))

    await evaluate(extensionsWs, `(async () => { await nexora.settings.set('extensionCatalogUrl', ${JSON.stringify(hadCatalogUrl)}); return true })()`)
    storeServer.close()
    storeServer = null
  }

  // PWA kurulum / sürüm denetimi / güncelleme / çevrimdışı önbellek.
  {
    const started = await startPwaServer()
    pwaServer = started.server
    const ws = await openInternal('apps', 'openApps')
    const site = JSON.stringify(`http://127.0.0.1:${started.port}/`)
    const installed = JSON.parse(await evaluate(ws, `(async () => JSON.stringify(await nexora.apps.install(${site})))()`))
    const id = installed && installed.app ? installed.app.id : null
    const listed = JSON.parse(await evaluate(ws, `(async () => JSON.stringify(await nexora.apps.list()))()`))
    const before = JSON.parse(await evaluate(ws, `(async () => JSON.stringify(await nexora.apps.cacheStatus(${JSON.stringify(id)})))()`))
    const cached = JSON.parse(await evaluate(ws, `(async () => JSON.stringify(await nexora.apps.precache(${JSON.stringify(id)})))()`))
    const after = JSON.parse(await evaluate(ws, `(async () => JSON.stringify(await nexora.apps.cacheStatus(${JSON.stringify(id)})))()`))
    const noUpdate = JSON.parse(await evaluate(ws, `(async () => JSON.stringify(await nexora.apps.checkUpdates(${JSON.stringify(id)})))()`))
    started.setVersion('2')
    const update = JSON.parse(await evaluate(ws, `(async () => JSON.stringify(await nexora.apps.checkUpdates(${JSON.stringify(id)})))()`))
    const applied = JSON.parse(await evaluate(ws, `(async () => JSON.stringify(await nexora.apps.applyUpdate(${JSON.stringify(id)})))()`).catch(() => '{"ok":false}'))
    await evaluate(ws, `(async () => nexora.apps.remove(${JSON.stringify(id)}))()`)
    const afterRemove = JSON.parse(await evaluate(ws, `(async () => JSON.stringify(await nexora.apps.list()))()`))
    check('PWA manifest kurulumu ve kapsamı', !!(installed && installed.ok && installed.app.scope.endsWith('/app/')), JSON.stringify(installed && installed.app && installed.app.scope))
    check('PWA list/precache/cacheStatus', !!(listed.some((a) => a.id === id) && before.count === 0 && cached.ok && after.count >= 2), JSON.stringify({ before, cached: cached.cached, after }))
    check('PWA sürüm denetimi ve güncelleme', !!(noUpdate.ok && !noUpdate.available && update.available && applied.ok), JSON.stringify({ noUpdate: noUpdate.available, update: update.available, applied: applied.ok }))
    check('PWA kaldırma', !afterRemove.some((a) => a.id === id), JSON.stringify(afterRemove))
    pwaServer.close()
    pwaServer = null
  }

  // İndirme, arşiv, dosya ilişkilendirme, AI, sync, telemetri ve GPU regresyonları.
  {
    smokeData = path.join(os.tmpdir(), 'opencode', `nexora-smoke-assets-${process.pid}`)
    fs.mkdirSync(smokeData, { recursive: true })
    const zip = makeZip([
      ['readme.txt', 'Nexora arşiv testi\n'],
      ['docs/info.txt', 'İç dosya\n']
    ])
    const zipPath = path.join(smokeData, 'nexora-smoke.zip')
    fs.writeFileSync(zipPath, zip)
    const started = await startFixtureServer(zip)
    fixtureServer = started.server
    const fixtureOrigin = `http://127.0.0.1:${started.port}`
    const fixturePort = started.port
    const settingsWs = await openInternal('settings', 'openSettings')
    const original = JSON.parse(await evaluate(settingsWs, `(async () => JSON.stringify(await nexora.settings.get()))()`))

    await evaluate(settingsWs, `(async () => { await nexora.settings.set('downloadsDir', ${JSON.stringify(smokeData)}); return true })()`)

    const assoc = JSON.parse(await evaluate(settingsWs, `(async () => JSON.stringify(await nexora.fileAssoc.status()))()`))
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    const cleanup = fs.readFileSync(path.join(root, 'scripts', 'uninstall-cleanup.nsh'), 'utf8')
    check('dosya ilişkilendirme opt-in ve exe güvenli',
      !!(assoc && assoc.extensions.length >= 10 && assoc.exeDefaultSafe && (!assoc.supported || assoc.registered === false)),
      JSON.stringify({ supported: assoc.supported, extensions: assoc.extensions.length, exeDefaultSafe: assoc.exeDefaultSafe }))
    check('NSIS otomatik ilişkilendirme yok, temizlik iki hive kapsıyor',
      !pkg.build.fileAssociations && cleanup.includes('HKCU') && cleanup.includes('HKLM'),
      JSON.stringify({ hasFileAssociations: !!pkg.build.fileAssociations, hkcu: cleanup.includes('HKCU'), hklm: cleanup.includes('HKLM') }))

    /* İndirme sekmesini açtıktan sonra aktif sekmeyi başka bir sayfaya
       yönlendirmek indirmeyi iptal edebilir; tamamlanana kadar aynı sayfadan yokla. */
    await evaluate(cw, `window.nexora.createTab({ url: ${JSON.stringify(fixtureOrigin + '/download.txt')} })`)
    const download = await waitFor(async () => {
      const list = JSON.parse(await evaluate(settingsWs, `(async () => JSON.stringify(await nexora.downloads.list()))()`).catch(() => '[]'))
      return list.find((item) => String(item.filename || '').startsWith('nexora-smoke') && item.state === 'completed') || null
    }, 25000)
    let downloadText = ''
    try { downloadText = fs.readFileSync(download && download.path ? download.path : '', 'utf8') } catch { /* yoksay */ }
    const allDownloads = JSON.parse(await evaluate(settingsWs, `(async () => JSON.stringify(await nexora.downloads.list()))()`).catch(() => '[]'))
    check('indirme tamamlandı ve dosya yazıldı',
      !!(download && /Nexora CDP indirme testi/.test(downloadText)),
      JSON.stringify(allDownloads.slice(0, 5).map((item) => ({ filename: item.filename, state: item.state, path: item.path, received: item.received }))))

    step('parçalı indirme sınanıyor')
    await evaluate(settingsWs, `(async () => {
      await nexora.settings.set('segmentedDownloads', true);
      await nexora.settings.set('downloadSegments', '4');
      return true;
    })()`)
    await evaluate(cw, `window.nexora.createTab({ url: ${JSON.stringify(fixtureOrigin + '/range.bin')} })`)
    const segmented = await waitFor(async () => {
      const list = JSON.parse(await evaluate(settingsWs, `(async () => JSON.stringify(await nexora.downloads.list()))()`).catch(() => '[]'))
      return list.find((item) => String(item.filename || '').startsWith('nexora-smoke-range') && item.state === 'completed') || null
    }, 30000)
    let segmentedBytes = null
    try { segmentedBytes = segmented && segmented.path ? fs.readFileSync(segmented.path) : null } catch { segmentedBytes = null }
    const segmentedOk = !!(
      segmented &&
      segmented.mode === 'segmented' &&
      segmented.sha256 === rangePayloadHash &&
      segmentedBytes &&
      segmentedBytes.equals(rangePayload) &&
      !fs.existsSync(`${segmented.path}.nexora-part`)
    )
    check('parçalı indirme Range birleştirme, SHA-256 ve geçici dosya temizliği',
      segmentedOk,
      JSON.stringify({
        filename: segmented && segmented.filename,
        mode: segmented && segmented.mode,
        hash: segmented && segmented.sha256,
        expected: rangePayloadHash,
        bytes: segmentedBytes ? segmentedBytes.length : null,
        total: rangePayload.length
      }))
    step('C++ TCP aktarımı sınanıyor')
    const tcpStatus = JSON.parse(await evaluate(settingsWs, `(async () => JSON.stringify(await nexora.downloads.tcpStatus()))()`))
    await evaluate(settingsWs, `(async () => {
      await nexora.settings.set('downloadTcpEngine', true);
      return true;
    })()`)
    await evaluate(cw, `window.nexora.createTab({ url: ${JSON.stringify(fixtureOrigin + '/tcp.bin')} })`)
    const tcpDownload = await waitFor(async () => {
      const list = JSON.parse(await evaluate(settingsWs, `(async () => JSON.stringify(await nexora.downloads.list()))()`).catch(() => '[]'))
      return list.find((item) => String(item.filename || '').startsWith('nexora-smoke-tcp') && item.state === 'completed') || null
    }, 30000)
    let tcpBytes = null
    try { tcpBytes = tcpDownload && tcpDownload.path ? fs.readFileSync(tcpDownload.path) : null } catch { tcpBytes = null }
    const tcpOk = !!(
      tcpDownload &&
      tcpDownload.mode === 'segmented' &&
      tcpDownload.transport === 'tcp' &&
      tcpDownload.sha256 === rangePayloadHash &&
      tcpBytes &&
      tcpBytes.equals(rangePayload) &&
      !fs.existsSync(`${tcpDownload.path}.nexora-part`)
    )
    check('TCP motoru düz HTTP parçalı indirmeyi tamamlıyor',
      tcpOk,
      JSON.stringify({
        backend: tcpStatus.backend,
        enabled: tcpStatus.enabled,
        filename: tcpDownload && tcpDownload.filename,
        mode: tcpDownload && tcpDownload.mode,
        transport: tcpDownload && tcpDownload.transport,
        hash: tcpDownload && tcpDownload.sha256,
        expected: rangePayloadHash,
        bytes: tcpBytes ? tcpBytes.length : null,
        total: rangePayload.length
      }))
    /* HTTPS bu motorda reddedilir; ayar kapatıldığında Chromium'a dönülür. */
    const tcpEligible = JSON.parse(await evaluate(settingsWs, `(async () => JSON.stringify({ status: await nexora.downloads.tcpStatus() }))()`))
    check('TCP motoru yalnızca http:// için etkin',
      !!(tcpEligible.status.eligibleProtocols.length === 1 && tcpEligible.status.eligibleProtocols[0] === 'http:'),
      JSON.stringify(tcpEligible.status.eligibleProtocols))
    await evaluate(settingsWs, `(async () => {
      await nexora.settings.set('downloadTcpEngine', false);
      await nexora.settings.set('segmentedDownloads', false);
      return true;
    })()`)

    step('arşiv içeriği inceleniyor')
    const info = JSON.parse(await evaluate(settingsWs, `(async () => JSON.stringify(await nexora.archives.inspect(${JSON.stringify(zipPath)})))()`))
    const read = JSON.parse(await evaluate(settingsWs, `(async () => JSON.stringify(await nexora.archives.read(${JSON.stringify(zipPath)}, 'readme.txt')))()`))
    await evaluate(cw, `window.nexora.openArchiveFile(${JSON.stringify(zipPath)})`)
    step('arşiv son açılanlar okunuyor')
    const recent = JSON.parse(await evaluate(settingsWs, `(async () => JSON.stringify(await nexora.archives.list()))()`))
    check('arşiv son açılanlar, listeleme ve okuma',
      !!(recent.some((item) => item.path === zipPath) && info.entries && info.entries.some((entry) => entry.name === 'readme.txt') && /Nexora arşiv testi/.test(String(read.text || ''))),
      JSON.stringify({ recent: recent.length, entries: info.entries && info.entries.length, text: read.text }))

    const aiWs = await openInternal('ai', 'openAI')
    const aiStatus = JSON.parse(await evaluate(aiWs, `(async () => JSON.stringify(await nexora.ai.status()))()`))
    const aiAnswer = JSON.parse(await evaluate(aiWs, `(async () => JSON.stringify(await nexora.ai.ask({ question: 'Merhaba', usePage: false })))()`))
    check('AI yerel yanıt üretiyor',
      !!(aiStatus.provider === 'local' && aiAnswer.source === 'local' && String(aiAnswer.answer || '').length > 0),
      JSON.stringify({ provider: aiStatus.provider, source: aiAnswer.source, answer: String(aiAnswer.answer || '').slice(0, 80) }))

    const syncWs = await openInternal('sync', 'openSync')
    const syncFolder = path.join(smokeData, 'sync')
    await evaluate(syncWs, `(async () => {
      await nexora.settings.set('aiKey', 'sync-secret-must-not-leak');
      await nexora.sync.configure({ enabled: true, provider: 'folder', folder: ${JSON.stringify(syncFolder)}, auto: false });
      return true;
    })()`)
    const syncRun = JSON.parse(await evaluate(syncWs, `(async () => JSON.stringify(await nexora.sync.run()))()`))
    const snapshot = JSON.parse(fs.readFileSync(path.join(syncFolder, 'nexora-sync.json'), 'utf8'))
    const leaked = ['aiKey', 'syncPass', 'translationKey', 'telemetryId', 'telemetryEndpoint', 'fileAssociations']
      .filter((key) => Object.prototype.hasOwnProperty.call(snapshot.settings || {}, key))
    check('sync klasörüne gizli/cihaz ayarı yazılmıyor',
      !!(syncRun.state === 'ok' && leaked.length === 0 && Array.isArray(snapshot.bookmarks)),
      JSON.stringify({ state: syncRun.state, leaked }))

    const scopeKeys = ['savedSessions', 'pwaApps', 'sitePermissions']
    const scopeOk = snapshot.version === 2 && scopeKeys.every((key) => key === 'sitePermissions'
      ? !!(snapshot[key] && typeof snapshot[key] === 'object' && !Array.isArray(snapshot[key]))
      : Array.isArray(snapshot[key]))
    const unsafeSessionURL = (session) => [session, ...(Array.isArray(session.windows) ? session.windows : [])]
      .some((part) => (Array.isArray(part.tabs) ? part.tabs : []).some((tab) => /^(file|javascript|data):/i.test(String((tab && tab.url) || ''))))
    const unsafeSessions = (Array.isArray(snapshot.savedSessions) ? snapshot.savedSessions : []).some(unsafeSessionURL)
    check('sync v2 kapsamı ve oturum URL güvenliği',
      !!(scopeOk && !unsafeSessions && snapshot.profile && typeof snapshot.profile === 'object'),
      JSON.stringify({
        version: snapshot.version,
        keys: scopeKeys.map((key) => [key, Array.isArray(snapshot[key]) ? snapshot[key].length : typeof snapshot[key]]),
        unsafeSessions
      }))

    const syncRepeat = JSON.parse(await evaluate(syncWs, `(async () => JSON.stringify(await nexora.sync.run()))()`))
    check('değişmemiş senkron paketinde yazma atlanıyor',
      !!(syncRepeat.state === 'ok' && syncRepeat.writeSkipped === true),
      JSON.stringify({ state: syncRepeat.state, writeSkipped: syncRepeat.writeSkipped }))

    const restore = {}
    for (const key of ['downloadsDir', 'segmentedDownloads', 'downloadSegments', 'downloadConcurrency', 'downloadSpeedLimit', 'scanDownloads', 'warnInstallers', 'aiKey', 'syncEnabled', 'syncProvider', 'syncFolder', 'syncUrl', 'syncUser', 'syncPass', 'syncAuto', 'syncInterval']) {
      restore[key] = original[key] === undefined ? '' : original[key]
    }
    await evaluate(syncWs, `(async () => {
      const patch = ${JSON.stringify(restore)};
      for (const [key, value] of Object.entries(patch)) await nexora.settings.set(key, value);
      await nexora.sync.configure({
        enabled: !!${JSON.stringify(restore.syncEnabled)},
        provider: ${JSON.stringify(restore.syncProvider || 'folder')},
        folder: ${JSON.stringify(restore.syncFolder || '')},
        auto: !!${JSON.stringify(restore.syncAuto)}
      });
      return true;
    })()`)

    const diagnosticsWs = await openInternal('diagnostics', 'openDiagnostics')
    await sleep(500)
    const diagUi = JSON.parse(await evaluate(diagnosticsWs, `JSON.stringify({ topbar: !!document.querySelector('#top .topbar'), status: (document.querySelector('#statusGrid') || {}).textContent || '' })`))
    check('tanılama sayfası hatasız render edildi',
      !!(diagUi.topbar && /Telemetri etkin/.test(diagUi.status)),
      JSON.stringify(diagUi).slice(0, 200))
    const telemetry = JSON.parse(await evaluate(diagnosticsWs, `(async () => JSON.stringify(await nexora.telemetry.status()))()`))
    const logs = JSON.parse(await evaluate(diagnosticsWs, `(async () => JSON.stringify(await nexora.telemetry.logs(10)))()`))
    check('telemetri varsayılan kapalı ve yerel günlük okunuyor',
      !!(telemetry.enabled === false && telemetry.endpointHas === false && telemetry.pending === 0 && Array.isArray(logs)),
      JSON.stringify({ enabled: telemetry.enabled, endpointHas: telemetry.endpointHas, pending: telemetry.pending, logs: logs.length }))

    const processesWs = await openInternal('processes', 'openProcesses')
    const processes = JSON.parse(await evaluate(processesWs, `(async () => JSON.stringify(await nexora.processes.list()))()`))
    const gpu = JSON.parse(await evaluate(processesWs, `(async () => JSON.stringify(await nexora.devtools.gpu()))()`))
    check('süreç sayımı ve GPU/WebGPU bilgisi',
      !!(processes.processes.length >= 1 && typeof gpu.webgpu === 'boolean' && typeof gpu.webgl === 'boolean'),
      JSON.stringify({ processes: processes.processes.length, webgpu: gpu.webgpu, webgl: gpu.webgl }))

    const sbStatus = JSON.parse(await evaluate(processesWs, `(async () => JSON.stringify(await nexora.safeBrowsing.status()))()`))
    await evaluate(await chrome(), `window.nexora.createTab({ url: 'https://malware.testing.google.test/' })`)
    const sbTarget = await waitForTarget((t) => t.type === 'page' && t.url.startsWith('nexora://blocked'))
    const sbWs = await connect(sbTarget.webSocketDebuggerUrl, (t) => t.url.startsWith('nexora://blocked'))
    await sleep(400)
    const sbUi = JSON.parse(await evaluate(sbWs, `JSON.stringify({
      title: (document.querySelector('#title') || {}).textContent || '',
      url: (document.querySelector('#url') || {}).textContent || '',
      proceed: typeof (window.nexora.safeBrowsing && window.nexora.safeBrowsing.continue)
    })`))
    check('güvenli gezinme engel sayfası',
      !!(sbStatus.enabled === true && Number(sbStatus.domains) > 0 &&
        /engellendi/i.test(sbUi.title) &&
        /malware\.testing\.google\.test/.test(sbUi.url) &&
        sbUi.proceed === 'function'),
      JSON.stringify({ enabled: sbStatus.enabled, domains: sbStatus.domains, title: sbUi.title, url: sbUi.url, proceed: sbUi.proceed }).slice(0, 300))

    /* Süreç izolasyonu ve renderer çökme kurtarma akışı: iki loopback site'si
       farklı renderer süreçlerinde çalışır; çöken sekme çökmebandına yönlendirilir,
       tekrar yükleme ile güvenli biçimde geri açılır. */
    const crashTabA = `${fixtureOrigin}/crash-a`
    const crashTabB = `http://127.0.0.2:${fixturePort}/crash-b`
    await evaluate(await chrome(), `window.nexora.createTab({ url: ${JSON.stringify(crashTabA)} })`)
    await evaluate(await chrome(), `window.nexora.createTab({ url: ${JSON.stringify(crashTabB)} })`)
    const crashTargetA = await waitForTarget((t) => t.type === 'page' && t.url === crashTabA)
    const wsCrashA = await connect(crashTargetA.webSocketDebuggerUrl)
    const crashTargetB = await waitForTarget((t) => t.type === 'page' && t.url === crashTabB)
    const wsCrashB = await connect(crashTargetB.webSocketDebuggerUrl)
    await sleep(900)
    const crashProcs = JSON.parse(await evaluate(processesWs, `(async () => JSON.stringify(await nexora.processes.list()))()`))
    const crashProcTabs = Array.isArray(crashProcs && crashProcs.tabs) ? crashProcs.tabs : []
    const crashIsolated = new Set(
      crashProcTabs
        .filter((t) => /^https?:\/\//i.test(String(t.url || '')))
        .map((t) => Number(t.pid))
        .filter((pid) => pid > 0)
    ).size
    check('sekmeler farklı site ve süreçte izole çalışıyor', () => crashIsolated > 1, JSON.stringify({ isolated: crashIsolated, tabs: crashProcTabs.length }))

    await sendCommand(wsCrashA, 'Page.crash').catch(() => {})
    const crashBlockedTarget = await waitForTarget((t) => t.type === 'page' && /^nexora:\/\/crashed\//i.test(t.url))
    const wsCrashPage = await connect(crashBlockedTarget.webSocketDebuggerUrl, (t) => /^nexora:\/\/crashed\//i.test(t.url))
    await sleep(1300)
    const crashUi = JSON.parse(await evaluate(wsCrashPage, `JSON.stringify({
      title: (document.querySelector('#title') || {}).textContent || '',
      url: (document.querySelector('#url') || {}).textContent || '',
      reason: (document.querySelector('#code') || {}).textContent || '',
      retry: !!document.querySelector('#retry'),
      home: !!document.querySelector('#home')
    })`))
    check('renderer çökmesi çökmebandına yönlendiriliyor',
      /çöktü/i.test(String(crashUi.title || '')) &&
        /127\.0\.0\.1/.test(String(crashUi.url || '')) &&
        /Neden|Çıkış/i.test(String(crashUi.reason || '')) &&
        crashUi.retry === true,
      JSON.stringify(crashUi).slice(0, 300))

    const crashAfter = JSON.parse(await evaluate(processesWs, `(async () => JSON.stringify(await nexora.processes.list()))()`))
    check('çökmüş sekme sürecin durumu listeleniyor',
      Array.isArray(crashAfter && crashAfter.tabs) && crashAfter.tabs.some((t) => /crash-a/.test(String(t.url || '')) && !!t.crashed),
      JSON.stringify(crashAfter && crashAfter.tabs).slice(0, 300))

    const crashOther = await evaluate(wsCrashB, `document.title`)
    check('çökmeyen sekme dışındaki sekmeler ayakta kalıyor', /CDP fixture/i.test(String(crashOther || '')), String(crashOther))

    await evaluate(wsCrashPage, `document.querySelector('#retry').click()`)
    const recoveredTarget = await waitForTarget((t) => t.type === 'page' && t.url === crashTabA)
    const wsRecovered = await connect(recoveredTarget.webSocketDebuggerUrl, (t) => t.url === crashTabA)
    await sleep(1600)
    const recoveredTitle = await evaluate(wsRecovered, `document.title`)
    check('çökmeyen sekme yeniden yükle ile geri açılıyor', /CDP fixture/i.test(String(recoveredTitle || '')), String(recoveredTitle))

    await evaluate(await chrome(), `(async () => { const tabs = (window.__nexoraState && window.__nexoraState.tabs) || []; for (const tab of tabs) { try { await window.nexora.closeTab(tab.id) } catch { /* yoksay */ } } })()`)

    fixtureServer.close()
    fixtureServer = null
  }

  // Web otomatik doldurma: yerel http sayfasında gerçek form doldurma.
  {
    const started = await startLoginServer()
    loginServer = started.server
    const webOrigin = `http://127.0.0.1:${started.port}`
    const pw = await openInternal('passwords', 'openPasswords')
    await evaluate(pw, `(async () => JSON.stringify(await nexora.passwords.save({ origin: ${JSON.stringify(webOrigin)}, username: 'cdp', password: 'webpass' })))()`)
    await evaluate(await chrome(), `window.nexora.createTab({ url: ${JSON.stringify(webOrigin + '/login')} })`)
    const target = await waitForTarget((t) => t.type === 'page' && t.url.startsWith(webOrigin))
    const web = await connect(target.webSocketDebuggerUrl)
    await sleep(800)
    const exposed = await evaluate(web, `typeof window.nexoraWeb`)
    const own = await evaluate(web, `(async () => JSON.stringify(await window.nexoraWeb.credentials.find(location.origin)))()`)
    const foreign = await evaluate(web, `(async () => JSON.stringify(await window.nexoraWeb.credentials.find('https://evil.example')))()`)
    await evaluate(web, `document.querySelector('#u').focus()`)
    await sleep(700)
    const filled = await evaluate(web, `JSON.stringify({ u: document.querySelector('#u').value, p: document.querySelector('#p').value })`)
    let values = {}
    try { values = JSON.parse(filled || '{}') } catch { values = {} }
    let ownRows = []
    let foreignRows = []
    try { ownRows = JSON.parse(own || '[]') } catch { ownRows = [] }
    try { foreignRows = JSON.parse(foreign || '[]') } catch { foreignRows = [] }
    check('web otomatik doldurma köprüsü http sayfasında', exposed === 'object' && ownRows.length === 1, `${exposed} / ${own}`)
    check('web otomatik doldurma origin izolasyonu', foreignRows.length === 0, foreign)
    check('web otomatik doldurma formu doldurdu', values.u === 'cdp' && values.p === 'webpass', filled)
    await evaluate(pw, `nexora.passwords.clear()`)
    loginServer.close()
    loginServer = null
  }

  // Web otomatik doldurma köprüsü yalnızca http(s) sayfalarında var.
  {
    const target = await waitForTarget((t) => t.type === 'page' && t.url.startsWith('nexora://'), 2000).catch(() => null)
    if (target) {
      const ws = await connect(target.webSocketDebuggerUrl)
      const exposed = await evaluate(ws, `typeof window.nexoraWeb`)
      check('iç sayfada web şifre köprüsü yok', exposed === 'undefined', exposed)
    }
  }

  const failed = results.filter((r) => !r.ok)
  console.log(`\nSONUÇ: ${results.length - failed.length}/${results.length} geçti`)
  writeReport(failed.length ? 'FAIL' : 'PASS', null)
  if (failed.length) process.exitCode = 1
}

main()
  .catch((err) => {
    console.error('CDP duman testi hatası:', err)
    console.error(`::error::CDP duman testi başarısız (${stepLabel}): ${err && err.message ? err.message : String(err)}`)
    writeReport('ERROR', err)
    process.exitCode = 1
  })
  .finally(async () => {
    if (loginServer) {
      try { loginServer.close() } catch { /* yoksay */ }
    }
    if (pwaServer) {
      try { pwaServer.close() } catch { /* yoksay */ }
    }
    if (fixtureServer) {
      try { fixtureServer.close() } catch { /* yoksay */ }
    }
    if (storeServer) {
      try { storeServer.close() } catch { /* yoksay */ }
    }
    if (smokeData) {
      try { fs.rmSync(smokeData, { recursive: true, force: true }) } catch { /* yoksay */ }
    }
    for (const ws of sockets) {
      try { ws.close() } catch { /* yoksay */ }
    }
    await stopApp()
  })
