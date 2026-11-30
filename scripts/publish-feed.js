'use strict'

/* `generic` güncelleme akışına dosya yükler.
   electron-builder'ın generic sağlayıcısı yükleme yapmaz; bu betik feed/
   içeriğini HTTP PUT (WebDAV / nginx dav / kendi alıcınız) ile gönderir,
   ardından latest.yml'i geri indirip doğrular.

   Kullanım:
     npm run feed:publish
     npm run feed:publish -- --url=https://guncelleme.sirket.com/nexora/win
     npm run feed:publish -- --dir=feed --token=...

   Ortam değişkenleri:
     NEXORA_PUBLISH_URL    hedef taban adres (NEXORA_UPDATE_URL de kabul edilir)
     NEXORA_PUBLISH_TOKEN  Bearer yetkilendirme anahtarı (isteğe bağlı)
*/

const fs = require('fs')
const path = require('path')
const http = require('http')
const https = require('https')
const crypto = require('crypto')
const { isPlaceholderHost } = require('../src/main/feed-url')

const root = path.join(__dirname, '..')
const argv = process.argv.slice(2)
const getArg = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='))
  return hit ? hit.split('=').slice(1).join('=') : fallback
}

const dir = path.resolve(root, getArg('dir', 'feed'))
const base = String(
  getArg('url', process.env.NEXORA_PUBLISH_URL || process.env.NEXORA_UPDATE_URL || '')
).replace(/\/+$/, '')
const token = getArg('token', process.env.NEXORA_PUBLISH_TOKEN || '')

if (!base) {
  console.error('Yayın adresi tanımlı değil.')
  console.error('  npm run feed:publish -- --url=https://guncelleme.sirket.com/nexora/win')
  console.error('  veya $env:NEXORA_PUBLISH_URL = "https://..."')
  process.exit(1)
}

let target
try {
  target = new URL(base)
} catch {
  console.error('Geçersiz adres:', base)
  process.exit(1)
}

if (isPlaceholderHost(target.hostname)) {
  console.error('Adres hâlâ yer tutucu (.example/.ornek):', base)
  console.error('package.json → build.publish.url veya --url ile gerçek adresi verin.')
  process.exit(1)
}

if (!fs.existsSync(path.join(dir, 'latest.yml'))) {
  console.error('latest.yml bulunamadı:', dir)
  console.error('Önce `npm run dist` ve `npm run feed:prepare` çalıştırın.')
  process.exit(1)
}

const MIME = {
  '.yml': 'text/yaml; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.exe': 'application/octet-stream',
  '.blockmap': 'application/octet-stream'
}

const files = fs
  .readdirSync(dir)
  .filter((name) => {
    const full = path.join(dir, name)
    if (!fs.statSync(full).isFile()) return false
    return name === 'latest.yml' || name.endsWith('.exe') || name.endsWith('.blockmap')
  })
  .sort((a, b) => {
    if (a === 'latest.yml') return 1
    if (b === 'latest.yml') return -1
    return a.localeCompare(b)
  })

if (!files.length) {
  console.error('Yüklenecek dosya yok:', dir)
  process.exit(1)
}

const sha256 = (file) => {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(file))
  return hash.digest('hex')
}

function uploadFile(name) {
  const full = path.join(dir, name)
  const size = fs.statSync(full).size
  const url = base + '/' + encodeURIComponent(name)
  const headers = {
    'Content-Type': MIME[path.extname(name).toLowerCase()] || 'application/octet-stream',
    'Content-Length': size,
    'X-Nexora-File': name
  }
  if (token) headers.Authorization = 'Bearer ' + token

  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const lib = u.protocol === 'https:' ? https : http
    const req = lib.request(u, { method: 'PUT', headers, timeout: 180000 }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve()
        reject(new Error(`HTTP ${res.statusCode}: ${body.slice(0, 200)}`))
      })
    })
    req.on('timeout', () => req.destroy(new Error('zaman aşımı (180 sn)')))
    req.on('error', reject)

    let sent = 0
    let lastPct = -10
    const stream = fs.createReadStream(full)
    stream.on('data', (chunk) => {
      sent += chunk.length
      const pct = Math.floor((sent / size) * 100)
      if (pct >= lastPct + 10) {
        lastPct = pct
        process.stdout.write(`\r    %${Math.min(100, pct)}   `)
      }
    })
    stream.on('error', reject)
    stream.pipe(req)
  })
}

async function fetchBuffer(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const lib = u.protocol === 'https:' ? https : http
    const headers = token ? { Authorization: 'Bearer ' + token } : {}
    const req = lib.get(u, { headers, timeout: 30000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume()
        return reject(new Error('HTTP ' + res.statusCode))
      }
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve(Buffer.concat(chunks)))
    })
    req.on('timeout', () => req.destroy(new Error('zaman aşımı')))
    req.on('error', reject)
  })
}

async function withRetry(fn, label) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await fn()
    } catch (err) {
      if (attempt === 3) throw err
      console.log(`\n    ${label} başarısız (${err.message}) — yeniden deneme ${attempt}/3`)
      await new Promise((r) => setTimeout(r, 800 * attempt))
    }
  }
}

async function main() {
  console.log('Yayın adresi:', base)
  console.log('Kaynak      :', dir)
  console.log('Yetki       :', token ? 'Bearer ***' : 'yok')
  console.log('')

  for (const name of files) {
    const size = fs.statSync(path.join(dir, name)).size
    console.log(`  ${name} (${(size / 1048576).toFixed(1)} MB)`)
    await withRetry(() => uploadFile(name), name)
    console.log(`\r    tamam (${size} bayt)`)
  }

  console.log('')
  console.log('Doğrulanıyor: latest.yml geri indiriliyor…')
  const remote = await withRetry(() => fetchBuffer(base + '/latest.yml'), 'latest.yml')
  const local = fs.readFileSync(path.join(dir, 'latest.yml'))

  if (Buffer.compare(remote, local) !== 0) {
    const remoteVersion = /^version:\s*(.+)$/m.exec(remote.toString('utf8').replace(/^\uFEFF/, ''))
    console.error('UYARI: sunucudaki latest.yml yerelle birebir aynı değil.')
    if (remoteVersion) console.error('  Sunucu sürümü:', remoteVersion[1].trim())
    console.error('  Önbellek / CDN veya farklı bir dizine yükleme olabilir.')
    process.exitCode = 2
    return
  }

  const version = /^version:\s*(.+)$/m.exec(local.toString('utf8').replace(/^\uFEFF/, ''))
  console.log('Doğrulandı. Yayın sürümü:', version ? version[1].trim() : 'bilinmiyor')

  const remoteExe = files.find((f) => f.endsWith('.exe'))
  if (remoteExe) {
    const remoteHash = crypto
      .createHash('sha256')
      .update(await withRetry(() => fetchBuffer(base + '/' + encodeURIComponent(remoteExe)), remoteExe))
      .digest('hex')
    const localHash = sha256(path.join(dir, remoteExe))
    console.log(remoteHash === localHash ? `Kurulum dosyası doğrulandı: ${remoteExe}` : 'UYARI: kurulum dosyası farklı')
    if (remoteHash !== localHash) process.exitCode = 2
  }
}

main().catch((err) => {
  console.error('')
  console.error('Yükleme başarısız:', err.message)
  process.exit(1)
})
