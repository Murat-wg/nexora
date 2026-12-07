'use strict'

/* İmzalı derleme girişi: sertifikayı hazırlar, `build.js`'e devreder ve
   üretilen çıktının Authenticode imzasını doğrular.

   - `certs/dev-cert.json` (yerel test) veya CSC_LINK / CSC_KEY_PASSWORD
     ortam değişkenleri kullanılır; dışarıdan verilen CSC_LINK önceliklidir.
   - Derlemenin tek sahibi `build.js`'tir: native TCP eklentisi,
     `app-update.yml` üretimi ve feed doğrulaması orada yapılır. Böylece
     `dist` ile `dist:signed` arasında çıktı sözleşmesi farkı kalmaz.
   - Derleme sonrası `verify-signature.js --json` çalışır. İmza yoksa
     (NotSigned) veya bütünlük bozuksa (HashMismatch) hata koduyla çıkılır.
   - İmza zinciri `Valid` değilse (yerel test sertifikası Root deposunda
     değilse) `app-update.yml` içindeki `publisherName` kaldırılır; böylece
     electron-updater test derlemesinde güncellemeleri haksız yere reddetmez.
     Zincir `Valid` olduğunda alan korunur ve üretim kapısı (zincir + yayıncı
     eşleşmesi) aynen çalışır.

   Kullanım:
     node scripts/signed-build.js                # NSIS + portable, imzalı
     node scripts/signed-build.js --dir          # yalnızca klasör çıktısı
     node scripts/signed-build.js --no-sign      # sertifika aramadan derle
*/

const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const root = path.join(__dirname, '..')
const metaPath = path.join(root, 'certs', 'dev-cert.json')
const verifyScript = path.join(__dirname, 'verify-signature.js')
const updateYml = path.join(root, 'dist', 'win-unpacked', 'resources', 'app-update.yml')

const noSign = process.argv.includes('--no-sign')
const env = { ...process.env }
const buildArgs = ['--win', '--publish', 'never']
if (process.argv.includes('--dir')) buildArgs.push('--dir')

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

/* Derlemenin tek sahibi build.js: native TCP, app-update.yml ve feed. */
const build = spawnSync(process.execPath, [path.join(__dirname, 'build.js'), ...buildArgs], {
  cwd: root,
  env,
  stdio: 'inherit'
})
if (build.status !== 0) {
  process.exit(build.status == null ? 1 : build.status)
}

if (noSign) {
  console.log('[imza] --no-sign: imza doğrulaması atlandı')
  process.exit(0)
}

/* İmza doğrula. NotSigned/HashMismatch ölümcüldür. */
const verify = spawnSync(process.execPath, [verifyScript, '--json'], {
  cwd: root,
  env,
  encoding: 'utf8'
})
if (verify.stderr) process.stderr.write(verify.stderr)
const raw = String(verify.stdout || '').trim()
let report = null
try {
  report = JSON.parse(raw.split('\n').filter(Boolean).pop())
} catch {
  report = null
}

if (!report) {
  console.error('[imza] doğrulama çıktısı okunamadı; ham çıktı:')
  if (raw) console.error(raw)
  process.exit(1)
}

if (!report.ok) {
  console.error('[imza] doğrulama başarısız: çıktı imzasız veya bozuk.')
  process.exit(1)
}

/* Zincir güvenilir değilse electron-updater kapısını test derlemesinde aç. */
const checked = (report.files || []).filter((f) => f.status && f.status !== 'missing')
const trusted = checked.length > 0 && checked.every((f) => f.status === 'Valid')
const stripped = reconcilePublisher(trusted)
if (!trusted) {
  console.warn('[imza] zincir güvenilir değil (yerel test sertifikası).')
  if (stripped) {
    console.warn('[imza] app-update.yml içindeki publisherName kaldırıldı (test derlemesi).')
  }
} else {
  console.log('[imza] zincir güvenilir; publisherName korunuyor.')
}

process.exit(0)

function reconcilePublisher(trusted) {
  if (trusted) return false
  try {
    if (!fs.existsSync(updateYml)) return false
    const text = fs.readFileSync(updateYml, 'utf8')
    if (!/^\s*publisherName\s*:/m.test(text)) return false
    const cleaned = text
      .split(/\r?\n/)
      .filter((line) => !/^\s*publisherName\s*:/.test(line))
      .join('\n')
    fs.writeFileSync(updateYml, cleaned, 'utf8')
    return true
  } catch (err) {
    console.warn('[imza] app-update.yml güncellenemedi:', err.message)
    return false
  }
}
