'use strict'

/* Inno Setup ile Windows setup.exe üretir.
 *
 * Kullanım:
 *   npm run dist:inno                 # gerekirse dist:dir + Inno derlemesi
 *   $env:INNO_SETUP_ISCC = "..."      # ISCC.exe yolunu elle belirtmek için
 *
 * NSIS çıktısı ve electron-updater feed'i değiştirilmez; bu betik yalnızca
 * ek bir kurulum dosyası (NexoraSetup-<sürüm>.exe) üretir.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')

const root = path.join(__dirname, '..')
const pkg = require(path.join(root, 'package.json'))
const dist = path.join(root, 'dist')
const sourceDir = path.join(dist, 'win-unpacked')
const iss = path.join(__dirname, 'nexora-inno.iss')
const outputBase = `NexoraSetup-${pkg.version}`
const output = path.join(dist, `${outputBase}.exe`)

const fail = (msg) => {
  console.error('BAŞARISIZ:', msg)
  process.exit(1)
}

function candidates() {
  const list = []
  if (process.env.INNO_SETUP_ISCC) list.push(process.env.INNO_SETUP_ISCC)
  for (const pf of [
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    process.env.ProgramFiles || 'C:\\Program Files',
    path.join(os.homedir(), 'AppData', 'Local', 'Programs'),
    'C:\\Inno Setup 7',
    'C:\\Inno Setup 6'
  ]) {
    for (const dir of ['Inno Setup 7', 'Inno Setup 6', 'Inno Setup 5']) {
      list.push(path.join(pf, dir, 'ISCC.exe'))
    }
  }
  return list
}

function findISCC() {
  const paths = candidates().filter(Boolean)
  const found = paths.find((p) => fs.existsSync(p))
  if (found) return found

  // Kayıt defterinden kurulum dizinini bul (Taşınabilir/özel kurulumlar).
  const reg = spawnSync(
    'reg',
    [
      'query',
      'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      '/s',
      '/f',
      'Inno Setup',
      '/k'
    ],
    { encoding: 'utf8' }
  )
  if (reg.status === 0) {
    for (const line of (reg.stdout || '').split(/\r?\n/)) {
      const key = /^(HKEY_LOCAL_MACHINE\S+\\Uninstall\\[^\s]+)/.exec(line.trim())
      if (!key) continue
      const q = spawnSync('reg', ['query', key[1], '/v', 'InstallLocation'], {
        encoding: 'utf8'
      })
      const loc = /InstallLocation\s+REG_\w+\s+(.+)/.exec(q.stdout || '')
      if (!loc) continue
      const exe = path.join(loc[1].trim(), 'ISCC.exe')
      if (fs.existsSync(exe)) return exe
    }
  }
  return null
}

function ensureUnpacked() {
  if (fs.existsSync(path.join(sourceDir, 'Nexora.exe'))) return
  console.log('[inno] dist\\win-unpacked yok, electron-builder --dir çalıştırılıyor...')
  const bin = path.join(
    root,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder'
  )
  if (!fs.existsSync(bin)) fail('electron-builder bulunamadı. Önce npm install çalıştırın.')
  const build = spawnSync(bin, ['--win', '--dir'], { cwd: root, stdio: 'inherit', shell: true })
  if (build.status !== 0) fail(`electron-builder --dir başarısız: çıkış ${build.status}`)
  if (!fs.existsSync(path.join(sourceDir, 'Nexora.exe'))) {
    fail('electron-builder çıktısında Nexora.exe bulunamadı.')
  }
}

function define(name, value) {
  // Boşluklu yollar Inno Setup preprocessor'da tırnak içinde verilmelidir.
  return `/D${name}=${/\s/.test(value) ? `"${value}"` : value}`
}

if (!fs.existsSync(iss)) fail(`Inno Setup betiği yok: ${iss}`)

const iscc = findISCC()
if (!iscc) {
  fail(
    'ISCC.exe bulunamadı. Inno Setup 6/7 kurun veya ' +
      '$env:INNO_SETUP_ISCC = "C:\\...\\ISCC.exe" ayarlayın.'
  )
}

ensureUnpacked()

const args = [
  define('MyAppVersion', pkg.version),
  define('SourceDir', sourceDir),
  define('OutputDir', dist),
  define('OutputBaseFilename', outputBase),
  define('AssetsDir', path.join(root, 'assets')),
  '/Q',
  iss
]

console.log('[inno] ISCC :', iscc)
console.log('[inno] Kaynak:', sourceDir)
console.log('[inno] Sürüm :', pkg.version)

const compile = spawnSync(iscc, args, { cwd: root, encoding: 'utf8' })
if ((compile.stdout || '').trim()) console.log(compile.stdout.trim())
if ((compile.stderr || '').trim()) console.error(compile.stderr.trim())
if (compile.error) fail(`ISCC başlatılamadı: ${compile.error.message}`)
if (compile.status !== 0) fail(`ISCC derlemesi başarısız: çıkış ${compile.status}`)
if (!fs.existsSync(output)) fail(`Beklenen setup dosyası üretilmedi: ${output}`)

const mb = (fs.statSync(output).size / 1024 / 1024).toFixed(1)
console.log('')
console.log('PASS — Inno Setup kurulum dosyası hazır.')
console.log('Çıktı:', output, `(${mb} MB)`)
