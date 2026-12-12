'use strict'

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { EventEmitter } = require('node:events')
const { app, dialog, net, shell } = require('electron')
const { safeWebDAVURL, isExecutableFile } = require('./util')

const FILE_NAME = 'nexora-sync.json'
const SNAPSHOT_VERSION = 2
const KEYS = [
  'bookmarks',
  'bookmarkFolders',
  'history',
  'extensions',
  'disabledExtensions',
  'recentArchives',
  'savedSessions',
  'pwaApps',
  'sitePermissions'
]
const OBJECT_KEYS = new Set(['sitePermissions'])
const MAX_CONFLICTS = 200
const MAX_PAYLOAD_BYTES = 32 * 1024 * 1024
const MAX_ITEMS = 10000
const RETRY_DELAYS = [30000, 60000, 300000, 900000]
const TIME_FIELDS = ['updatedAt', 'addedAt', 'visitedAt', 'lastVisit', 'opened', 'time', 'added', 'at']

function retryDelay(attempt) {
  const index = Math.min(Math.max(0, Number(attempt) || 0), RETRY_DELAYS.length - 1)
  return RETRY_DELAYS[index]
}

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

/** Zaman damgası/cihaz kimliği dışında kalan gerçek veriyi karşılaştırır. */
function comparablePayload(payload) {
  if (!payload || typeof payload !== 'object') return null
  const data = { settings: payload.settings || {}, profile: payload.profile || null }
  for (const key of KEYS) data[key] = payload[key]
  return stableStringify(data)
}

function indexById(items) {
  const map = new Map()
  for (const item of Array.isArray(items) ? items : []) {
    const key = itemKey(item)
    if (key) map.set(key, item)
  }
  return map
}

function safeString(value, max = 200) {
  return typeof value === 'string' ? value.replace(/[\r\n\t]+/g, ' ').trim().slice(0, max) : ''
}

function httpURL(value) {
  if (typeof value !== 'string' || value.length >= 4096) return null
  try {
    const url = new URL(value.trim())
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) return null
    return url.href
  } catch {
    return null
  }
}

/** Senkron oturumlarında yalnızca uzak/internal adresler taşınır; yerel dosya ve yürütülebilirler reddedilir. */
function sessionURL(value) {
  if (typeof value !== 'string' || value.length >= 4096) return null
  try {
    const url = new URL(value.trim())
    if (!['http:', 'https:', 'nexora:'].includes(url.protocol)) return null
    if (isExecutableFile(url.pathname)) return null
    return url.href
  } catch {
    return null
  }
}

/** Uzak paketteki öğeleri sınırlar; yerel dosya yolu ve güvensiz URL taşımasını engeller. */
function sanitizeItem(key, item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  const copy = clone(item)
  if (key === 'bookmarks' || key === 'history') {
    const url = httpURL(copy.url)
    if (!url) return null
    copy.url = url
    /* Klasör bağı yalnızca güvenli bir kimlik dizesi olabilir. */
    if (key === 'bookmarks') copy.folderId = copy.folderId ? safeString(copy.folderId, 80) || null : null
  } else if (key === 'bookmarkFolders') {
    const id = safeString(copy.id, 80)
    const name = safeString(copy.name, 80)
    if (!id || !name) return null
    copy.id = id
    copy.name = name
    copy.parentId = copy.parentId ? safeString(copy.parentId, 80) || null : null
    copy.time = Number(copy.time) || 0
  } else if (key === 'savedSessions') {
    if (Array.isArray(copy.tabs)) copy.tabs = copy.tabs.map((tab) => {
      const url = sessionURL(tab && tab.url)
      return url ? { ...tab, url, title: safeString(tab.title, 200) } : null
    }).filter(Boolean).slice(0, 200)
    if (Array.isArray(copy.windows)) copy.windows = copy.windows.slice(0, 10).map((window) => ({
      ...window,
      tabs: (Array.isArray(window && window.tabs) ? window.tabs : []).map((tab) => {
        const url = sessionURL(tab && tab.url)
        return url ? { ...tab, url, title: safeString(tab.title, 200) } : null
      }).filter(Boolean).slice(0, 200)
    }))
  } else if (key === 'pwaApps') {
    const url = httpURL(copy.url || copy.manifestUrl)
    if (!url) return null
    copy.url = url
    delete copy.path
    delete copy.cachePath
    delete copy.iconPath
  } else if (key === 'extensions') {
    // Eklentinin yerel dizini cihaza özeldir; uzaktan gelen yol asla uygulanmaz.
    delete copy.path
    delete copy.localPath
  }
  return copy
}

