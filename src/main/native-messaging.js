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

  validate(manifest, hostPath) {
    if (!manifest || typeof manifest !== 'object') throw new Error('Geçersiz bildirim')
    if (typeof manifest.name !== 'string' || !manifest.name) throw new Error('name alanı gerekli')
    if (manifest.type !== 'stdio') throw new Error('type "stdio" olmalı')
    if (!Array.isArray(manifest.allowed_origins) || !manifest.allowed_origins.length) throw new Error('allowed_origins gerekli')
    if (typeof hostPath !== 'string' || !hostPath) throw new Error('host yolu gerekli')
    if (!fs.existsSync(hostPath)) throw new Error('Host çalıştırılabilir dosyası bulunamadı')
    const ext = path.extname(hostPath).toLowerCase()
    if (!['.exe', '.bat', '.cmd', '.com'].includes(ext)) throw new Error('Host .exe/.bat/.cmd/.com olmalı')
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
    const hostPath = typeof manifest.path === 'string' ? manifest.path : ''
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