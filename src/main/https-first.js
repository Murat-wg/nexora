'use strict'

/**
 * HTTPS-First kalıcı alan adı istisnaları.
 *
 * Kullanıcı "HTTP ile devam et" dediğinde alan adı zaman damgalı bir istisna
 * olarak saklanır; süre dolunca istisna kendiliğinden düşer ve adres yeniden
 * HTTPS ile denenir. Sıkı modda (`httpsUpgradeStrict`) HTTPS başarısız olan
 * siteler otomatik HTTP'ye düşürülmez; kullanıcıya uyarı sayfası gösterilir.
 *
 * Bu modül ağ isteği yapmaz; yalnızca saf veri dönüşümleri içerir.
 */

const DEFAULT_TTL_DAYS = 7
const MAX_TTL_DAYS = 365
const MAX_EXCEPTIONS = 200

const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i

/** Host veya URL girdisinden küçük harfli, portsuz alan adı çıkarır. */
function normalizeHost(input) {
  const raw = String(input == null ? '' : input).trim()
  if (!raw) return ''
  let host = raw
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    try {
      host = new URL(raw).hostname
    } catch {
      return ''
    }
  } else {
    /* Port ve yol kısmını at, köşeli parantezleri kaldır. */
    host = raw.replace(/^\/+/, '').split(/[/?#]/)[0]
    if (!host.startsWith('[')) host = host.replace(/:\d+$/, '')
    host = host.replace(/^\[|\]$/g, '')
  }
  host = host.toLowerCase().replace(/\.+$/, '')
  if (!host || host.length > 253) return ''
  if (!HOST_RE.test(host)) return ''
  /* IP adresleri zaten HTTPS yükseltmesine tabi değildir; istisna tutulmaz. */
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')) return ''
  return host
}

function normalizeTtlDays(value) {
  if (value === 0 || value === '0' || value === null || value === undefined) {
    /* Tanımsız değer varsayılan süreyi kullanır; 0 kalıcı istisnadır. */
    return value === 0 || value === '0' ? 0 : DEFAULT_TTL_DAYS
  }
  const days = Math.floor(Number(value))
  if (!Number.isFinite(days) || days < 0) return DEFAULT_TTL_DAYS
  return Math.min(MAX_TTL_DAYS, days)
}

/** Süresi dolmuş, geçersiz ve yinelenen kayıtları temizler. */
function pruneExceptions(list, now = Date.now()) {
  const source = Array.isArray(list) ? list : []
  const byHost = new Map()
  for (const item of source) {
    if (!item || typeof item !== 'object') continue
    const host = normalizeHost(item.host)
    if (!host) continue
    const expiresAt = Number(item.expiresAt)
    if (!Number.isFinite(expiresAt) || expiresAt < 0) continue
    if (expiresAt !== 0 && expiresAt <= now) continue
    const previous = byHost.get(host)
    if (!previous || previous.expiresAt === 0 || (expiresAt !== 0 && expiresAt > previous.expiresAt)) {
      byHost.set(host, { host, expiresAt: Math.round(expiresAt) })
    }
  }
  const entries = [...byHost.values()]
    .sort((a, b) => {
      if (a.expiresAt === 0 && b.expiresAt === 0) return 0
      if (a.expiresAt === 0) return -1
      if (b.expiresAt === 0) return 1
      return b.expiresAt - a.expiresAt
    })
    .slice(0, MAX_EXCEPTIONS)
  return entries
}

/** Alan adı (veya alt alan adı) için etkin istisna var mı? */
function isExcepted(host, list, now = Date.now()) {
  const target = normalizeHost(host)
  if (!target) return false
  const entries = pruneExceptions(list, now)
  for (const entry of entries) {
    if (target === entry.host) return true
    if (target.endsWith('.' + entry.host)) return true
  }
  return false
}

/** Yeni istisna ekler veya aynı alan adının süresini günceller. */
function addException(list, host, options = {}) {
  const normalized = normalizeHost(host)
  if (!normalized) return { ok: false, error: 'Geçersiz alan adı', list: pruneExceptions(list, options.now) }
  const now = Number.isFinite(options.now) ? Number(options.now) : Date.now()
  const ttlDays = normalizeTtlDays(options.ttlDays)
  const expiresAt = ttlDays === 0 ? 0 : now + ttlDays * 24 * 60 * 60 * 1000
  const entry = { host: normalized, expiresAt: Math.round(expiresAt) }
  const entries = pruneExceptions(list, now).filter((item) => item.host !== normalized)
  entries.unshift(entry)
  return { ok: true, entry, list: entries.slice(0, MAX_EXCEPTIONS) }
}

/** Alan adının istisnasını (ve alt alan adlarını kapsayan kaydı) kaldırır. */
function removeException(list, host, options = {}) {
  const normalized = normalizeHost(host)
  if (!normalized) return pruneExceptions(list, options.now)
  const now = Number.isFinite(options.now) ? Number(options.now) : Date.now()
  return pruneExceptions(list, now).filter((item) => item.host !== normalized)
}

/** Görünen alan adlarını ayarlar arayüzü için özetler. */
function describeExceptions(list, now = Date.now()) {
  return pruneExceptions(list, now).map((entry) => ({
    host: entry.host,
    expiresAt: entry.expiresAt,
    permanent: entry.expiresAt === 0
  }))
}

module.exports = {
  DEFAULT_TTL_DAYS,
  MAX_TTL_DAYS,
  MAX_EXCEPTIONS,
  normalizeHost,
  normalizeTtlDays,
  pruneExceptions,
  isExcepted,
  addException,
  removeException,
  describeExceptions
}
