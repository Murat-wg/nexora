'use strict'

/**
 * Bellek tasarrufu (Chrome Memory Saver benzeri) politikası.
 *
 * Mevcut sekme uykusu altyapısını (`tabSleep`, `tabSleepMinutes`) genişletir:
 *   - Dengeli mod: arka plandaki sekmeler belirlenen süre sonunda uyur.
 *   - Maksimum mod: süre en fazla 1 dakikaya iner; sistem belleği daraldığında
 *     arka plan sekmeleri beklemeden uyutulur.
 *   - Kapalı: hiçbir sekme uyumaz, uyuyanlar uyandırılır.
 *
 * Modül ağ isteği yapmaz; yalnızca saf politika/istatistik hesapları içerir.
 */

const ESTIMATED_MB_PER_TAB = 40
const PRESSURE_RATIO = 0.9
const MAXIMUM_MINUTES = 1
const MINUTES_MIN = 1
const MINUTES_MAX = 1440
const MAX_EXCEPTIONS = 200
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i

const MODES = Object.freeze({
  off: { label: 'Kapalı' },
  balanced: { label: 'Dengeli' },
  maximum: { label: 'Maksimum' }
})

/** Ayardan etkin bellek tasarrufu politikasını üretir. */
function resolve(settings = {}) {
  const enabled = settings.tabSleep !== false
  let mode = 'off'
  if (enabled) mode = settings.memorySaverMode === 'maximum' ? 'maximum' : 'balanced'
  const rawMinutes = Number(settings.tabSleepMinutes)
  let minutes = Number.isFinite(rawMinutes) && rawMinutes > 0 ? Math.floor(rawMinutes) : 5
  minutes = Math.min(MINUTES_MAX, Math.max(MINUTES_MIN, minutes))
  if (mode === 'maximum') minutes = Math.min(minutes, MAXIMUM_MINUTES)
  return {
    enabled: mode !== 'off',
    mode,
    minutes,
    pressure: settings.memorySaverPressure !== false,
    label: MODES[mode].label
  }
}

/**
 * Bekleyen sekmelerden hangilerinin uyutulacağını seçer.
 * `tabs`: [{ id, lastActiveAt }]; `pressure` doğruysa bekletmeden tümü seçilir.
 */
function planSleep({ config, tabs, now = Date.now(), pressure = false } = {}) {
  const resolved = config && config.enabled !== undefined ? config : resolve(config || {})
  if (!resolved.enabled) return { ids: [], reason: 'off', pressure: false }
  const list = Array.isArray(tabs) ? tabs : []
  const memPressure = !!(pressure && resolved.pressure)
  if (memPressure) {
    return { ids: list.map((tab) => tab.id), reason: 'pressure', pressure: true }
  }
  const cutoff = now - resolved.minutes * 60000
  const ids = []
  for (const tab of list) {
    if (!tab) continue
    if (Number(tab.lastActiveAt || 0) > cutoff) continue
    ids.push(tab.id)
  }
  return { ids, reason: 'timeout', pressure: false }
}

/** Sistem belleği kullanım oranından baskı olup olmadığını hesaplar. */
function memoryPressureFromInfo(info, ratio = PRESSURE_RATIO) {
  if (!info || !Number.isFinite(Number(info.total)) || Number(info.total) <= 0) return false
  const total = Number(info.total)
  const free = Number(info.available != null ? info.available : info.free)
  if (!Number.isFinite(free) || free < 0) return false
  const usedRatio = (total - free) / total
  return usedRatio >= ratio
}

function estimateFreedMb(sleepingCount) {
  const count = Math.max(0, Math.floor(Number(sleepingCount) || 0))
  return count * ESTIMATED_MB_PER_TAB
}

function normalizeStats(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const count = (value) => {
    const n = Math.floor(Number(value))
    return Number.isFinite(n) && n > 0 ? n : 0
  }
  return {
    slept: count(source.slept),
    woken: count(source.woken),
    lastSleepAt: count(source.lastSleepAt),
    lastWakeAt: count(source.lastWakeAt)
  }
}

function nextStats(previous, kind, now = Date.now()) {
  const stats = normalizeStats(previous)
  if (kind === 'sleep') {
    stats.slept += 1
    stats.lastSleepAt = now
  } else if (kind === 'wake') {
    stats.woken += 1
    stats.lastWakeAt = now
  } else if (kind === 'reset') {
    return { slept: 0, woken: 0, lastSleepAt: 0, lastWakeAt: 0 }
  }
  return stats
}

/** URL veya host girdisinden küçük harfli, portsuz alan adı çıkarır. */
function normalizeHost(input) {
  const raw = String(input == null ? '' : input).trim()
  if (!raw) return ''
  let host = raw
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    try {
      const u = new URL(raw)
      if (!/^(?:https?|file):$/i.test(u.protocol)) return ''
      host = u.hostname
    } catch {
      return ''
    }
  } else {
    host = raw.replace(/^\/+/, '').split(/[/?#]/)[0]
    if (!host.startsWith('[')) host = host.replace(/:\d+$/, '')
    host = host.replace(/^\[|\]$/g, '')
  }
  host = host.toLowerCase().replace(/\.+$/, '')
  if (!host || host.length > 253) return ''
  if (!HOST_RE.test(host)) return ''
  /* IP adresleri kabul edilmez; localhost tek etiket olarak kabul edilir. */
  if (host === 'localhost') return host
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')) return ''
  return host
}

/** İstisna listesini normalize eder, yinelenenleri siler ve sınırlar. */
function normalizeExceptions(list) {
  const source = Array.isArray(list) ? list : []
  const out = []
  const seen = new Set()
  for (const item of source) {
    const host = normalizeHost(typeof item === 'string' ? item : (item && item.host))
    if (!host || seen.has(host)) continue
    seen.add(host)
    out.push(host)
    if (out.length >= MAX_EXCEPTIONS) break
  }
  return out
}

function matchesException(hostOrUrl, exceptions) {
  const host = normalizeHost(hostOrUrl)
  if (!host) return false
  const list = Array.isArray(exceptions) ? exceptions : []
  for (const item of list) {
    const rule = normalizeHost(typeof item === 'string' ? item : (item && item.host))
    if (!rule) continue
    if (host === rule) return true
    if (host.endsWith('.' + rule)) return true
  }
  return false
}

function addException(list, hostOrUrl) {
  const host = normalizeHost(hostOrUrl)
  const current = normalizeExceptions(list)
  if (!host) return { ok: false, reason: 'Geçersiz alan adı', exceptions: current }
  if (current.includes(host)) return { ok: true, host, exceptions: current, already: true }
  if (current.length >= MAX_EXCEPTIONS) {
    return { ok: false, reason: 'En fazla ' + MAX_EXCEPTIONS + ' istisna eklenebilir', exceptions: current }
  }
  return { ok: true, host, exceptions: [...current, host] }
}

function removeException(list, hostOrUrl) {
  const host = normalizeHost(hostOrUrl)
  const current = normalizeExceptions(list)
  if (!host) return { ok: false, reason: 'Geçersiz alan adı', exceptions: current }
  return { ok: true, host, exceptions: current.filter((item) => item !== host) }
}

module.exports = {
  ESTIMATED_MB_PER_TAB,
  PRESSURE_RATIO,
  MAXIMUM_MINUTES,
  MINUTES_MIN,
  MINUTES_MAX,
  MODES,
  resolve,
  planSleep,
  memoryPressureFromInfo,
  estimateFreedMb,
  normalizeStats,
  nextStats,
  normalizeHost,
  normalizeExceptions,
  matchesException,
  addException,
  removeException,
  MAX_EXCEPTIONS
}
