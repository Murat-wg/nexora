'use strict'

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { EventEmitter } = require('node:events')
const { app, dialog, net, shell } = require('electron')
const { safeWebDAVURL } = require('./util')

const FILE_NAME = 'nexora-sync.json'
const KEYS = ['bookmarks', 'history', 'extensions', 'disabledExtensions', 'recentArchives']
const MAX_CONFLICTS = 200
const TIME_FIELDS = ['updatedAt', 'addedAt', 'visitedAt', 'lastVisit', 'opened', 'time', 'added', 'at']

// Gizli veya cihaza özel ayarlar asla senkronize edilmez.
const SECRET_SETTINGS = new Set([
  'aiKey',
  'syncPass',
  'translationKey',
  'apiKey',
  'openaiKey',
  'apiToken',
  'accessToken',
  'authToken',
  'password',
  'passphrase',
  'secret',
  'clientSecret',
  /* Cihaz kimliği, tanılama uç noktası ve dosya ilişkilendirme onayı cihaza özeldir. */
  'telemetryId',
  'telemetryEndpoint',
  'fileAssociations'
])
const SECRET_KEY_PATTERN = /(?:key|pass|secret|token|credential|auth)/i

function isSecretSetting(key, value) {
  if (SECRET_SETTINGS.has(key)) return true
  // Gelecekte eklenen gizli ayarlar da varsayilan olarak dislanir.
  // passwordManager gibi boolean tercihler yanlislikla gizli sayilmaz.
  return SECRET_KEY_PATTERN.test(key) && typeof value !== 'boolean' && typeof value !== 'number'
}

function itemTime(item) {
  if (!item || typeof item !== 'object') return 0
  let latest = 0
  for (const field of TIME_FIELDS) {
    const value = Number(item[field])
    if (Number.isFinite(value) && value > latest) latest = value
  }
  return latest
}

function itemKey(item) {
  if (!item || typeof item !== 'object') return ''
  return String(item.id || item.path || '')
}

function clone(value) {
  return JSON.parse(JSON.stringify(value === undefined ? null : value))
}

function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  if (value && typeof value === 'object') {
    const parts = []
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue
      parts.push(JSON.stringify(key) + ':' + stableStringify(value[key]))
    }
    return '{' + parts.join(',') + '}'
  }
  return JSON.stringify(value === undefined ? null : value)
}

function indexById(items) {
  const map = new Map()
  for (const item of Array.isArray(items) ? items : []) {
    const key = itemKey(item)
    if (key) map.set(key, item)
  }
  return map
}

function mergeById(local, remote) {
  const map = new Map()
  for (const item of Array.isArray(local) ? local : []) {
    if (item && (item.id !== undefined || item.path)) map.set(String(item.id || item.path), item)
  }
  for (const item of Array.isArray(remote) ? remote : []) {
    if (!item) continue
    const key = String(item.id || item.path || '')
    if (!key) continue
    const old = map.get(key)
    if (!old || itemTime(item) >= itemTime(old)) map.set(key, item)
  }
  return [...map.values()]
}

function validSnapshot(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
  if (payload.version !== undefined && Number(payload.version) !== 1) return false
  if (payload.settings !== undefined && (typeof payload.settings !== 'object' || Array.isArray(payload.settings))) return false
  let hasItems = false
  for (const key of KEYS) {
    if (payload[key] === undefined) continue
    if (!Array.isArray(payload[key])) return false
    hasItems = true
  }
  return hasItems
}

/** Yerel klasör veya WebDAV üzerinden yedekleme/çakışma birleştirme. */
class SyncManager extends EventEmitter {
  constructor(store) {
    super()
    this.store = store
    this.state = 'idle'
    this.lastSync = Number(store.get('syncLastSync')) || null
    this.lastError = null
    this.timer = null
    let deviceId = store.get('syncDeviceId')
    if (!deviceId) {
      deviceId = crypto.randomUUID()
      store.set('syncDeviceId', deviceId)
    }
    this.deviceId = deviceId
    this.baseline = this.normalizeBaseline(store.get('syncBaseline'))
    this.remoteSnapshot = store.get('syncRemote') || this.baseline.remote || null
    this.restartTimer()
  }

