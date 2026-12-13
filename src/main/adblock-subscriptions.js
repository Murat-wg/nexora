'use strict'

/**
 * Reklam filtresi abonelikleri.
 *
 * Abonelik listeleri yalnızca kullanıcı açıkça eklediğinde veya yenilediğinde
 * HTTPS üzerinden indirilir; başlangıçta veya arka planda otomatik ağ isteği
 * yapılmaz. İndirilen kurallar yerel depoda önbelleğe alınır.
 */

const crypto = require('node:crypto')
const { isPrivateHost } = require('./http-safety')

const MAX_SUBSCRIPTIONS = 10
const MAX_URL_LENGTH = 2048
const MAX_TITLE_LENGTH = 120
const MAX_LIST_BYTES = 8 * 1024 * 1024
const MAX_SUBSCRIPTION_RULES = 25000
const MAX_TOTAL_SUBSCRIPTION_RULES = 60000
const MAX_RULE_LENGTH = 2048
const MAX_SELECTOR_LENGTH = 512

function hostnameOfUrl(value) {
  try {
    return new URL(value).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/**
 * Abonelik adresini doğrular ve normalleştirir. Yalnızca HTTPS, kimlik bilgisi
 * içermeyen ve yerel/özel ağa işaret etmeyen adresler kabul edilir.
 */
function normalizeSubscriptionUrl(input) {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (!raw) return { ok: false, error: 'Abonelik adresi gerekli' }
  if (raw.length > MAX_URL_LENGTH) return { ok: false, error: 'Abonelik adresi çok uzun' }
  let url
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, error: 'Abonelik adresi geçersiz' }
  }
  if (url.protocol !== 'https:') return { ok: false, error: 'Abonelik yalnızca HTTPS olabilir' }
  if (url.username || url.password) {
    return { ok: false, error: 'Abonelik adresinde kimlik bilgisi olamaz' }
  }
  if (!url.hostname) return { ok: false, error: 'Abonelik adresi geçersiz' }
  if (isPrivateHost(url.hostname)) {
    return { ok: false, error: 'Yerel veya özel ağ adresleri abonelik olarak kullanılamaz' }
  }
  url.hash = ''
  return { ok: true, url: url.href, host: url.hostname.replace(/^www\./, '') }
}

function sanitizeTitle(title, url) {
  const value = String(title == null ? '' : title)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TITLE_LENGTH)
  if (value) return value
  const host = hostnameOfUrl(url)
  return host || 'Filtre aboneliği'
}

function subscriptionId(url) {
  return 'sub_' + crypto.createHash('sha1').update(String(url), 'utf8').digest('hex').slice(0, 16)
}

function isSafeRule(line) {
  if (typeof line !== 'string') return false
  const value = line.trim()
  if (!value || value.length > MAX_RULE_LENGTH) return false
  if (/[\u0000\r\n]/.test(value)) return false
  if (value.startsWith('!') || value.startsWith('[')) return false
  /* Genel element kuralı (##...) desteklenir; diğer # satırları yorumdur. */
  if (value.startsWith('#') && !value.startsWith('##')) return false
  /* Desteklenmeyen genişletilmiş sözdizimi yanlış eşleşme üretmesin. */
  if (value.includes('#@#') || value.includes('#$#') || value.includes('#?#') || value.includes('#%#')) {
    return false
  }
  /* CSS enjeksiyonunu önlemek için süslü parantez ve denetim karakterleri yok. */
  if (/[{}]/.test(value)) return false
  if (value.startsWith('/') && value.endsWith('/')) return false
  const hash = value.indexOf('##')
  if (hash >= 0) {
    const selector = value.slice(hash + 2).trim()
    if (!selector || selector.length > MAX_SELECTOR_LENGTH) return false
    if (/[{}]|@import|url\s*\(|expression\s*\(|javascript:/i.test(selector)) return false
  }
  return true
}

/** Filtre listesi metnini güvenli, desteklenen kurallara ayrıştırır. */
function parseFilterList(text, options = {}) {
  if (typeof text !== 'string') {
    return { ok: false, error: 'Liste metni geçersiz', rules: [], ignored: 0, bytes: 0 }
  }
  const bytes = Buffer.byteLength(text, 'utf8')
  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : MAX_LIST_BYTES
  const maxRules = Number(options.maxRules) > 0 ? Number(options.maxRules) : MAX_SUBSCRIPTION_RULES
  if (!text.trim()) return { ok: false, error: 'Liste boş', rules: [], ignored: 0, bytes }
  if (bytes > maxBytes) {
    return { ok: false, error: 'Liste çok büyük', rules: [], ignored: 0, bytes }
  }
  if (text.includes('\u0000')) {
    return { ok: false, error: 'Liste geçersiz karakter içeriyor', rules: [], ignored: 0, bytes }
  }

  const rules = []
  const seen = new Set()
  let ignored = 0
  let truncated = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('!') || line.startsWith('[')) continue
    if (line.startsWith('#') && !line.startsWith('##')) continue
    if (!isSafeRule(line)) {
      ignored += 1
      continue
    }
    if (seen.has(line)) {
      ignored += 1
      continue
    }
    if (rules.length >= maxRules) {
      truncated = true
      break
    }
    seen.add(line)
    rules.push(line)
  }
  if (!rules.length) {
    return { ok: false, error: 'Liste kural içermiyor', rules: [], ignored, bytes }
  }
  return { ok: true, rules, ignored, truncated, bytes }
}

