'use strict'

/* İmzalı derleme: certs/dev-cert.json varsa CSC_LINK / CSC_KEY_PASSWORD
   ortam değişkenlerini doldurup electron-builder'ı çalıştırır.
   Dışarıdan verilen CSC_LINK her zaman önceliklidir.

   NEXORA_UPDATE_URL tanımlıysa gerçek HTTPS adresi doğrulanır ve sürüm
   bildirimi için geçici bir electron-builder yapılandırması üretilir.
   Tanımlı değilse package.json içindeki placeholder uyarıyla kullanılır.

   Kullanım:
     node scripts/signed-build.js                # NSIS + portable, imzalı
     node scripts/signed-build.js --dir          # yalnızca klasör çıktısı
*/

const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const root = path.join(__dirname, '..')
const metaPath = path.join(root, 'certs', 'dev-cert.json')
const packagePath = path.join(root, 'package.json')
const bin = path.join(
  root,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder'
)

const args = ['--win', '--publish', 'never']
if (process.argv.includes('--dir')) args.push('--dir')

const env = { ...process.env }

if (!env.CSC_LINK) {
  if (!fs.existsSync(metaPath)) {
    console.error('İmzalama sertifikası bulunamadı.')
    console.error('  Yerel test için : npm run cert:dev')
    console.error('  Gerçek sertifika: $env:CSC_LINK = "C:\\sertifika.pfx"')
    process.exit(1)
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'))
  env.CSC_LINK = path.join(root, meta.pfx)
  env.CSC_KEY_PASSWORD = meta.password
  console.log('[imza] yerel test sertifikası kullanılıyor:', meta.subject)
} else {
  console.log('[imza] CSC_LINK ortam değişkeni kullanılıyor')
}

let configPath = null

if (env.NEXORA_UPDATE_URL) {
  const raw = env.NEXORA_UPDATE_URL.trim()
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    console.error('[güncelleme] NEXORA_UPDATE_URL geçerli bir URL değil:', raw)
    process.exit(1)
  }
  if (parsed.protocol !== 'https:') {
    console.error('[güncelleme] NEXORA_UPDATE_URL yalnızca https:// olabilir:', raw)
    process.exit(1)
  }
  const host = parsed.hostname.toLowerCase()
  if (host === 'example' || host.endsWith('.example')) {
    console.error('[güncelleme] NEXORA_UPDATE_URL placeholder (.example) olamaz:', raw)
    console.error('  Gerçek bir HTTPS güncelleme sunucusu adresi verin.')
    process.exit(1)
  }
  if (parsed.username || parsed.password) {
    console.error('[güncelleme] NEXORA_UPDATE_URL kullanıcı bilgisi içeremez.')
    process.exit(1)
  }

  const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'))
  const build = JSON.parse(JSON.stringify(pkg.build || {}))
  const publish = Array.isArray(build.publish)
    ? build.publish.filter(Boolean)
    : [build.publish].filter(Boolean)
  if (!publish.length) publish.push({ provider: 'generic' })
  publish[0] = { ...publish[0], provider: 'generic', url: raw.replace(/\/+$/, '') }
  build.publish = publish

  configPath = path.join(root, `.signed-build-${process.pid}.json`)
  fs.writeFileSync(configPath, JSON.stringify(build, null, 2), 'utf8')
  args.push('-c', configPath)
  console.log('[güncelleme] HTTPS feed kullanılıyor:', publish[0].url)
} else {
  console.warn(
    '[güncelleme] UYARI: NEXORA_UPDATE_URL tanımlı değil; ' +
    'package.json içindeki placeholder URL kullanılacak.'
  )
  console.warn('  Yayın için: $env:NEXORA_UPDATE_URL = "https://sunucu/win"')
}

if (!fs.existsSync(bin)) {
  console.error('electron-builder bulunamadı. Önce `npm install` çalıştırın.')
  process.exit(1)
}

let status = 1
try {
  const run = spawnSync(bin, args, { cwd: root, env, stdio: 'inherit', shell: true })
  status = run.status === null ? 1 : run.status
} catch (err) {
  console.error('electron-builder başlatılamadı:', err.message)
} finally {
  if (configPath && fs.existsSync(configPath)) {
    try {
      fs.unlinkSync(configPath)
    } catch {
      /* yoksay */
    }
  }
}

process.exit(status)
