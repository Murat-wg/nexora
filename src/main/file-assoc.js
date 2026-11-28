'use strict'

const { execFileSync } = require('node:child_process')
const path = require('node:path')
const { app } = require('electron')

/* Nexora yalnızca "Birlikte aç" listesine eklenir; varsayılan uygulamayı
   asla değiştirmez. Kayıt işlemi kullanıcı ayarıyla (opt-in) yapılır. */
const EXTENSIONS = [
  'exe',
  'jpeg', 'jpg', 'png',
  'mp3', 'mp4',
  'pdf',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'odt', 'ods', 'odp', 'rtf', 'csv',
  'zip', 'jar', 'apk', 'crx', 'tar', 'tgz', 'gz', 'bz2', 'xz',
  '7z', 'rar', 'cab', 'iso', 'arj', 'lzh', 'lha'
]

const PROG_ID = 'Nexora.File'

function reg(args) {
  try {
    execFileSync('reg.exe', args, { windowsHide: true, stdio: 'ignore' })
    return true
  } catch {
    /* kayıt yazılamadı; uygulama çalışmaya devam eder */
    return false
  }
}

function regQuery(args) {
  try {
    return String(execFileSync('reg.exe', args, { windowsHide: true, encoding: 'utf8' }) || '')
  } catch {
    return ''
  }
}

function commandKey() {
  return `HKCU\\Software\\Classes\\${PROG_ID}\\shell\\open\\command`
}

function readDefault(key) {
  const raw = regQuery(['query', key, '/ve'])
  const match = /\b(?:REG_SZ|REG_EXPAND_SZ)\s+(.+)$/im.exec(raw)
  return match ? match[1].trim() : ''
}

function hasProgId(ext) {
  const raw = regQuery(['query', `HKCU\\Software\\Classes\\.${ext}\\OpenWithProgids`, '/v', PROG_ID])
  return new RegExp(`\\b${PROG_ID.replace('.', '\\.')}\\b`, 'i').test(raw)
}

/** Kayıt defterindeki gerçek durumu döndürür (salt okunur). */
function openWithStatus() {
  const exe = String(process.execPath || '')
  const supported = process.platform === 'win32'
  const command = readDefault(commandKey())
  const registered = supported && !!command && command.includes('"%1"') &&
    (!exe || command.toLowerCase().includes(exe.toLowerCase()))

  const missing = []
  if (supported && registered) {
    for (const ext of EXTENSIONS) {
      if (!hasProgId(ext)) missing.push(ext)
    }
  }

  /* .exe varsayılan uygulamasını asla değiştirmediğimizi doğrular. */
  const exeDefault = supported ? readDefault('HKCU\\Software\\Classes\\.exe') : ''

  return {
    supported,
    registered,
    enabled: registered && missing.length === 0,
    progId: PROG_ID,
    exe,
    command,
    extensions: [...EXTENSIONS],
    missing,
    exeDefault,
    exeDefaultSafe: !/Nexora\.File/i.test(exeDefault)
  }
}

/** Kullanıcı onayıyla "Birlikte aç" kayıtlarını ekler veya kaldırır. */
function applyOpenWith(enabled) {
  const status = openWithStatus()
  if (!status.supported) return { ok: true, applied: false, reason: 'Bu platformda kayıt defteri yok', status }
  if (!app.isPackaged) return { ok: true, applied: false, reason: 'Geliştirme modunda kayıt yazılmaz', status }

  if (!enabled) {
    reg(['delete', `HKCU\\Software\\Classes\\${PROG_ID}`, '/f'])
    for (const ext of EXTENSIONS) {
      reg(['delete', `HKCU\\Software\\Classes\\.${ext}\\OpenWithProgids`, '/v', PROG_ID, '/f'])
    }
  } else {
    const icon = path.join(path.dirname(status.exe), 'resources', 'icon.ico')
    reg(['add', `HKCU\\Software\\Classes\\${PROG_ID}`, '/ve', '/t', 'REG_SZ', '/d', 'Nexora ile aç', '/f'])
    reg(['add', `HKCU\\Software\\Classes\\${PROG_ID}\\DefaultIcon`, '/ve', '/t', 'REG_SZ', '/d', `"${icon}",0`, '/f'])
    reg(['add', commandKey(), '/ve', '/t', 'REG_SZ', '/d', `"${status.exe}" "%1"`, '/f'])
    for (const ext of EXTENSIONS) {
      reg(['add', `HKCU\\Software\\Classes\\.${ext}\\OpenWithProgids`, '/v', PROG_ID, '/t', 'REG_NONE', '/d', '', '/f'])
    }
  }

  return { ok: true, applied: true, enabled: !!enabled, status: openWithStatus() }
}

/** Eski sürümlerde otomatik yapılan kayıtları korumaz; onay yeniden istenir. */
function registerOpenWith(settings) {
  if (!settings || !settings.fileAssociations) return { ok: true, applied: false, reason: 'onay verilmedi' }
  return applyOpenWith(true)
}

module.exports = { EXTENSIONS, PROG_ID, openWithStatus, applyOpenWith, registerOpenWith }