/**
 * Abonelik listesini indirir. `options.fetchImpl` ve `options.timeoutMs`
 * yalnızca testler için özelleştirilebilir; adres yine de HTTPS zorunludur.
 */
async function fetchFilterList(input, options = {}) {
  const normalized = normalizeSubscriptionUrl(input)
  if (!normalized.ok) return { ok: false, error: normalized.error, rules: [] }

  const source = options && typeof options === 'object' ? options : {}
  const fetchImpl = typeof source.fetchImpl === 'function'
    ? source.fetchImpl
    : (typeof fetch === 'function' ? fetch : null)
  if (!fetchImpl) return { ok: false, error: 'Abonelik indirme bu ortamda kullanılamıyor', rules: [] }

  const timeoutMs = Math.min(30000, Math.max(1000, Number(source.timeoutMs) || 15000))
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
  try {
    const response = await fetchImpl(normalized.url, {
      method: 'GET',
      headers: {
        'User-Agent': 'Nexora-AdBlock/1.0',
        Accept: 'text/plain, text/*;q=0.8, */*;q=0.5'
      },
      redirect: 'error',
      signal: controller ? controller.signal : undefined
    })
    if (!response || response.ok === false) {
      return { ok: false, error: 'Abonelik sunucusu yanıt vermedi', rules: [] }
    }
    const contentLength = Number(
      response.headers && typeof response.headers.get === 'function'
        ? response.headers.get('content-length')
        : 0
    )
    if (Number.isFinite(contentLength) && contentLength > (source.maxBytes || MAX_LIST_BYTES)) {
      return { ok: false, error: 'Abonelik listesi çok büyük', rules: [] }
    }
    const body = await response.text()
    const parsed = parseFilterList(body, source)
    if (!parsed.ok) return { ok: false, error: parsed.error, rules: [] }
    return {
      ok: true,
      url: normalized.url,
      rules: parsed.rules,
      ignored: parsed.ignored,
      truncated: !!parsed.truncated,
      bytes: parsed.bytes
    }
  } catch {
    return { ok: false, error: 'Abonelik indirilemedi', rules: [] }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Depodan okunan abonelik kayıtlarını doğrular ve sınırlar. */
function sanitizeStoredSubscriptions(list) {
  if (!Array.isArray(list)) return []
  const result = []
  const seen = new Set()
  for (const raw of list.slice(0, MAX_SUBSCRIPTIONS)) {
    if (!raw || typeof raw !== 'object') continue
    const normalized = normalizeSubscriptionUrl(raw.url)
    if (!normalized.ok) continue
    if (seen.has(normalized.url)) continue
    seen.add(normalized.url)
    const rules = Array.isArray(raw.rules)
      ? raw.rules.filter(isSafeRule).slice(0, MAX_SUBSCRIPTION_RULES)
      : []
    const updated = Number(raw.updated)
    result.push({
      id: /^sub_[a-f0-9]{16}$/.test(String(raw.id)) ? String(raw.id) : subscriptionId(normalized.url),
      url: normalized.url,
      title: sanitizeTitle(raw.title, normalized.url),
      enabled: raw.enabled !== false,
      updated: Number.isFinite(updated) && updated > 0 ? Math.floor(updated) : 0,
      rules
    })
  }
  return result
}

module.exports = {
  MAX_SUBSCRIPTIONS,
  MAX_URL_LENGTH,
  MAX_TITLE_LENGTH,
  MAX_LIST_BYTES,
  MAX_SUBSCRIPTION_RULES,
  MAX_TOTAL_SUBSCRIPTION_RULES,
  MAX_RULE_LENGTH,
  MAX_SELECTOR_LENGTH,
  normalizeSubscriptionUrl,
  sanitizeTitle,
  subscriptionId,
  isSafeRule,
  parseFilterList,
  fetchFilterList,
  sanitizeStoredSubscriptions
}