  settings() {
    const saved = storeDefaults(this.store)
    return saved
  }

  status() {
    const s = this.settings()
    return {
      enabled: !!s.syncEnabled,
      provider: s.syncProvider === 'webdav' ? 'webdav' : 'folder',
      folder: s.syncFolder || '',
      url: s.syncUrl || '',
      user: s.syncUser || '',
      hasPass: !!s.syncPass,
      auto: !!s.syncAuto,
      interval: Number(s.syncInterval) || 15,
      lastSync: this.lastSync,
      lastError: this.lastError,
      state: this.state,
      deviceId: this.deviceId
    }
  }

  changed() {
    this.emit('changed', this.status())
  }

  restartTimer() {
    if (this.timer) clearInterval(this.timer)
    const s = this.settings()
    if (!s.syncEnabled || !s.syncAuto) return
    const minutes = Math.max(1, Number(s.syncInterval) || 15)
    this.timer = setInterval(() => {
      if (this.state !== 'syncing') this.run().catch(() => {})
    }, minutes * 60 * 1000)
    if (this.timer.unref) this.timer.unref()
  }

  configure(patch) {
    const settings = this.store.get('settings') || {}
    const allowed = ['syncEnabled', 'syncProvider', 'syncFolder', 'syncUrl', 'syncUser', 'syncPass', 'syncAuto', 'syncInterval']
    for (const key of allowed) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, key)) settings[key] = patch[key]
    }
    this.store.set('settings', settings)
    this.restartTimer()
    this.changed()
    return this.status()
  }

  normalizeBaseline(value) {
    const baseline = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    const result = {
      version: Number(baseline.version) || 1,
      updatedAt: Number(baseline.updatedAt) || null,
      remote: {}
    }
    for (const key of KEYS) {
      result[key] = Array.isArray(baseline[key]) ? baseline[key] : []
    }
    const remote = baseline.remote && typeof baseline.remote === 'object' ? baseline.remote : {}
    for (const key of KEYS) {
      result.remote[key] = Array.isArray(remote[key]) ? remote[key] : []
    }
    return result
  }

  snapshot() {
    const base = this.baseline || {}
    const data = {
      version: 1,
      deviceId: this.deviceId,
      updatedAt: Date.now(),
      baseline: { version: Number(base.version) || 1, updatedAt: Number(base.updatedAt) || null }
    }
    for (const key of KEYS) {
      const current = this.store.get(key)
      data[key] = Array.isArray(current) ? current : []
    }
    const settings = { ...(this.store.get('settings') || {}) }
    for (const key of Object.keys(settings)) {
      if (isSecretSetting(key, settings[key])) delete settings[key]
    }
    data.settings = settings
    return data
  }

  /** Başarılı senkronizasyon/import sonrası karşılaştırma noktasını kaydeder. */
  updateBaseline(remote) {
    const source = remote && typeof remote === 'object' ? remote : this.remoteSnapshot
    const baseline = this.snapshot()
    baseline.remote = {}
    for (const key of KEYS) {
      baseline.remote[key] = Array.isArray(source && source[key]) ? clone(source[key]) : []
    }
    this.baseline = baseline
    this.store.set('syncBaseline', baseline)
    return baseline
  }

  apply(payload) {
    if (!payload || typeof payload !== 'object') return false
    for (const key of KEYS) {
      if (Array.isArray(payload[key])) this.store.set(key, payload[key])
    }
    if (payload.settings && typeof payload.settings === 'object') {
      const settings = { ...(this.store.get('settings') || {}) }
      for (const [key, value] of Object.entries(payload.settings)) {
        if (isSecretSetting(key, value)) continue
        settings[key] = value
      }
      this.store.set('settings', settings)
    }
    this.store.set('syncLastSync', Date.now())
    this.lastSync = Date.now()
    return true
  }

  merge(remote) {
    const local = this.snapshot()
    if (!remote || !remote.settings) return local
    const merged = { ...local }
    for (const key of KEYS) merged[key] = mergeById(local[key], remote[key])
    if (Number(remote.updatedAt) > Number(local.updatedAt)) {
      const settings = { ...local.settings }
      for (const [key, value] of Object.entries(remote.settings || {})) {
        if (isSecretSetting(key, value)) continue
        settings[key] = value
      }
      merged.settings = settings
    }
    merged.updatedAt = Date.now()
    return merged
  }

  /**
   * Taban çizgisinden sonra hem yerelde hem uzakta farklı değişen öğeleri döndürür.
   * Sonuçlar en fazla MAX_CONFLICTS kadardır; değişmemiş öğeler asla eklenmez.
   */
  conflicts(remoteOverride) {
    const storedBaseline = this.store.get('syncBaseline')
    const baseline = this.normalizeBaseline(storedBaseline || this.baseline)
    const remote = remoteOverride || this.remoteSnapshot || this.store.get('syncRemote') || baseline.remote || null
    const result = []
    for (const key of KEYS) {
      const localItems = Array.isArray(this.store.get(key)) ? this.store.get(key) : []
      const baseMap = indexById(baseline[key])
      const remoteMap = indexById(remote && remote[key])
      for (const localItem of localItems) {
        const identity = itemKey(localItem)
        if (!identity || !remoteMap.has(identity)) continue
        const remoteItem = remoteMap.get(identity)
        const baseItem = baseMap.get(identity)
        const localSignature = stableStringify(localItem)
        const remoteSignature = stableStringify(remoteItem)
        if (localSignature === remoteSignature) continue
        const baseSignature = baseItem ? stableStringify(baseItem) : null
        const localChanged = !baseItem || localSignature !== baseSignature || itemTime(localItem) !== itemTime(baseItem)
        const remoteChanged = !baseItem || remoteSignature !== baseSignature || itemTime(remoteItem) !== itemTime(baseItem)
        if (!localChanged || !remoteChanged) continue
        result.push({
          id: `${key}:${identity}`,
          key,
          local: clone(localItem),
          remote: clone(remoteItem),
          localTime: itemTime(localItem),
          remoteTime: itemTime(remoteItem)
        })
        if (result.length >= MAX_CONFLICTS) return result
      }
    }
    return result
  }

  /** Bir çakışmayı yerel veya uzak sürüm lehine çözer. */
  resolve(id, choice) {
    if (choice !== 'local' && choice !== 'remote') return { ok: false, error: 'Geçersiz çözüm seçeneği' }
    const target = String(id || '')
    const conflict = this.conflicts().find((item) =>
      item.id === target ||
      itemKey(item.local) === target ||
      itemKey(item.remote) === target
    )
    if (!conflict) return { ok: false, error: 'Çakışma bulunamadı' }
    const list = this.store.get(conflict.key)
    if (!Array.isArray(list)) return { ok: false, error: 'Geçersiz kayıt' }
    const chosen = clone(choice === 'local' ? conflict.local : conflict.remote)
    const identity = itemKey(chosen)
    let found = false
    const next = list.map((item) => {
      if (itemKey(item) !== identity) return item
      found = true
      return clone(chosen)
    })
    if (!found) next.push(chosen)
    this.store.set(conflict.key, next)
    if (this.remoteSnapshot && Array.isArray(this.remoteSnapshot[conflict.key])) {
      const remoteList = this.remoteSnapshot[conflict.key].map((item) => itemKey(item) === identity ? clone(chosen) : item)
      this.remoteSnapshot = { ...this.remoteSnapshot, [conflict.key]: remoteList }
    }
    this.updateBaseline()
    this.changed()
    return { ok: true }
  }

  targetPath() {
    const s = this.settings()
    if (s.syncProvider !== 'webdav') {
      const folder = String(s.syncFolder || '').trim()
      if (!folder) throw new Error('Senkronizasyon klasörü seçilmedi')
      return path.join(folder, FILE_NAME)
    }
    const raw = String(s.syncUrl || '').trim()
    if (!raw) throw new Error('WebDAV adresi girilmedi')
    const safe = safeWebDAVURL(raw)
    if (!safe) throw new Error('WebDAV adresi yalnızca https:// veya yerel sunucu olabilir')
    return safe
  }

  authHeaders() {
    const s = this.settings()
    if (s.syncProvider !== 'webdav' || !s.syncUser) return {}
    const token = Buffer.from(`${s.syncUser}:${s.syncPass || ''}`).toString('base64')
    return { authorization: `Basic ${token}` }
  }

  async readRemote() {
    const target = this.targetPath()
    if (this.settings().syncProvider === 'webdav') {
      const response = await net.fetch(target, { headers: this.authHeaders() })
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`WebDAV okuma hatası (${response.status})`)
      const text = await response.text()
      const parsed = text ? JSON.parse(text) : null
      this.remoteSnapshot = parsed
      return parsed
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(target, 'utf8'))
      this.remoteSnapshot = parsed
      return parsed
    } catch (error) {
      if (error.code === 'ENOENT') {
        this.remoteSnapshot = null
        return null
      }
      throw error
    }
  }

  async writeRemote(payload) {
    const target = this.targetPath()
    const body = JSON.stringify(payload, null, 2)
    if (this.settings().syncProvider === 'webdav') {
      const response = await net.fetch(target, {
        method: 'PUT',
        headers: { ...this.authHeaders(), 'content-type': 'application/json' },
        body
      })
      if (!response.ok) throw new Error(`WebDAV yazma hatası (${response.status})`)
      return
    }
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const temp = path.join(path.dirname(target), `.${FILE_NAME}.${process.pid}.tmp`)
    fs.writeFileSync(temp, body, 'utf8')
    fs.renameSync(temp, target)
  }

  async run() {
    if (!this.settings().syncEnabled) throw new Error('Senkronizasyon kapalı')
    this.state = 'syncing'
    this.lastError = null
    this.changed()
    try {
      const remote = await this.readRemote()
      const payload = this.merge(remote)
      await this.writeRemote(payload)
      this.apply(payload)
      this.remoteSnapshot = payload
      this.updateBaseline(payload)
      this.state = 'ok'
      this.changed()
      return this.status()
    } catch (error) {
      this.state = 'error'
      this.lastError = error.message || String(error)
      this.changed()
      throw error
    }
  }

  async exportBackup() {
    const payload = this.snapshot()
    const result = await dialog.showSaveDialog({
      title: 'Nexora yedeğini kaydet',
      defaultPath: path.join(app.getPath('downloads'), 'nexora-yedek.json'),
      filters: [{ name: 'JSON yedek', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePath) return { canceled: true, path: null }
    fs.writeFileSync(result.filePath, JSON.stringify(payload, null, 2), 'utf8')
    return { canceled: false, path: result.filePath }
  }

  async importBackup() {
    const result = await dialog.showOpenDialog({
      title: 'Nexora yedeğini seç',
      properties: ['openFile'],
      filters: [{ name: 'JSON yedek', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true }
    try {
      const payload = JSON.parse(fs.readFileSync(result.filePaths[0], 'utf8'))
      if (!validSnapshot(payload)) throw new Error('Geçersiz yedek biçimi')
      this.remoteSnapshot = payload
      const merged = this.merge(payload)
      this.apply(merged)
      this.updateBaseline(merged)
      await this.writeRemote(merged).catch(() => {})
      this.changed()
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error.message || String(error) }
    }
  }

  /** AES-256-GCM ile şifreli yedek dosyası oluşturur. Parola asla kaydedilmez/loglanmaz. */
  async exportEncrypted(password) {
    if (typeof password !== 'string' || !password.trim()) return { ok: false, error: 'Parola gerekli' }
    let target
    try {
      const result = await dialog.showSaveDialog({
        title: 'Şifreli Nexora yedeğini kaydet',
        defaultPath: path.join(app.getPath('downloads'), 'nexora-yedek.enc'),
        filters: [{ name: 'Şifreli yedek', extensions: ['enc'] }]
      })
      if (result.canceled || !result.filePath) return { ok: false, cancelled: true }
      target = result.filePath
    } catch (error) {
      return { ok: false, error: error.message || String(error) }
    }
    try {
      const payload = this.snapshot()
      const salt = crypto.randomBytes(16)
      const iv = crypto.randomBytes(12)
      const key = crypto.scryptSync(password, salt, 32)
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()])
      const envelope = {
        v: 1,
        kdf: 'scrypt',
        salt: salt.toString('base64'),
        iv: iv.toString('base64'),
        cipher: encrypted.toString('base64'),
        tag: cipher.getAuthTag().toString('base64')
      }
      fs.writeFileSync(target, JSON.stringify(envelope), 'utf8')
      return { ok: true, path: target }
    } catch (error) {
      return { ok: false, error: error.message || String(error) }
    }
  }

  /** Şifreli yedeği doğrular, birleştirir ve uygular. */
  async importEncrypted(password) {
    if (typeof password !== 'string' || !password.trim()) return { ok: false, error: 'Parola gerekli' }
    let file
    try {
      const result = await dialog.showOpenDialog({
        title: 'Şifreli Nexora yedeğini seç',
        properties: ['openFile'],
        filters: [{ name: 'Şifreli yedek', extensions: ['enc'] }]
      })
      if (result.canceled || !result.filePaths.length) return { ok: false, cancelled: true }
      file = result.filePaths[0]
    } catch (error) {
      return { ok: false, error: error.message || String(error) }
    }
    try {
      const envelope = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw new Error('Geçersiz yedek biçimi')
      if (Number(envelope.v) !== 1 || envelope.kdf !== 'scrypt') throw new Error('Desteklenmeyen yedek biçimi')
      for (const field of ['salt', 'iv', 'cipher', 'tag']) {
        if (typeof envelope[field] !== 'string' || !envelope[field]) throw new Error('Geçersiz yedek biçimi')
      }
      const salt = Buffer.from(envelope.salt, 'base64')
      const iv = Buffer.from(envelope.iv, 'base64')
      const tag = Buffer.from(envelope.tag, 'base64')
      const body = Buffer.from(envelope.cipher, 'base64')
      if (!salt.length || iv.length !== 12 || !tag.length || !body.length) throw new Error('Geçersiz yedek biçimi')
      const decipher = crypto.createDecipheriv('aes-256-gcm', crypto.scryptSync(password, salt, 32), iv)
      decipher.setAuthTag(tag)
      const plain = Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
      const payload = JSON.parse(plain)
      if (!validSnapshot(payload)) throw new Error('Geçersiz yedek biçimi')
      this.remoteSnapshot = payload
      const merged = this.merge(payload)
      this.apply(merged)
      this.updateBaseline(merged)
      await this.writeRemote(merged).catch(() => {})
      this.changed()
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error.message || String(error) }
    }
  }

  async pickFolder() {
    const result = await dialog.showOpenDialog({
      title: 'Senkronizasyon klasörünü seç',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: path.join(os.homedir(), 'OneDrive')
    })
    if (result.canceled || !result.filePaths.length) return null
    return result.filePaths[0]
  }

  reveal() {
    const target = this.targetPath()
    shell.showItemInFolder(target)
    return true
  }
}

function storeDefaults(store) {
  const saved = store.get('settings') || {}
  return {
    syncEnabled: !!saved.syncEnabled,
    syncProvider: saved.syncProvider || 'folder',
    syncFolder: saved.syncFolder || '',
    syncUrl: saved.syncUrl || '',
    syncUser: saved.syncUser || '',
    syncPass: saved.syncPass || '',
    syncAuto: !!saved.syncAuto,
    syncInterval: Number(saved.syncInterval) || 15
  }
}

module.exports = { SyncManager, SECRET_SETTINGS, itemTime }
