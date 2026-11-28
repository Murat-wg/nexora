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
     node scripts/signed-build.js --no-sign      # sertifika aramadan derle
*/

const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')
const { applyFeedOverride, cleanup } = require('./feed-config')

const root = path.join(__dirname, '..')
const metaPath = path.join(root, 'certs', 'dev-cert.json')
const bin = path.join(
  root,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder'
)

const args = ['--win', '--publish', 'never']
if (process.argv.includes('--dir')) args.push('--dir')

const env = { ...process.env }
const noSign = process.argv.includes('--no-sign')

if (noSign) {
  delete env.CSC_LINK
  delete env.CSC_KEY_PASSWORD
  env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'
  console.log('[imza] --no-sign: imzalama devre dışı')
} else if (!env.CSC_LINK) {
  if (!fs.existsSync(metaPath)) {
    console.error('İmzalama sertifikası bulunamadı.')
    console.error('  Yerel test için : npm run cert:dev')
    console.error('  Gerçek sertifika: $env:CSC_LINK = "C:\\sertifika.pfx"')
    console.error('  İmzasız derleme  : npm run dist  veya --no-sign')
    process.exit(1)
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'))
  env.CSC_LINK = path.join(root, meta.pfx)
  env.CSC_KEY_PASSWORD = meta.password
  console.log('[imza] yerel test sertifikası kullanılıyor:', meta.subject)
} else {
  console.log('[imza] CSC_LINK ortam değişkeni kullanılıyor')
}

const feedConfig = applyFeedOverride({ root, args, env })

if (!fs.existsSync(bin)) {
  console.error('electron-builder bulunamadı. Önce `npm install` çalıştırın.')
  cleanup(feedConfig)
  process.exit(1)
}

let status = 1
try {
  const run = spawnSync(bin, args, { cwd: root, env, stdio: 'inherit', shell: true })
  status = run.status === null ? 1 : run.status
} catch (err) {
  console.error('electron-builder başlatılamadı:', err.message)
} finally {
  cleanup(feedConfig)
}

process.exit(status)
