'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { EventEmitter } = require('node:events')
const { app, net } = require('electron')

const SUGGEST_CACHE_MS = 10 * 60 * 1000

function normalizeURL(input) {
  let value = String(input || '').trim()
  if (!value) throw new Error('Adres girilmedi')
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = 'https://' + value
  const parsed = new URL(value)
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Yalnızca http/https siteleri yüklenebilir')
  return parsed.href
}

function manifestLink(html) {
  const link = /<link\b[^>]*rel\s*=\s*["']?manifest["']?[^>]*>/i.exec(String(html || ''))
  if (!link) return null
  const quoted = /href\s*=\s*["']([^"']+)["']/i.exec(link[0])
  if (quoted) return quoted[1]
  const bare = /href\s*=\s*([^\s>]+)/i.exec(link[0])
  return bare ? bare[1].replace(/["']/g, '') : null
}

/** Yalnızca saklanmış http(s) adreslerini kabul eder; güvensiz adreslere geçilemez. */
function safeHttpUrl(input, base) {
  try {
    const parsed = base ? new URL(String(input), base) : new URL(String(input))
    if (!['http:', 'https:'].includes(parsed.protocol)) return null
    return parsed.href
  } catch {
    return null
  }
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    const result = {}
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue
      result[key] = canonical(value[key])
    }
    return result
  }
  return value === undefined ? null : value
}

function manifestHash(manifest) {
  return crypto.createHash('sha1').update(JSON.stringify(canonical(manifest && typeof manifest === 'object' ? manifest : {}))).digest('hex')
}

function parsedManifest(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}

async function fetchText(url, timeout = 15000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const response = await net.fetch(url, { signal: controller.signal })
    if (!response.ok) throw new Error(`İstek başarısız (${response.status})`)
    return await response.text()
  } finally {
    clearTimeout(timer)
  }
}

async function fetchBuffer(url, timeout = 15000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const response = await net.fetch(url, { signal: controller.signal })
    if (!response.ok) throw new Error(`İstek başarısız (${response.status})`)
    return Buffer.from(await response.arrayBuffer())
  } finally {
    clearTimeout(timer)
  }
}

function bestIcon(icons, base) {
  if (!Array.isArray(icons) || !icons.length) return null
  const sorted = [...icons].sort((a, b) => (Number(b.sizes && b.sizes.split('x')[0]) || 0) - (Number(a.sizes && a.sizes.split('x')[0]) || 0))
  const icon = sorted.find((item) => item && item.src) || null
  if (!icon) return null
  try { return new URL(icon.src, base).href } catch { return null }
}

function cacheExtension(url) {
  let pathname = ''
  try { pathname = new URL(url).pathname } catch { return '' }
  const match = /\.(png|jpe?g|gif|webp|ico|svg|json|webmanifest|html?)$/i.exec(pathname)
  return match ? '.' + match[1].toLowerCase().replace('jpeg', 'jpg') : ''
}

/** Site manifest'ini okuyup uygulama olarak kaydeder ve ayrı uygulama penceresinde açar. */
class PWAManager extends EventEmitter {
  constructor(store, ctxRef) {
    super()
    this.store = store
    this.ctxRef = ctxRef
    this.suggestCache = new Map()
  }

  list() {
    const apps = this.store.get('pwaApps', [])
    return Array.isArray(apps) ? apps.map((app) => ({ ...app })) : []
  }

  changed() {
    this.emit('changed', this.list())
  }

  save(list) {
    this.store.set('pwaApps', list)
    this.changed()
    return this.list()
  }

