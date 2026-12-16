'use strict'

/* Üretilen çıktının Authenticode imzasını doğrular.

   Kullanım:
     node scripts/verify-signature.js                  # imza mevcut ve bütünlük sağlam
     node scripts/verify-signature.js --require-valid  # zincir de güvenilir olmalı (yayın)
     node scripts/verify-signature.js --json           # sonuç JSON olarak stdout'a (signed-build.js)

   Kontrol edilenler:
     dist/win-unpacked/Nexora.exe        (her zaman, yoksa hata)
     dist/Nexora Setup <sürüm>.exe       (varsa; --require-valid ile zorunlu)
     dist/Nexora <sürüm>.exe             (portable, varsa)

   `NotSigned` (imza yok) ve `HashMismatch` (bozulmuş) hata sayılır. Kendinden
   imzalı test sertifikasında durum `UnknownError`/`NotTrusted` olabilir; bu,
   imzanın dosyada bulunduğu ve bütünlüğün sağlam olduğu anlamına gelir ve
   normal modda yeterlidir. `--require-valid` ile ayrıca zincirin `Valid`
   olması gerekir (ticari sertifika + güvenilir kök).

   `--json` modunda insan-okur satırları stderr'a, makine-okur sonuç
   (`{ok, checked, files:[{label, status, subject}]}`) stdout'a yazılır.
*/

const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const root = path.join(__dirname, '..')
const requireValid = process.argv.includes('--require-valid')
const jsonMode = process.argv.includes('--json')
const BAD_STATUS = new Set(['NotSigned', 'HashMismatch'])

function log(line) {
  /* JSON modunda stdout yalnızca makine-okur çıktıya ayrılır. */
  if (jsonMode) console.error(line)
  else console.log(line)
}

function failLine(line) {
  if (jsonMode) console.error(line)
  else console.error(line)
}

if (process.platform !== 'win32') {
  console.error('İmza doğrulama yalnızca Windows üzerinde çalışır.')
  process.exit(1)
}

/* Windows PowerShell, çağıran süreçten PowerShell 7 `PSModulePath` değerini
   miras alırsa `Microsoft.PowerShell.Security` modülünü yükleyemez ve
   Get-AuthenticodeSignature boş döner. 5.1 modül dizini başa alınır. */
function psEnv() {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const own = path.join(systemRoot, 'system32', 'WindowsPowerShell', 'v1.0', 'Modules')
  const inherited = process.env.PSModulePath ? process.env.PSModulePath.split(';') : []
  const merged = [own, ...inherited.filter((dir) => dir && path.resolve(dir) !== path.resolve(own))]
  return { ...process.env, PSModulePath: merged.join(';') }
}

function signatureInfo(file) {
  const script =
    `$s = Get-AuthenticodeSignature -LiteralPath '${file.replace(/'/g, "''")}'; ` +
    '"$($s.Status)|$($s.SignerCertificate.Subject)"'
  const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    env: psEnv()
  })
  const stdout = String(run.stdout || '').trim()
  if (run.status !== 0) {
    return { error: String(run.stderr || stdout || 'powershell hatası').trim() }
  }
  const [status, subject] = stdout.split('|')
  if (!status) {
    return { error: String(run.stderr || 'imza durumu okunamadı').trim() }
  }
  return { status, subject: subject || '' }
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const version = pkg.version
const targets = [
  { file: path.join(root, 'dist', 'win-unpacked', 'Nexora.exe'), label: 'uygulama', required: true },
  { file: path.join(root, 'dist', `Nexora Setup ${version}.exe`), label: 'NSIS kurulumu', required: requireValid },
  { file: path.join(root, 'dist', `Nexora ${version}.exe`), label: 'portable', required: false }
]

let failed = 0
let checked = 0
const results = []

for (const target of targets) {
  const relative = path.relative(root, target.file)
  if (!fs.existsSync(target.file)) {
    results.push({ label: target.label, file: relative, status: 'missing' })
    if (target.required) {
      failLine(`FAIL ${target.label} yok: ${relative}`)
      failed += 1
    } else {
      log(`atla ${target.label} (üretilmemiş): ${relative}`)
    }
    continue
  }
  const info = signatureInfo(target.file)
  checked += 1
  results.push({
    label: target.label,
    file: relative,
    status: info.error ? 'error' : info.status,
    subject: info.subject || '',
    error: info.error || undefined
  })
  if (info.error) {
    failLine(`FAIL ${target.label} imzası okunamadı: ${info.error}`)
    failed += 1
    continue
  }
  const ok = !BAD_STATUS.has(info.status) && (!requireValid || info.status === 'Valid')
  log(`${ok ? 'ok  ' : 'FAIL'} ${target.label}: ${info.status} — ${relative}`)
  if (info.subject) log(`     imzalayan: ${info.subject}`)
  if (!ok) failed += 1
}

if (!checked && !failed) {
  failLine('FAIL doğrulanacak çıktı yok; önce `npm run dist:signed` çalıştırın.')
  failed = 1
}

if (jsonMode) {
  console.log(JSON.stringify({ ok: failed === 0, checked, files: results }))
}

if (failed) {
  failLine(`\nİmza doğrulaması başarısız: ${failed} dosya`)
  process.exit(1)
}
log(`\nİmza doğrulaması geçti${requireValid ? ' (zincir güvenilir)' : ''}: ${checked} dosya`)
