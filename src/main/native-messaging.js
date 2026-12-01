'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { app, dialog, shell } = require('electron')
const { execFileSync } = require('node:child_process')

class NativeMessagingManager {
  constructor(store) {
    this.store = store
    this.root = path.join(app.getPath('userData'), 'NativeMessagingHosts')
    fs.mkdirSync(this.root, { recursive: true })
  }

  enabled() {
    return !!(this.store.get('settings') || {}).nativeMessagingEnabled
  }

  setEnabled(value) {
    const settings = { ...(this.store.get('settings') || {}) }
    settings.nativeMessagingEnabled = !!value
    this.store.set('settings', settings)
    if (!value) this.unregisterAll()
    return this.enabled()
  }

  list() {
    try {
      return fs.readdirSync(this.root)
        .filter((name) => name.endsWith('.json'))
        .map((name) => {
          const file = path.join(this.root, name)
          try {
            const data = JSON.parse(fs.readFileSync(file, 'utf8'))
            return { name: data.name || path.basename(name, '.json'), description: data.description || '', path: data.path || '', file, allowedOrigins: data.allowed_origins || [] }
          } catch {
            return { name: path.basename(name, '.json'), description: '', path: '', file, error: 'Geçersiz bildirim' }
          }
        })
    } catch {
      return []
    }
  }

  isDangerousHostPath(hostPath) {
    const resolved = path.resolve(hostPath)
    const tmp = path.resolve(require('node:os').tmpdir())
    const downloads = path.resolve(app.getPath('downloads'))
    const userData = path.resolve(app.getPath('userData'))
    if (resolved === tmp || resolved.startsWith(tmp + path.sep)) return true
    if (resolved === downloads || resolved.startsWith(downloads + path.sep)) return true
    if (resolved === userData || resolved.startsWith(userData + path.sep)) return true
    return false
  }

  isHostSigned(hostPath) {
    if (process.platform !== 'win32') return true
    const settings = this.store.get('settings') || {}
    if (settings.requireSignedNativeHosts !== true) return true
    try {
      const escaped = hostPath.replace(/'/g, "''")
      const out = execFileSync('powershell', ['-NoProfile', '-Command', `(Get-AuthenticodeSignature -FilePath '${escaped}').Status`], { encoding: 'utf8', windowsHide: true, timeout: 10000 })
      return String(out).trim() === 'Valid'
    } catch {
      return false
    }
  }

  validate(manifest, hostPath) {
    if (!manifest || typeof manifest !== 'object') throw new Error('Geçersiz bildirim')
    if (typeof manifest.name !== 'string' || !manifest.name) throw new Error('name alanı gerekli')
    if (manifest.type !== 'stdio') throw new Error('type "stdio" olmalı')
    if (!Array.isArray(manifest.allowed_origins) || !manifest.allowed_origins.length) throw new Error('allowed_origins gerekli')
    if (typeof hostPath !== 'string' || !hostPath) throw new Error('host yolu gerekli')
    const resolved = path.resolve(hostPath)
    if (!path.isAbsolute(resolved)) throw new Error('Host yolu mutlak olmalı')
    if (this.isDangerousHostPath(resolved)) throw new Error('Host geçici/indirilenler/kullanıcı verisi klasöründen çalıştırılamaz')
    if (!fs.existsSync(resolved)) throw new Error('Host çalıştırılabilir dosyası bulunamadı')
    const ext = path.extname(resolved).toLowerCase()
    if (!['.exe', '.bat', '.cmd', '.com'].includes(ext)) throw new Error('Host .exe/.bat/.cmd/.com olmalı')
    if (!this.isHostSigned(resolved)) throw new Error('Host dijital imzası geçersiz veya bulunamadı')
  }

  registerFromFile(owner) {
    if (!this.enabled()) return { ok: false, error: 'Native messaging kapalı', hosts: this.list() }
    const { canceled, filePaths } = dialog.showOpenDialogSync(owner || null, {
      title: 'Native messaging bildirimi seç',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile']
    }) || {}
    if (canceled || !filePaths || !filePaths.length) return { canceled: true, hosts: this.list() }
    const source = path.resolve(filePaths[0])
    let manifest
    try {
      manifest = JSON.parse(fs.readFileSync(source, 'utf8'))
    } catch (err) {
      return { ok: false, error: 'JSON okunamadı: ' + err.message, hosts: this.list() }
    }
    const hostPath = typeof manifest.path === 'string' ? path.resolve(manifest.path) : ''
    try {
      this.validate(manifest, hostPath)
    } catch (err) {
      return { ok: false, error: err.message, hosts: this.list() }
    }
    const target = path.join(this.root, manifest.name + '.json')
    const normalized = { ...manifest, path: hostPath }
    fs.writeFileSync(target, JSON.stringify(normalized, null, 2), 'utf8')
    this.registerInRegistry(manifest.name, target)
    return { ok: true, hosts: this.list() }
  }

  registerInRegistry(name, manifestPath) {
    if (process.platform !== 'win32') return
    try {
      execFileSync('reg', ['add', `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${name}`, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f'], { windowsHide: true })
    } catch (err) {
      console.error('[nexora] native messaging registry kaydı başarısız:', err.message)
    }
  }

  remove(name) {
    const file = path.join(this.root, name + '.json')
    try { if (fs.existsSync(file)) fs.unlinkSync(file) } catch { /* yoksay */ }
    if (process.platform === 'win32') {
      try {
        execFileSync('reg', ['delete', `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${name}`, '/f'], { windowsHide: true })
      } catch { /* zaten yok */ }
    }
    return this.list()
  }

  unregisterAll() {
    for (const host of this.list()) this.remove(host.name)
  }

  openFolder() {
    try { shell.openPath(this.root) } catch { /* yoksay */ }
  }
}

module.exports = { NativeMessagingManager }