  async install(input) {
    const url = normalizeURL(input)
    const html = await fetchText(url)
    const href = manifestLink(html)
    let manifestUrl = null
    let manifest = {}
    if (href) {
      manifestUrl = safeHttpUrl(href, url)
      if (manifestUrl) {
        try {
          manifest = parsedManifest(JSON.parse(await fetchText(manifestUrl))) || {}
        } catch {
          manifest = {}
        }
      }
    }
    const parsed = new URL(url)
    const startURL = safeHttpUrl(manifest.start_url, url) || url
    const scope = safeHttpUrl(manifest.scope, url) || parsed.origin + '/'
    const now = Date.now()
    const app = {
      id: crypto.createHash('sha1').update(startURL).digest('hex').slice(0, 16),
      name: String(manifest.name || manifest.short_name || parsed.hostname).slice(0, 80),
      startUrl: startURL,
      scope,
      themeColor: manifest.theme_color || null,
      iconUrl: bestIcon(manifest.icons, manifestUrl || url),
      manifestUrl,
      manifestHash: manifestHash(manifest),
      version: String(manifest.version || '1'),
      installedAt: now,
      updatedAt: now
    }
    const list = this.list().filter((item) => item.id !== app.id)
    list.unshift(app)
    this.save(list)
    return { ok: true, app }
  }

  remove(id) {
    return this.save(this.list().filter((app) => app.id !== id))
  }

  launch(id) {
    const app = this.list().find((item) => item.id === id)
    if (!app) return false
    const ctx = typeof this.ctxRef === 'function' ? this.ctxRef() : this.ctxRef
    if (!ctx || !ctx.createWindow) return false
    ctx.createWindow({
      url: app.startUrl,
      appMode: true,
      appName: app.name,
      appScope: app.scope,
      bounds: { width: 1100, height: 760 }
    })
    return true
  }

  /** Saklı manifest adresini yeniden okuyup sürüm/hash değişimini kontrol eder. */
  async checkUpdates(id) {
    try {
      const current = this.list().find((item) => item.id === id)
      if (!current) return { ok: false, available: false, error: 'Uygulama bulunamadı' }
      const currentVersion = String(current.version || '1')
      let manifestUrl = safeHttpUrl(current.manifestUrl)
      if (!manifestUrl) {
        const pageUrl = safeHttpUrl(current.startUrl)
        if (!pageUrl) return { ok: false, available: false, error: 'Geçersiz adres' }
        const href = manifestLink(await fetchText(pageUrl, 10000))
        manifestUrl = href ? safeHttpUrl(href, pageUrl) : null
        if (!manifestUrl) return { ok: false, available: false, error: 'Manifest bulunamadı' }
      }
      const manifest = parsedManifest(JSON.parse(await fetchText(manifestUrl, 10000)))
      if (!manifest) throw new Error('Geçersiz manifest')
      const hash = manifestHash(manifest)
      const version = String(manifest.version || '1')
      if (hash === String(current.manifestHash || '') && version === currentVersion) {
        return { ok: true, available: false, current: currentVersion, latest: currentVersion, name: current.name, manifest, error: null }
      }
      const name = String(manifest.name || manifest.short_name || current.name || '').slice(0, 80)
      const pendingUpdate = {
        version,
        manifestHash: hash,
        name,
        manifestUrl,
        iconUrl: bestIcon(manifest.icons, manifestUrl),
        themeColor: manifest.theme_color || null,
        scope: safeHttpUrl(manifest.scope, manifestUrl) || current.scope,
        startUrl: safeHttpUrl(manifest.start_url, manifestUrl) || current.startUrl,
        manifest,
        foundAt: Date.now()
      }
      const list = this.list().map((item) => item.id === id ? { ...item, pendingUpdate } : item)
      this.store.set('pwaApps', list)
      return { ok: true, available: true, current: currentVersion, latest: version, name, manifest }
    } catch (error) {
      return { ok: false, available: false, error: error.message || String(error) }
    }
  }

