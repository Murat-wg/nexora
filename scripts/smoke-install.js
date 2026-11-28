'use strict'

/* Sessiz kurulum duman testi.
   Setup dosyasını geçici bir klasöre /S ile kurar, dosyaları doğrular,
   ardından sessiz kaldırıcıyı çalıştırıp temizliği kontrol eder.

   Kullanım:
     npm run dist:smoke

   Kurulum /D ile geçici klasöre yapıldığı için gerçek kurulum klasörüne
   dokunmaz. Gerçek bir kurulum varsa, kaldırıcı kaydını ezmemek için betik
   çalışmayı reddeder.
*/

const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')

const root = path.join(__dirname, '..')
const pkg = require(path.join(root, 'package.json'))
const setup = path.join(root, 'dist', `Nexora Setup ${pkg.version}.exe`)
const timeout = 180000

const fail = (msg) => {
  console.error('BAŞARISIZ:', msg)
  process.exit(1)
}

const sleep = (ms) =>
  spawnSync('powershell', ['-NoProfile', '-Command', `Start-Sleep -Milliseconds ${ms}`])

if (!fs.existsSync(setup)) {
  fail(`Setup dosyası yok: ${setup}\nÖnce "npm run dist" çalıştırın.`)
}

/* Kaldırma kaydını ada göre bul: GUID'e bağlı kalmayalım. */
function findUninstallKey() {
  const hives = [
    ['HKCU', 'HKEY_CURRENT_USER'],
    ['HKLM', 'HKEY_LOCAL_MACHINE']
  ]
  for (const [hive, longHive] of hives) {
    const r = spawnSync(
      'reg',
      ['query', `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall`, '/s', '/f', 'Nexora', '/d'],
      { encoding: 'utf8' }
    )
    if (r.status !== 0) continue
    for (const line of r.stdout.split(/\r?\n/)) {
      const pattern = new RegExp(`^(${longHive}\\\\Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Uninstall\\\\[^\\s]+)`)
      const key = pattern.exec(line.trim())
      if (!key) continue
      const q = spawnSync('reg', ['query', key[1], '/v', 'InstallLocation'], { encoding: 'utf8' })
      const loc = /InstallLocation\s+REG_\w+\s+(.+)/.exec(q.stdout || '')
      if (loc) return { key: key[1], dir: loc[1].trim(), hive }
    }
  }
  return null
}

const existing = findUninstallKey()
if (existing) {
  fail(
    'Nexora bu makinede kurulu görünüyor: ' +
      existing.dir +
      '\nDuman testi kaldırıcı kaydını ezer; önce uygulamayı kaldırın.'
  )
}

const target = path.join(os.tmpdir(), `nexora-smoke-${process.pid}`)
if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true })

console.log('Kurulum :', setup)
console.log('Hedef   :', target)
console.log('')

const t0 = Date.now()
const install = spawnSync(setup, ['/S', `/D=${target}`], { timeout, encoding: 'utf8' })
const seconds = ((Date.now() - t0) / 1000).toFixed(1)

if (install.error && install.error.code === 'ETIMEDOUT') {
  fail(`Kurulum ${timeout / 1000} sn içinde bitmedi (asılı kaldı).`)
}
if (install.status !== 0) {
  const hex = install.status < 0 ? ' (0x' + (install.status >>> 0).toString(16) + ')' : ''
  fail(`Kurulum çöktü veya hata verdi: çıkış ${install.status}${hex}, ${seconds} sn.`)
}

const appExe = path.join(target, 'Nexora.exe')
if (!fs.existsSync(appExe)) {
  fail(
    `Kurulum çıkış kodu 0 ama ${appExe} yok.\n` +
      'Bu, sessiz kurulumun başka bir kurulum örneği yüzünden sessizce iptal edildiğini gösterir.'
  )
}

const ver = spawnSync(
  'powershell',
  ['-NoProfile', '-Command', `(Get-Item '${appExe}').VersionInfo.FileVersion`],
  { encoding: 'utf8' }
)
const version = (ver.stdout || '').trim()
if (version && version !== pkg.version) {
  fail(`Sürüm uyuşmuyor: dosya ${version}, paket ${pkg.version}`)
}
console.log(`Kurulum tamam (${seconds} sn). Sürüm: ${version || 'okunamadı'}`)

const uninstaller = path.join(target, 'Uninstall Nexora.exe')
if (!fs.existsSync(uninstaller)) fail('Kaldırıcı bulunamadı: ' + uninstaller)

const un = spawnSync(uninstaller, ['/S'], { timeout, encoding: 'utf8' })
if (un.status !== 0) fail(`Sessiz kaldırma başarısız: çıkış ${un.status}.`)

let removed = false
for (let i = 0; i < 20; i++) {
  if (!fs.existsSync(appExe)) {
    removed = true
    break
  }
  sleep(500)
}
if (!removed) fail('Kaldırma sonrası uygulama dosyası hâlâ duruyor.')

// Kaldırıcı kendini geçici dizine kopyaladığı için kısa süre dosya kilidi kalabilir.
let tempRemoved = false
for (let i = 0; i < 20 && fs.existsSync(target); i++) {
  try {
    fs.rmSync(target, { recursive: true, force: true })
    tempRemoved = true
    break
  } catch {
    sleep(500)
  }
}
if (!tempRemoved && fs.existsSync(target)) {
  console.warn('Uyarı: geçici klasör hemen silinemedi:', target)
}
const leftover = findUninstallKey()
if (leftover) {
  spawnSync('reg', ['delete', leftover.key, '/f'], { encoding: 'utf8' })
}

console.log('Kaldırma tamam.')
console.log('')
console.log('PASS — sessiz kurulum ve sessiz kaldırma çalışıyor.')