function sanitizeItems(key, items, source) {
  const output = []
  for (const item of Array.isArray(items) ? items : []) {
    if (output.length >= (source === 'local' ? MAX_ITEMS * 2 : MAX_ITEMS)) break
    const cleaned = sanitizeItem(key, item)
    if (cleaned) output.push(cleaned)
  }
  return output
}

function sanitizeObject(key, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const output = {}
  for (const [origin, rules] of Object.entries(value)) {
    if (!/^https?:\/\//i.test(origin) || !httpURL(origin)) continue
    output[origin] = clone(rules)
  }
  return output
}

function sanitizeSettings(settings) {
  const output = {}
  for (const [key, value] of Object.entries(settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {})) {
    if (isSecretSetting(key, value)) continue
    output[key] = clone(value)
  }
  return output
}

/** Uzak paketi boyut, biçim ve URL güvenliği açısından doğrular. */
function sanitizeSnapshot(payload) {
  if (!validSnapshot(payload)) throw new Error('Geçersiz senkronizasyon paketi')
  const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8')
  if (bytes > MAX_PAYLOAD_BYTES) throw new Error('Senkronizasyon paketi çok büyük')
  const output = {
    version: SNAPSHOT_VERSION,
    deviceId: safeString(payload.deviceId, 80) || 'unknown',
    profile: payload.profile && typeof payload.profile === 'object'
      ? { id: safeString(payload.profile.id, 80), name: safeString(payload.profile.name, 80) }
      : null,
    updatedAt: Number(payload.updatedAt) || Date.now(),
    revision: Number(payload.revision) || 0,
    baseline: {
      version: Number(payload.baseline && payload.baseline.version) || 1,
      updatedAt: Number(payload.baseline && payload.baseline.updatedAt) || null
    },
    settings: sanitizeSettings(payload.settings)
  }
  for (const key of KEYS) {
    output[key] = OBJECT_KEYS.has(key)
      ? sanitizeObject(key, payload[key])
      : sanitizeItems(key, payload[key], 'remote')
  }
  return output
}

/** Ayarlarda taban çizgisinden sonra iki tarafta farklı değişen anahtarları bulur. */
function mergeSettings(local, remote, base) {
  const settings = { ...local }
  const conflicts = []
  const keys = new Set([...Object.keys(local || {}), ...Object.keys(remote || {})])
  for (const key of keys) {
    if (isSecretSetting(key, local[key]) || isSecretSetting(key, remote[key])) continue
    const localValue = stableStringify(local[key])
    const remoteValue = stableStringify(remote[key])
    const baseValue = stableStringify(base[key])
    if (localValue === remoteValue) continue
    if (localValue === baseValue) {
      settings[key] = clone(remote[key])
      continue
    }
    if (remoteValue === baseValue || !Object.prototype.hasOwnProperty.call(remote, key)) continue
    conflicts.push({
      id: `settings:${key}`,
      key: 'settings',
      setting: key,
      local: clone(local[key]),
      remote: clone(remote[key]),
      localTime: Number(local.updatedAt) || 0,
      remoteTime: Number(remote.updatedAt) || 0
    })
  }
  return { settings, conflicts }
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
  if (payload.version !== undefined && ![1, 2].includes(Number(payload.version))) return false
  if (payload.settings !== undefined && (typeof payload.settings !== 'object' || Array.isArray(payload.settings))) return false
  let hasItems = false
  for (const key of KEYS) {
    if (payload[key] === undefined) continue
    if (OBJECT_KEYS.has(key)) {
      if (typeof payload[key] !== 'object' || Array.isArray(payload[key])) return false
    } else if (!Array.isArray(payload[key])) {
      return false
    }
    hasItems = true
  }
  return hasItems
}

/** Yerel klasör veya WebDAV üzerinden yedekleme/çakışma birleştirme. */
class SyncManager extends EventEmitter {
  constructor(store, opts = {}) {
    super()
    this.store = store
    this.state = 'idle'
    this.lastSync = Number(store.get('syncLastSync')) || null
    this.lastError = null
    this.timer = null
    this.retryTimer = null
    this.retryAttempt = 0
    this.retryInMs = 0
    this.remoteDeviceId = null
    this.writeSkipped = false
    this.pendingSettingsConflicts = []
    this.revision = Number(store.get('syncRevision')) || 0
    this.profile = opts && opts.profile && typeof opts.profile === 'object'
      ? { id: safeString(opts.profile.id, 80), name: safeString(opts.profile.name, 80) }
      : null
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
      deviceId: this.deviceId,
      remoteDeviceId: this.remoteDeviceId || null,
      profile: this.profile ? { ...this.profile } : null,
      revision: this.revision,
      retryAttempt: this.retryAttempt,
      retryInMs: this.retryInMs,
      writeSkipped: !!this.writeSkipped,
      keys: KEYS.slice()
    }
  }

  changed() {
    this.emit('changed', this.status())
  }

  resetRetry() {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.retryAttempt = 0
    this.retryInMs = 0
  }

  scheduleRetry() {
    const s = this.settings()
    if (!s.syncEnabled || !s.syncAuto || this.retryTimer || this.retryAttempt >= RETRY_DELAYS.length) return
    const delay = retryDelay(this.retryAttempt)
    this.retryAttempt += 1
    this.retryInMs = delay
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.retryInMs = 0
      if (this.state !== 'syncing') this.run().catch(() => {})
    }, delay)
    if (this.retryTimer.unref) this.retryTimer.unref()
  }

  restartTimer() {
    if (this.timer) clearInterval(this.timer)
    const s = this.settings()
    if (!s.syncEnabled || !s.syncAuto) {
      this.resetRetry()
      return
    }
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
    this.resetRetry()
    this.restartTimer()
    this.changed()
    return this.status()
  }

  normalizeBaseline(value) {
    const baseline = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    const result = {
      version: Number(baseline.version) || 1,
      updatedAt: Number(baseline.updatedAt) || null,
      remote: {},
      settings: sanitizeSettings(baseline.settings !== undefined ? baseline.settings : this.store.get('settings'))
    }
    for (const key of KEYS) {
      result[key] = OBJECT_KEYS.has(key)
        ? sanitizeObject(key, baseline[key])
        : (Array.isArray(baseline[key]) ? baseline[key] : [])
    }
    const remote = baseline.remote && typeof baseline.remote === 'object' ? baseline.remote : {}
    for (const key of KEYS) {
      result.remote[key] = OBJECT_KEYS.has(key)
        ? sanitizeObject(key, remote[key])
        : (Array.isArray(remote[key]) ? remote[key] : [])
    }
    result.remoteSettings = sanitizeSettings(
      baseline.remoteSettings !== undefined ? baseline.remoteSettings : remote.settings
    )
    return result
  }

  snapshot() {
    const base = this.baseline || {}
    const data = {
      version: SNAPSHOT_VERSION,
      deviceId: this.deviceId,
      profile: this.profile ? { ...this.profile } : null,
      updatedAt: Date.now(),
      revision: this.revision + 1,
      baseline: { version: Number(base.version) || 1, updatedAt: Number(base.updatedAt) || null },
      settings: sanitizeSettings(this.store.get('settings'))
    }
    for (const key of KEYS) {
      const current = this.store.get(key)
      data[key] = OBJECT_KEYS.has(key)
        ? sanitizeObject(key, current)
        : sanitizeItems(key, current, 'local')
    }
    return data
  }

  /** Başarılı senkronizasyon/import sonrası karşılaştırma noktasını kaydeder. */
  updateBaseline(remote) {
    const source = remote && typeof remote === 'object' ? remote : this.remoteSnapshot
    const baseline = this.snapshot()
    baseline.remote = {}
    for (const key of KEYS) {
      baseline.remote[key] = OBJECT_KEYS.has(key)
        ? sanitizeObject(key, source && source[key])
        : sanitizeItems(key, source && source[key], 'remote')
    }
    baseline.remoteSettings = sanitizeSettings(source && source.settings)
    this.baseline = baseline
    this.store.set('syncBaseline', baseline)
    return baseline
  }

  apply(payload) {
    if (!payload || typeof payload !== 'object') return false
    for (const key of KEYS) {
      if (OBJECT_KEYS.has(key)) {
        const current = sanitizeObject(key, this.store.get(key))
        this.store.set(key, { ...current, ...sanitizeObject(key, payload[key]) })
      } else if (Array.isArray(payload[key])) {
        this.store.set(key, sanitizeItems(key, payload[key], 'remote'))
      }
    }
    if (payload.settings && typeof payload.settings === 'object') {
      const settings = { ...(this.store.get('settings') || {}) }
      for (const [key, value] of Object.entries(sanitizeSettings(payload.settings))) {
        settings[key] = value
      }
      this.store.set('settings', settings)
    }
    this.revision = Number(payload.revision) || this.revision + 1
    this.store.set('syncRevision', this.revision)
    if (payload.deviceId && payload.deviceId !== this.deviceId) this.remoteDeviceId = safeString(payload.deviceId, 80)
    this.store.set('syncLastSync', Date.now())
    this.lastSync = Date.now()
    return true
  }

  merge(remote) {
    const local = this.snapshot()
    if (!remote) return local
    // Çakışma çözümü aynı uzak sürümü yeniden kullanır; birleştirme anında sakla.
    if (typeof remote === 'object' && !Array.isArray(remote)) this.remoteSnapshot = remote
    const merged = { ...local }
    for (const key of KEYS) {
      merged[key] = OBJECT_KEYS.has(key)
        ? { ...sanitizeObject(key, local[key]), ...sanitizeObject(key, remote[key]) }
        : mergeById(
          sanitizeItems(key, local[key], 'local'),
          sanitizeItems(key, remote[key], 'remote')
        )
    }
    this.pendingSettingsConflicts = []
    if (remote.settings) {
      const base = this.normalizeBaseline(this.store.get('syncBaseline') || this.baseline)
      const result = mergeSettings(local.settings, sanitizeSettings(remote.settings), base.settings)
      merged.settings = result.settings
      this.pendingSettingsConflicts = result.conflicts
    }
    merged.updatedAt = Date.now()
    merged.revision = this.revision + 1
    return merged
  }

  /**
   * Taban çizgisinden sonra hem yerelde hem uzakta farklı değişen öğeleri döndürür.
   * Sonuçlar en fazla MAX_CONFLICTS kadardır; değişmemiş öğeler asla eklenmez.
   */
  conflicts(remoteOverride) {
    const storedBaseline = this.store.get('syncBaseline')
    const baseline = this.normalizeBaseline(storedBaseline || this.baseline)
    if (remoteOverride && typeof remoteOverride === 'object' && !Array.isArray(remoteOverride)) {
      this.remoteSnapshot = remoteOverride
    }
    const remote = remoteOverride || this.remoteSnapshot || this.store.get('syncRemote') || baseline.remote || null
    const result = []
    const remoteDevice = safeString(remote && remote.deviceId, 80) || null
    const add = (item) => {
      result.push({ ...item, localDevice: this.deviceId, remoteDevice })
      return result.length >= MAX_CONFLICTS
    }
    for (const key of KEYS) {
      if (OBJECT_KEYS.has(key)) {
        const localValues = sanitizeObject(key, this.store.get(key))
        const baseValues = sanitizeObject(key, baseline[key])
        const remoteValues = sanitizeObject(key, remote && remote[key])
        for (const [identity, localValue] of Object.entries(localValues)) {
          if (!Object.prototype.hasOwnProperty.call(remoteValues, identity)) continue
          const remoteValue = remoteValues[identity]
          const localSignature = stableStringify(localValue)
          const remoteSignature = stableStringify(remoteValue)
          if (localSignature === remoteSignature) continue
          const baseValue = baseValues[identity]
          const baseSignature = baseValue ? stableStringify(baseValue) : null
          const localChanged = !baseValue || localSignature !== baseSignature
          const remoteChanged = !baseValue || remoteSignature !== baseSignature
          if (!localChanged || !remoteChanged) continue
          if (add({
            id: `${key}:${identity}`,
            key,
            identity,
            local: clone(localValue),
            remote: clone(remoteValue),
            localTime: itemTime(localValue),
            remoteTime: itemTime(remoteValue)
          })) return result
        }
        continue
      }
      const localItems = sanitizeItems(key, this.store.get(key), 'local')
      const baseMap = indexById(baseline[key])
      const remoteMap = indexById(sanitizeItems(key, remote && remote[key], 'remote'))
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
        if (add({
          id: `${key}:${identity}`,
          key,
          identity,
          local: clone(localItem),
          remote: clone(remoteItem),
          localTime: itemTime(localItem),
          remoteTime: itemTime(remoteItem)
        })) return result
      }
    }
    const settings = mergeSettings(
      sanitizeSettings(this.store.get('settings')),
      sanitizeSettings(remote && remote.settings),
      baseline.settings
    )
    for (const conflict of settings.conflicts) {
      if (add(conflict)) return result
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
    const chosen = clone(choice === 'local' ? conflict.local : conflict.remote)

    if (conflict.key === 'settings') {
      const settings = { ...(this.store.get('settings') || {}) }
      settings[conflict.setting] = chosen
      this.store.set('settings', settings)
      if (this.baseline && this.baseline.settings) this.baseline.settings[conflict.setting] = chosen
    } else if (OBJECT_KEYS.has(conflict.key)) {
      const identity = conflict.identity || itemKey(chosen)
      const current = sanitizeObject(conflict.key, this.store.get(conflict.key))
      current[identity] = chosen
      this.store.set(conflict.key, current)
      if (this.baseline && this.baseline[conflict.key]) this.baseline[conflict.key][identity] = chosen
      if (this.remoteSnapshot && this.remoteSnapshot[conflict.key]) {
        this.remoteSnapshot[conflict.key] = { ...this.remoteSnapshot[conflict.key], [identity]: chosen }
      }
    } else {
      const list = this.store.get(conflict.key)
      if (!Array.isArray(list)) return { ok: false, error: 'Geçersiz kayıt' }
      const identity = conflict.identity || itemKey(chosen)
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
    let text = null
    if (this.settings().syncProvider === 'webdav') {
      const response = await net.fetch(target, { headers: this.authHeaders() })
      if (response.status === 404) {
        this.remoteSnapshot = null
        return null
      }
      if (!response.ok) throw new Error(`WebDAV okuma hatası (${response.status})`)
      text = await response.text()
    } else {
      try {
        if (fs.statSync(target).size > MAX_PAYLOAD_BYTES) throw new Error('Senkronizasyon dosyası çok büyük')
        text = fs.readFileSync(target, 'utf8')
      } catch (error) {
        if (error.code === 'ENOENT') {
          this.remoteSnapshot = null
          return null
        }
        throw error
      }
    }
    if (!text) {
      this.remoteSnapshot = null
      return null
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_PAYLOAD_BYTES) throw new Error('Senkronizasyon paketi çok büyük')
    const parsed = sanitizeSnapshot(JSON.parse(text))
    this.remoteSnapshot = parsed
    if (parsed.deviceId && parsed.deviceId !== this.deviceId) this.remoteDeviceId = parsed.deviceId
    return parsed
  }

  async writeRemote(payload) {
    // Veri değişmediyse uzak dosyayı gereksiz yere yeniden yazma.
    if (this.remoteSnapshot && comparablePayload(this.remoteSnapshot) === comparablePayload(payload)) return false
    const target = this.targetPath()
    const body = JSON.stringify(payload, null, 2)
    if (this.settings().syncProvider === 'webdav') {
      const response = await net.fetch(target, {
        method: 'PUT',
        headers: { ...this.authHeaders(), 'content-type': 'application/json' },
        body
      })
      if (!response.ok) throw new Error(`WebDAV yazma hatası (${response.status})`)
      return true
    }
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const temp = path.join(path.dirname(target), `.${FILE_NAME}.${process.pid}.tmp`)
    fs.writeFileSync(temp, body, 'utf8')
    fs.renameSync(temp, target)
    return true
  }

  async run() {
    if (!this.settings().syncEnabled) throw new Error('Senkronizasyon kapalı')
    this.state = 'syncing'
    this.lastError = null
    this.changed()
    try {
      const remote = await this.readRemote()
      const payload = this.merge(remote)
      this.writeSkipped = !(await this.writeRemote(payload))
      this.apply(payload)
      this.remoteSnapshot = payload
      this.updateBaseline(payload)
      this.resetRetry()
      this.state = 'ok'
      this.changed()
      return this.status()
    } catch (error) {
      this.state = 'error'
      this.lastError = error.message || String(error)
      this.scheduleRetry()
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
      const payload = sanitizeSnapshot(JSON.parse(fs.readFileSync(result.filePaths[0], 'utf8')))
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
      const payload = sanitizeSnapshot(JSON.parse(plain))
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

module.exports = {
  SyncManager,
  SECRET_SETTINGS,
  KEYS,
  OBJECT_KEYS,
  SNAPSHOT_VERSION,
  itemTime,
  retryDelay,
  mergeSettings,
  sanitizeItem,
  sanitizeSnapshot,
  validSnapshot
}