  /** Bekleyen manifest güncellemesini uygular. */
  async applyUpdate(id) {
    try {
      const list = this.list()
      const index = list.findIndex((item) => item.id === id)
      if (index < 0) return { ok: false, error: 'Uygulama bulunamadı' }
      const current = list[index]
      const pending = current.pendingUpdate
      if (!pending || typeof pending !== 'object') return { ok: false, error: 'Güncelleme bulunamadı' }
      const updated = {
        ...current,
        name: pending.name || current.name,
        version: String(pending.version || current.version || '1'),
        manifestHash: pending.manifestHash || current.manifestHash,
        iconUrl: pending.iconUrl || current.iconUrl || null,
        themeColor: pending.themeColor !== undefined ? pending.themeColor : current.themeColor,
        scope: safeHttpUrl(pending.scope) || current.scope,
        startUrl: safeHttpUrl(pending.startUrl) || current.startUrl,
        manifestUrl: safeHttpUrl(pending.manifestUrl) || current.manifestUrl,
        updatedAt: Date.now()
      }
      delete updated.pendingUpdate
      list[index] = updated
      this.save(list)
      return { ok: true, app: { ...updated } }
    } catch (error) {
      return { ok: false, error: error.message || String(error) }
    }
  }

  /** Start sayfası, manifest ve simgeyi kullanıcı veri dizini altındaki önbelleğe yazar. */
  async precache(id) {
    const safeId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)
    if (!safeId) return { ok: false, cached: [], error: 'Geçersiz uygulama kimliği' }
    try {
      const current = this.list().find((item) => item.id === id)
      if (!current) return { ok: false, cached: [], error: 'Uygulama bulunamadı' }
      const urls = [...new Set([current.startUrl, current.manifestUrl, current.iconUrl].map((value) => safeHttpUrl(value)).filter(Boolean))]
      if (!urls.length) return { ok: false, cached: [], error: 'Önbelleğe alınacak adres yok' }
      const directory = path.join(app.getPath('userData'), 'PWACache', safeId)
      fs.mkdirSync(directory, { recursive: true })
      const results = await Promise.allSettled(urls.map(async (url) => {
        const body = await fetchBuffer(url, 15000)
        const fileName = crypto.createHash('sha1').update(url).digest('hex') + cacheExtension(url)
        fs.writeFileSync(path.join(directory, fileName), body)
        return url
      }))
      const cached = results.filter((result) => result.status === 'fulfilled').map((result) => result.value)
      if (!cached.length) return { ok: false, cached: [], error: 'Önbelleğe alma başarısız' }
      const list = this.list().map((item) => item.id === id ? { ...item, cachedUrls: cached, cachedAt: Date.now() } : item)
      this.save(list)
      return { ok: true, cached, error: null }
    } catch (error) {
      return { ok: false, cached: [], error: error.message || String(error) }
    }
  }

  cacheStatus(id) {
    const current = this.list().find((item) => item.id === id)
    return {
      cachedAt: Number(current && current.cachedAt) || null,
      count: Array.isArray(current && current.cachedUrls) ? current.cachedUrls.length : 0
    }
  }

  /** Kurulabilirlik ipucu; hiçbir koşulda hata fırlatmaz ve bildirim göndermez. */
  async suggest(url) {
    try {
      const normalized = normalizeURL(url)
      const settings = this.store.get('settings') || {}
      if (settings.pwaSuggestions === false) return null
      const origin = new URL(normalized).origin
      const cached = this.suggestCache.get(origin)
      if (cached && Date.now() - cached.at < SUGGEST_CACHE_MS) return cached.result ? { ...cached.result } : null
      const remember = (result) => {
        this.suggestCache.set(origin, { at: Date.now(), result })
        return result ? { ...result } : null
      }
      const html = await fetchText(normalized, 5000)
      const href = manifestLink(html)
      if (!href) return remember(null)
      const manifestUrl = safeHttpUrl(href, normalized)
      if (!manifestUrl) return remember(null)
      const manifest = parsedManifest(JSON.parse(await fetchText(manifestUrl, 5000)))
      if (!manifest || !(manifest.name || manifest.short_name)) return remember(null)
      return remember({
        ok: true,
        url: normalized,
        manifestUrl,
        name: String(manifest.name || manifest.short_name).slice(0, 80),
        iconUrl: bestIcon(manifest.icons, manifestUrl)
      })
    } catch {
      return null
    }
  }
}

module.exports = { PWAManager, normalizeURL, manifestLink }
