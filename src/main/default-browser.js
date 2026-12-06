'use strict'

const { execFileSync } = require('node:child_process')
const path = require('node:path')
const { app, shell } = require('electron')

/* Windows varsayılan tarayıcı kaydı (opt-in).

   Windows 8+ "UserChoice" kaydını yalnızca kullanıcı değiştirebilir; Nexora
   varsayılanı kendiliğinden değiştirmez. Yapılan iş üç adımdır:

   1. `RegisteredApplications` + `Capabilities` kaydı yazılır ki Nexora,
      Ayarlar > Varsayılan uygulamalar listesinde http/https için görünsün.
   2. `Nexora.URL` ProgID'si ve `nexora://` protokolü komut anahtarına bağlanır.
   3. Kullanıcı onayı için `ms-settings:defaultapps` sayfası açılır; son
      adımı (UserChoice) kullanıcı tamamlar.

   Kayıt yalnızca paketlenmiş sürümde ve kullanıcı onayıyla yazılır;
   kaldırma kayıtları siler. */

const APP_KEY = 'Software\\Nexora'
const CAPABILITIES_KEY = `${APP_KEY}\\Capabilities`
const URL_ASSOCIATIONS_KEY = `${CAPABILITIES_KEY}\\URLAssociations`
const REGISTERED_APP_NAME = 'Nexora'
const PROG_ID = 'Nexora.URL'
const PROTOCOL = 'nexora'
const DESCRIPTION = 'Nexora - Türkçe, gizlilik ve yerel iş akışı odaklı tarayıcı'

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

function readDefault(key) {
  const raw = regQuery(['query', key, '/ve'])
  const match = /\b(?:REG_SZ|REG_EXPAND_SZ)\s+(.+)$/im.exec(raw)
  return match ? match[1].trim() : ''
}

function readValue(key, name) {
  const raw = regQuery(['query', key, '/v', name])
  const match = new RegExp(`\\b(?:REG_SZ|REG_EXPAND_SZ)\\s+(.+)$`, 'im').exec(raw)
  return match ? match[1].trim() : ''
}

/** http/https için seçilmiş ProgID (salt okunur). */
function chosenProgId(protocol) {
  const key = `HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\${protocol}\\UserChoice`
  return readValue(key, 'ProgId')
}

function commandKey(progId = PROG_ID) {
  return `HKCU\\Software\\Classes\\${progId}\\shell\\open\\command`
}

/** Kayıt defterindeki gerçek durumu döndürür (salt okunur). */
function defaultBrowserStatus() {
  const exe = String(process.execPath || '')
  const supported = process.platform === 'win32'
  const registered = supported && readValue('HKCU\\Software\\RegisteredApplications', REGISTERED_APP_NAME) === CAPABILITIES_KEY
  const command = supported ? readDefault(commandKey()) : ''
  const progIdRegistered = !!command && command.includes('"%1"') &&
    (!exe || command.toLowerCase().includes(exe.toLowerCase()))
  const httpChosen = supported ? chosenProgId('http') : ''
  const httpsChosen = supported ? chosenProgId('https') : ''
  const isDefault = progIdRegistered && httpChosen === PROG_ID && httpsChosen === PROG_ID
  const protocolCommand = supported ? readDefault(`HKCU\\Software\\Classes\\${PROTOCOL}\\shell\\open\\command`) : ''

  return {
    supported,
    registered,
    progIdRegistered,
    protocolRegistered: !!protocolCommand && (!exe || protocolCommand.toLowerCase().includes(exe.toLowerCase())),
    isDefault,
    httpChosen,
    httpsChosen,
    exe,
    command,
    progId: PROG_ID
  }
}

