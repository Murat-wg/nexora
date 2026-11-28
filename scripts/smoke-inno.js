'use strict'

/* Inno Setup kurulumu için sessiz kurulum/kaldırma duman testi.
 *
 *   npm run test:inno
 *
 * Setup dosyasını geçici klasöre /VERYSILENT ile kurar, sürümü ve kaldırıcıyı
 * doğrular, "Birlikte aç" kaydını ekleyip kaldırma sonrası temizlendiğini ve
 * kullanıcı verisinin silinmediğini kontrol eder.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')

const root = path.join(__dirname, '..')
const pkg = require(path.join(root, 'package.json'))
const setup = path.join(root, 'dist', `NexoraSetup-${pkg.version}.exe`)
const timeout = 180000

const fail = (msg) => {
  console.error('BAŞARISIZ:', msg)
  process.exit(1)
}

const sleep = (ms) =>
  spawnSync('powershell', ['-NoProfile', '-Command', `Start-Sleep -Milliseconds ${ms}`])

const REG_UNINSTALL = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
const PROG_KEY = 'HKCU\\Software\\Classes\\.png\\OpenWithProgids'
const PROG_VALUE = 'Nexora.File'
const PROGID_KEY = 'HKCU\\Software\\Classes\\Nexora.File'

function regKeyExists(key) {
  return spawnSync('reg', ['query', key], { encoding: 'utf8' }).status === 0
}

function regValue(key, name) {
  const r = spawnSync('reg', ['query', key, '/v', name], { encoding: 'utf8' })
  if (r.status !== 0) return null
  const m = new RegExp(`${name}\\s+REG_\\w+\\s+(.+)`).exec(r.stdout || '')
  return m ? m[1].trim() : null
}

function regHasValue(key, name) {
  return spawnSync('reg', ['query', key, '/v', name], { encoding: 'utf8' }).status === 0
}

function waitUntil(check, attempts = 40) {
  for (let i = 0; i < attempts; i++) {
    if (check()) return true
    sleep(500)
  }
  return false
}

function regAdd(key, name, data) {
  const r = spawnSync('reg', ['add', key, '/v', name, '/d', data, '/f'], {
    encoding: 'utf8'
  })
  if (r.status !== 0) fail(`reg add başarısız: ${key}\\${name}`)
}

function findInnoUninstallKey() {
  for (const hive of ['HKCU', 'HKLM']) {
    const r = spawnSync('reg', ['query', `${hive}\\${REG_UNINSTALL}`, '/s', '/f', '_is1', '/k'], {
      encoding: 'utf8'
    })
    if (r.status !== 0) continue
    for (const line of (r.stdout || '').split(/\r?\n/)) {
      const m = new RegExp(
        `^(${hive === 'HKCU' ? 'HKEY_CURRENT_USER' : 'HKEY_LOCAL_MACHINE'}\\\\Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Uninstall\\\\[^\\s]+)`
      ).exec(line.trim())
      if (!m) continue
      const name = regValue(m[1], 'DisplayName')
      const uninstall = regValue(m[1], 'UninstallString')
      if (name && name.includes('Nexora') && uninstall && uninstall.includes('unins000.exe')) {
        return m[1]
      }
    }
  }
  return null
}

if (!fs.existsSync(setup)) {
  fail(`Setup dosyası yok: ${setup}\nÖnce "npm run dist:inno" çalıştırın.`)
}

const existing = findInnoUninstallKey()
if (existing) {
  fail('Nexora Inno kurulumu zaten mevcut: ' + existing + '\nÖnce uygulamayı kaldırın.')
}

const target = path.join(os.tmpdir(), `nexora-inno-smoke-${process.pid}`)
const fakeAppData = path.join(target, 'appdata')
const marker = path.join(fakeAppData, 'Nexora', 'smoke-marker.json')
if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true })
fs.mkdirSync(path.dirname(marker), { recursive: true })
fs.writeFileSync(marker, '{"smoke":true}', 'utf8')

console.log('Kurulum :', setup)
console.log('Hedef   :', target)
console.log('')

const t0 = Date.now()
const install = spawnSync(
  setup,
  ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR=${target}`],
  { timeout, encoding: 'utf8', env: { ...process.env, APPDATA: fakeAppData } }
)
const seconds = ((Date.now() - t0) / 1000).toFixed(1)

if (install.error && install.error.code === 'ETIMEDOUT') {
  fail(`Kurulum ${timeout / 1000} sn içinde bitmedi (asılı kaldı).`)
}
if (install.status !== 0) {
  const hex = install.status < 0 ? ' (0x' + (install.status >>> 0).toString(16) + ')' : ''
  fail(`Kurulum çöktü veya hata verdi: çıkış ${install.status}${hex}, ${seconds} sn.`)
}

const appExe = path.join(target, 'Nexora.exe')
const uninstaller = path.join(target, 'unins000.exe')
if (!fs.existsSync(appExe)) fail(`Kurulum tamamlandı ama ${appExe} yok.`)
if (!fs.existsSync(uninstaller)) fail('Kaldırıcı bulunamadı: ' + uninstaller)

const ver = spawnSync(
  'powershell',
  ['-NoProfile', '-Command', `(Get-Item '${appExe}').VersionInfo.FileVersion`],
  { encoding: 'utf8' }
)
const version = (ver.stdout || '').trim()
if (version && version !== pkg.version) {
  fail(`Sürüm uyuşmuyor: dosya ${version}, paket ${pkg.version}`)
}

const installedKey = findInnoUninstallKey()
if (!installedKey) fail('Kurulum sonrası Inno kaldırma kaydı bulunamadı.')
console.log(`Kurulum tamam (${seconds} sn). Sürüm: ${version || 'okunamadı'}`)
console.log('Kaldırma kaydı:', installedKey)

// Kaldırma öncesi "Birlikte aç" kaydını simüle et.
regAdd(PROG_KEY, PROG_VALUE, '')
regAdd(PROGID_KEY, 'Smoke', '1')
if (!regKeyExists(PROG_KEY)) fail('Test kaydı oluşturulamadı: ' + PROG_KEY)

const un = spawnSync(uninstaller, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'], {
  timeout,
  encoding: 'utf8',
  env: { ...process.env, APPDATA: fakeAppData }
})
if (un.status !== 0) fail(`Sessiz kaldırma başarısız: çıkış ${un.status}.`)

// Inno kaldırıcısı kendini geçici dizine kopyalayıp arka planda bitirir;
// spawnSync ilk sürecin çıkışını döndürdüğü için temizliği yoklayarak bekliyoruz.
function cleanupTestArtifacts() {
  spawnSync('reg', ['delete', PROG_KEY, '/v', PROG_VALUE, '/f'], { encoding: 'utf8' })
  spawnSync('reg', ['delete', PROGID_KEY, '/f'], { encoding: 'utf8' })
  const key = findInnoUninstallKey()
  if (key) spawnSync('reg', ['delete', key, '/f'], { encoding: 'utf8' })
  if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true })
}

function checkWithCleanup(message, predicate) {
  if (waitUntil(predicate)) return
  cleanupTestArtifacts()
  fail(message)
}

checkWithCleanup('Kaldırma sonrası uygulama dosyası hâlâ duruyor.', () => !fs.existsSync(appExe))
checkWithCleanup('Kaldırma sonrası OpenWithProgids değeri kaldı: ' + PROG_KEY, () => !regHasValue(PROG_KEY, PROG_VALUE))
checkWithCleanup('Kaldırma sonrası Nexora.File sınıf anahtarı kaldı.', () => !regKeyExists(PROGID_KEY))
checkWithCleanup('Kaldırma kaydı hâlâ duruyor.', () => !findInnoUninstallKey())
if (!fs.existsSync(marker)) {
  cleanupTestArtifacts()
  fail('Kaldırma kullanıcı verisini sildi (beklenmedi).')
}

cleanupTestArtifacts()
console.log('Kaldırma tamam; kayıt temizliği ve kullanıcı verisi doğrulandı.')
console.log('')
console.log('PASS — Inno Setup sessiz kurulum/kaldırma ve temizlik çalışıyor.')
