'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { isPrivateHost } = require('./http-safety')

const MAX_LIST_BYTES = 5 * 1024 * 1024
const MAX_LIST_ENTRIES = 100000
const FETCH_TIMEOUT_MS = 15000

/* HTTPS önceliğinde yalnızca sertifika ve bağlantı hatalarında HTTP'ye
   dönülür. DNS/çevrimdışı hatalarında HTTP denemesi de başarısız olacağı
   için gereksiz geri dönüş yapılmaz. */
const HTTPS_FALLBACK_CODES = new Set([
  -7, -101, -102, -109, -118, -200, -201, -202, -324, -501
])

const SKIP_UPGRADE_SUFFIXES = [
  '.localhost', '.local', '.test', '.invalid', '.example', '.onion'
]

/* Yerleşik liste için ucuz yükleme denetimleri (bkz. loadBuiltin). */
const BUILTIN_DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/
const IPV4_LITERAL = /^\d{1,3}(\.\d{1,3}){3}$/

function normalizeHost(value) {
  let text = String(value == null ? '' : value).trim().toLowerCase()
  if (!text) return ''
  text = text.replace(/^https?:\/\//i, '')
  text = text.replace(/^\/\//, '')
  text = text.replace(/^[*.]+/, '')
  text = text.replace(/[/?#].*$/, '')
  text = text.replace(/:\d+$/, '')
  text = text.replace(/\.$/, '')
  if (!text || text.length > 253) return ''
  if (text === 'localhost' || text === 'localhost.localdomain') return ''
  if (isPrivateHost(text)) return ''
  if (/^\[?[0-9a-f:]+\]?$/i.test(text) && text.includes(':')) return ''
  if (!text.includes('.')) return ''
  if (!/^[a-z0-9.-]+$/.test(text)) return ''
  const labels = text.split('.')
  if (labels.some((label) => !label || label.length > 63 || label.startsWith('-') || label.endsWith('-'))) {
    return ''
  }
  return text
}

function hostFromEntry(value) {
  let text = String(value == null ? '' : value).trim()
  if (!text || text.startsWith('#') || text.startsWith('!') || text.startsWith('//')) return ''
  if (text.startsWith('||')) {
    text = text.slice(2).split(/[\^/]/, 1)[0]
  } else {
    const hostsMatch = /^(?:0\.0\.0\.0|127\.0\.0\.1|::1?)\s+(\S+)/i.exec(text)
    if (hostsMatch) {
      text = hostsMatch[1]
    } else {
      text = text.split(/\s+/, 1)[0]
      if (/^https?:\/\//i.test(text)) {
        try {
          text = new URL(text).hostname
        } catch {
          return ''
        }
      }
    }
  }
  return normalizeHost(text)
}

function collectJSON(node, out, depth = 0) {
  if (depth > 6 || out.length >= MAX_LIST_ENTRIES) return
  if (typeof node === 'string') {
    out.push(node)
    return
  }
  if (Array.isArray(node)) {
    for (const item of node) collectJSON(item, out, depth + 1)
    return
  }
  if (node && typeof node === 'object') {
    let usedKnownKey = false
    for (const key of ['domains', 'hosts', 'entries', 'blocklist', 'items']) {
      if (node[key] !== undefined) {
        usedKnownKey = true
        collectJSON(node[key], out, depth + 1)
      }
    }
    if (usedKnownKey) return
    for (const value of Object.values(node)) {
      if (typeof value === 'string') out.push(value)
    }
  }
}

/**
 * JSON (`domains`/`hosts` dizisi) veya satır tabanlı listeyi (hosts dosyası,
 * düz alan adı, URL, `||alan^`) güvenli alan adlarına çevirir.
 */
function parseBlocklist(text) {
  const raw = String(text == null ? '' : text).replace(/^\uFEFF/, '').trim()
  if (!raw) return []

  const values = []
  if (raw.startsWith('{') || raw.startsWith('[')) {
    try {
      collectJSON(JSON.parse(raw), values)
    } catch {
      /* JSON değilse satır tabanlı ayrıştırmaya düş */
    }
  }
  if (!values.length) {
    /* Büyük listelerde spread (`push(...)`) yığın taşırır; satırlar
       döngüyle eklenir. */
    const lines = raw.split(/\r?\n/)
    for (const line of lines) values.push(line)
  }

  const domains = new Set()
  for (const value of values) {
    const host = hostFromEntry(value)
    if (host) domains.add(host)
    if (domains.size >= MAX_LIST_ENTRIES) break
  }
  return [...domains]
}

function hostMatches(host, entry) {
  const target = normalizeHost(host)
  const candidate = normalizeHost(entry)
  if (!target || !candidate) return false
  return target === candidate || target.endsWith('.' + candidate)
}

function asHostSet(values) {
  if (values instanceof Set) return values
  if (Array.isArray(values)) return new Set(values.map(normalizeHost).filter(Boolean))
  return new Set()
}

/**
 * Liste eşleşmesini döndürür. `blocked: false` sonucu güvenli olduğu
 * anlamına gelmez; yalnızca yerel listeye takılmadığını gösterir.
 */
function checkSafeBrowsing(target, options = {}) {
  const result = { blocked: false, host: '', matched: '', reason: '', bypassed: false }
  if (options.enabled === false) return result

  let parsed
  try {
    parsed = new URL(String(target == null ? '' : target))
  } catch {
    return result
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return result

  const host = normalizeHost(parsed.hostname)
  if (!host) return result
  result.host = host

  for (const entry of asHostSet(options.bypass)) {
    if (hostMatches(host, entry)) {
      result.bypassed = true
      return result
    }
  }

  const entries = asHostSet(options.entries)
  let candidate = host
  while (candidate) {
    if (entries.has(candidate)) {
      result.blocked = true
      result.matched = candidate
      result.reason = 'safe-browsing'
      return result
    }
    const dot = candidate.indexOf('.')
    if (dot < 0) break
    candidate = candidate.slice(dot + 1)
  }
  return result
}

function shouldSkipUpgrade(host) {
  if (!host) return true
  if (host.includes(':')) return true
  /* Tek etiketli host'lar (intranet, makine adı) HTTPS sertifikasına sahip
     olmadığı için yükseltilmez. */
  if (!host.includes('.')) return true
  return SKIP_UPGRADE_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix))
}

/** HTTP adresini güvenli biçimde HTTPS karşılığına çevirir. */
function upgradeToHTTPS(target, options = {}) {
  let parsed
  try {
    parsed = new URL(String(target == null ? '' : target))
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:') return null
  if (parsed.username || parsed.password) return null
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!host || shouldSkipUpgrade(host) || isPrivateHost(host)) return null
  if (parsed.port && parsed.port !== '80') return null
  if (options.skipHosts) {
    for (const entry of asHostSet(options.skipHosts)) {
      if (hostMatches(host, entry)) return null
    }
  }
  const next = new URL(parsed.href)
  next.protocol = 'https:'
  if (next.port === '80') next.port = ''
  return next.href
}

/** İsteğe bağlı tehdit listesi adresini doğrular. */
function validateListURL(raw, options = {}) {
  const text = String(raw == null ? '' : raw).trim()
  if (!text) return { ok: false, error: 'Liste adresi boş' }
  let parsed
  try {
    parsed = new URL(text)
  } catch {
    return { ok: false, error: 'Liste adresi geçersiz' }
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Liste adresi yalnızca https:// olabilir' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Liste adresi kullanıcı bilgisi içeremez' }
  }
  if (isPrivateHost(parsed.hostname) && options.allowLocal !== true) {
    return { ok: false, error: 'Özel/yerel ağ adresi kullanılamaz' }
  }
  return { ok: true, url: parsed.toString() }
}

class SafeBrowsingManager extends EventEmitter {
  constructor(store, options = {}) {
    super()
    this.store = store
    this.builtinFile = options.builtinFile || path.join(__dirname, '..', 'store', 'safe-browsing.json')
    this.cacheFile = options.cacheFile || path.join(path.dirname(store.file), 'safe-browsing-cache.json')
    this.fetchImpl = typeof options.fetch === 'function' ? options.fetch : null
    this.builtin = new Set()
    this.builtinLoaded = false
    this.remote = new Set()
    this.merged = null
    this.source = ''
    this.updatedAt = 0
    this.error = ''
    this.refreshTimer = null
    this.refreshInterval = null
    this.loadCache()
  }

  settings() {
    return this.store.get('settings') || {}
  }

  enabled() {
    return this.settings().safeBrowsing !== false
  }

  httpsUpgradeEnabled() {
    return this.settings().httpsUpgrade !== false
  }

  allDomains() {
    this.ensureBuiltin()
    if (!this.merged) {
      this.merged = new Set(this.builtin)
      for (const host of this.remote) this.merged.add(host)
    }
    return this.merged
  }

  /* Yerleşik liste ilk sorguda yüklenir; açılış yolu beklemez
     (100.000 kayıtlık liste ~70 ms). */
  ensureBuiltin() {
    if (this.builtinLoaded) return
    this.builtinLoaded = true
    this.loadBuiltin()
  }

  count() {
    return this.allDomains().size
  }

  isBlocked(url, options = {}) {
    return this.check(url, options).blocked
  }

  check(url, options = {}) {
    return checkSafeBrowsing(url, {
      entries: this.allDomains(),
      enabled: this.enabled(),
      bypass: options.bypass
    })
  }

  upgrade(url, skipHosts) {
    if (!this.httpsUpgradeEnabled()) return null
    return upgradeToHTTPS(url, { skipHosts })
  }

  shouldFallback(code) {
    return HTTPS_FALLBACK_CODES.has(Number(code))
  }

  status() {
    this.ensureBuiltin()
    const settings = this.settings()
    return {
      enabled: this.enabled(),
      httpsUpgrade: this.httpsUpgradeEnabled(),
      domains: this.count(),
      builtin: this.builtin.size,
      remote: this.remote.size,
      source: this.source,
      updatedAt: this.updatedAt,
      listUrl: typeof settings.safeBrowsingListUrl === 'string' ? settings.safeBrowsingListUrl : '',
      error: this.error
    }
  }

  /* Yerleşik liste üretilirken normalize edildiği için yükleme sırasında
     yalnızca ucuz sözdizimi denetimi yapılır; tam `hostFromEntry`
     ayrıştırması 100.000 kayıtta ~200 ms'ye mal oluyordu. Özel/yerel
     IPv4 adresleri ve büyük/küçük harf dışı girdiler elenir. */
  loadBuiltin() {
    try {
      const data = JSON.parse(fs.readFileSync(this.builtinFile, 'utf8'))
      /* Yalnızca `domains` dizisi bloklanır; metadata (kaynak adları, lisans
         notları, güncelleme adresleri) asla blok listesine karışmaz —
         aksi halde kaynak URL'lerinin alan adları da engellenirdi. */
      const list = Array.isArray(data) ? data : (Array.isArray(data.domains) ? data.domains : null)
      const set = new Set()
      if (list) {
        for (const item of list) {
          if (typeof item !== 'string' || item.length > 253) continue
          /* Yalnızca özel/yerel IPv4 adresleri elenir; genel IP'li
             tehdit kayıtları korunur (üretim sırasında da aynı özel
             filtre uygulanmıştı). */
          if (IPV4_LITERAL.test(item) && isPrivateHost(item)) continue
          if (BUILTIN_DOMAIN.test(item)) set.add(item)
        }
      }
      this.builtin = set
    } catch {
      this.builtin = new Set()
    }
    this.builtinLoaded = true
    this.merged = null
  }

  loadCache() {
    try {
      const data = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'))
      if (!data || !Array.isArray(data.domains)) return
      this.remote = new Set(parseBlocklist(JSON.stringify(data.domains)))
      this.source = typeof data.source === 'string' ? data.source : ''
      this.updatedAt = Number(data.updatedAt) || 0
      this.merged = null
    } catch {
      /* önbellek yok veya bozuk */
    }
  }

  saveCache() {
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true })
      fs.writeFileSync(this.cacheFile, JSON.stringify({
        version: 1,
        source: this.source,
        updatedAt: this.updatedAt,
        domains: [...this.remote]
      }, null, 2), 'utf8')
    } catch (err) {
      console.error('[nexora] güvenli gezinme önbelleği yazılamadı:', err.message)
    }
  }

  clearRemote() {
    this.remote = new Set()
    this.merged = null
    this.source = ''
    this.updatedAt = 0
    this.error = ''
    this.saveCache()
  }

  async refresh() {
    const settings = this.settings()
    const raw = typeof settings.safeBrowsingListUrl === 'string' ? settings.safeBrowsingListUrl.trim() : ''

    /* Adres kaldırıldıysa uzak liste de kaldırılır; yerleşik liste kalır. */
    if (!raw) {
      this.clearRemote()
      const status = this.status()
      this.emit('changed', status)
      return { ok: true, cleared: true, status }
    }

    const valid = validateListURL(raw, { allowLocal: settings.allowLocalNetworkRequests === true })
    if (!valid.ok) {
      this.error = valid.error
      const status = this.status()
      this.emit('changed', status)
      return { ok: false, error: valid.error, status }
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    try {
      const fetchFn = this.fetchImpl || (typeof fetch === 'function' ? fetch : null)
      if (!fetchFn) throw new Error('Ağ istemcisi kullanılamıyor')
      const response = await fetchFn(valid.url, {
        signal: controller.signal,
        redirect: 'follow',
        headers: { accept: 'application/json, text/plain;q=0.9, */*;q=0.1' }
      })
      if (!response || !response.ok) {
        throw new Error('Liste alınamadı (HTTP ' + (response ? response.status : '?') + ')')
      }
      const finalCheck = validateListURL(response.url || valid.url, {
        allowLocal: settings.allowLocalNetworkRequests === true
      })
      if (!finalCheck.ok) throw new Error('Liste adresi güvenli değil: ' + finalCheck.error)

      const header = response.headers && typeof response.headers.get === 'function'
        ? Number(response.headers.get('content-length') || 0)
        : 0
      if (Number.isFinite(header) && header > MAX_LIST_BYTES) {
        throw new Error('Liste 5 MB sınırını aşıyor')
      }
      const text = await response.text()
      if (typeof text !== 'string') throw new Error('Liste okunamadı')
      if (Buffer.byteLength(text, 'utf8') > MAX_LIST_BYTES) {
        throw new Error('Liste 5 MB sınırını aşıyor')
      }
      const domains = parseBlocklist(text)
      if (!domains.length) throw new Error('Liste geçerli alan adı içermiyor')

      this.remote = new Set(domains)
      this.merged = null
      this.source = valid.url
      this.updatedAt = Date.now()
      this.error = ''
      this.saveCache()
      const status = this.status()
      this.emit('changed', status)
      return { ok: true, status, domains: domains.length }
    } catch (err) {
      const message = err && err.name === 'AbortError'
        ? 'Liste isteği zaman aşımına uğradı'
        : (err && err.message ? err.message : String(err))
      this.error = message
      const status = this.status()
      this.emit('changed', status)
      return { ok: false, error: message, status }
    } finally {
      clearTimeout(timer)
    }
  }

  configure() {
    const raw = this.settings().safeBrowsingListUrl
    if (!raw || typeof raw !== 'string' || !raw.trim()) this.clearRemote()
    this.schedule()
  }

  schedule() {
    this.stopSchedule()
    const settings = this.settings()
    const raw = typeof settings.safeBrowsingListUrl === 'string' ? settings.safeBrowsingListUrl.trim() : ''
    if (!raw || settings.safeBrowsing === false) return
    const run = () => {
      this.refresh().catch((err) => {
        console.error('[nexora] güvenli gezinme listesi yenilenemedi:', err.message || err)
      })
    }
    this.refreshTimer = setTimeout(run, 30000)
    if (this.refreshTimer.unref) this.refreshTimer.unref()
    this.refreshInterval = setInterval(run, 24 * 60 * 60 * 1000)
    if (this.refreshInterval.unref) this.refreshInterval.unref()
  }

  stopSchedule() {
    if (this.refreshTimer) clearTimeout(this.refreshTimer)
    if (this.refreshInterval) clearInterval(this.refreshInterval)
    this.refreshTimer = null
    this.refreshInterval = null
  }

  close() {
    this.stopSchedule()
    this.removeAllListeners()
  }
}

SafeBrowsingManager.MAX_LIST_BYTES = MAX_LIST_BYTES
SafeBrowsingManager.MAX_LIST_ENTRIES = MAX_LIST_ENTRIES

module.exports = {
  SafeBrowsingManager,
  parseBlocklist,
  checkSafeBrowsing,
  upgradeToHTTPS,
  validateListURL,
  normalizeHost,
  hostMatches,
  shouldSkipUpgrade,
  HTTPS_FALLBACK_CODES,
  MAX_LIST_BYTES,
  MAX_LIST_ENTRIES
}
