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
  nextStats
}