/** Kullanıcı onayıyla RegisteredCapabilities + ProgID kayıtlarını ekler/kaldırır. */
function applyDefaultBrowser(enabled) {
  const status = defaultBrowserStatus()
  if (!status.supported) return { ok: true, applied: false, reason: 'Bu platformda kayıt defteri yok', status }
  if (!app.isPackaged) return { ok: true, applied: false, reason: 'Geliştirme modunda kayıt yazılmaz', status }

  if (!enabled) {
    reg(['delete', 'HKCU\\Software\\RegisteredApplications', '/v', REGISTERED_APP_NAME, '/f'])
    reg(['delete', `HKCU\\Software\\Classes\\${PROG_ID}`, '/f'])
    reg(['delete', `HKCU\\Software\\Classes\\${PROTOCOL}`, '/f'])
    reg(['delete', `HKCU\\${APP_KEY}`, '/f'])
    return { ok: true, applied: true, enabled: false, status: defaultBrowserStatus() }
  }

  const icon = path.join(path.dirname(status.exe), 'resources', 'icon.ico')
  reg(['add', `HKCU\\${APP_KEY}`, '/ve', '/t', 'REG_SZ', '/d', 'Nexora', '/f'])
  reg(['add', `HKCU\\${CAPABILITIES_KEY}`, '/ve', '/t', 'REG_SZ', '/d', DESCRIPTION, '/f'])
  reg(['add', `HKCU\\${CAPABILITIES_KEY}`, '/v', 'ApplicationName', '/t', 'REG_SZ', '/d', 'Nexora', '/f'])
  reg(['add', `HKCU\\${CAPABILITIES_KEY}`, '/v', 'ApplicationDescription', '/t', 'REG_SZ', '/d', DESCRIPTION, '/f'])
  reg(['add', `HKCU\\${CAPABILITIES_KEY}`, '/v', 'ApplicationIcon', '/t', 'REG_SZ', '/d', `"${status.exe}",0`, '/f'])
  reg(['add', `HKCU\\${URL_ASSOCIATIONS_KEY}`, '/v', 'http', '/t', 'REG_SZ', '/d', PROG_ID, '/f'])
  reg(['add', `HKCU\\${URL_ASSOCIATIONS_KEY}`, '/v', 'https', '/t', 'REG_SZ', '/d', PROG_ID, '/f'])
  reg(['add', 'HKCU\\Software\\RegisteredApplications', '/v', REGISTERED_APP_NAME, '/t', 'REG_SZ', '/d', CAPABILITIES_KEY, '/f'])

  reg(['add', `HKCU\\Software\\Classes\\${PROG_ID}`, '/ve', '/t', 'REG_SZ', '/d', 'Nexora URL', '/f'])
  reg(['add', `HKCU\\Software\\Classes\\${PROG_ID}\\DefaultIcon`, '/ve', '/t', 'REG_SZ', '/d', `"${icon}",0`, '/f'])
  reg(['add', commandKey(), '/ve', '/t', 'REG_SZ', '/d', `"${status.exe}" "%1"`, '/f'])

  reg(['add', `HKCU\\Software\\Classes\\${PROTOCOL}`, '/ve', '/t', 'REG_SZ', '/d', 'URL:Nexora Protocol', '/f'])
  reg(['add', `HKCU\\Software\\Classes\\${PROTOCOL}`, '/v', 'URL Protocol', '/t', 'REG_SZ', '/d', '', '/f'])
  reg(['add', `HKCU\\Software\\Classes\\${PROTOCOL}\\shell\\open\\command`, '/ve', '/t', 'REG_SZ', '/d', `"${status.exe}" "%1"`, '/f'])

  return { ok: true, applied: true, enabled: true, status: defaultBrowserStatus() }
}

/** Ayarlar > Varsayılan uygulamalar sayfasını açar (UserChoice adımını kullanıcı tamamlar). */
function openDefaultBrowserSettings() {
  if (process.platform !== 'win32') return { ok: false, reason: 'Bu platformda Windows ayarları yok' }
  try {
    shell.openExternal('ms-settings:defaultapps').catch(() => {
      execFileSync('cmd.exe', ['/c', 'start', '', 'ms-settings:defaultapps'], { windowsHide: true, stdio: 'ignore' })
    })
    return { ok: true }
  } catch {
    try {
      execFileSync('cmd.exe', ['/c', 'start', '', 'ms-settings:defaultapps'], { windowsHide: true, stdio: 'ignore' })
      return { ok: true }
    } catch (err) {
      return { ok: false, reason: err && err.message ? err.message : 'Ayarlar açılamadı' }
    }
  }
}

module.exports = { PROG_ID, PROTOCOL, defaultBrowserStatus, applyDefaultBrowser, openDefaultBrowserSettings }
