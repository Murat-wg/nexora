'use strict'

const crypto = require('node:crypto')

const STORE_KEY = 'savedSessions'
const MAX_TABS = 200
const MAX_WINDOWS = 10
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'nexora:', 'file:'])

function newId() {
  try {
    return crypto.randomUUID()
  } catch {
    return `${Date.now().toString(36)}-${crypto.randomBytes(8).toString('hex')}`
  }
}

function cleanText(value, max) {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, max)
}

/** Güvenli olmayan adresleri atar; kalan sekmeleri sınırlar. */
function sanitizeTabs(tabs, limit = MAX_TABS) {
  const out = []
  for (const tab of Array.isArray(tabs) ? tabs : []) {
    if (out.length >= limit) break
    if (!tab || typeof tab !== 'object') continue
    const raw = cleanText(tab.url, 4096)
    if (!raw) continue
    try {
      const url = new URL(raw)
      if (!ALLOWED_PROTOCOLS.has(url.protocol)) continue
      out.push({
        url: raw,
        title: cleanText(tab.title, 200),
        groupId: tab.groupId == null ? null : cleanText(String(tab.groupId), 80),
        pinned: !!tab.pinned
      })
    } catch {
      continue
    }
  }
  return out
}

/** Pencereleri ve içindeki sekmeleri toplam sekme sınırıyla birlikte temizler. */
function sanitizeWindows(windows) {
  const out = []
  let used = 0
  for (const window of (Array.isArray(windows) ? windows : []).slice(0, MAX_WINDOWS)) {
    if (!window || typeof window !== 'object') continue
    const room = MAX_TABS - used
    if (room <= 0) break
    const tabs = sanitizeTabs(window.tabs, room)
    if (!tabs.length) continue
    used += tabs.length
    out.push({
      tabs,
      activeIndex: Math.min(Math.max(0, Number(window.activeIndex) || 0), tabs.length - 1)
    })
  }
  return { windows: out, tabs: out.flatMap((window) => window.tabs) }
}

function sanitizeGroups(groups) {
  if (!Array.isArray(groups)) return []
  return groups.filter((group) => group && typeof group === 'object').map((group) => ({
    id: group.id == null ? null : String(group.id),
    name: cleanText(group.name, 120),
    color: typeof group.color === 'string' ? group.color.slice(0, 40) : '',
    collapsed: !!group.collapsed
  }))
}

/** Kaydedilmiş oturumları ve çalışma alanlarını yönetir. */
class SessionManager {
  constructor(store) {
    this.store = store
  }

  _all() {
    try {
      const data = this.store.get(STORE_KEY, [])
      return Array.isArray(data) ? data.filter((item) => item && typeof item === 'object') : []
    } catch {
      return []
    }
  }

  _save(items) {
    try {
      this.store.set(STORE_KEY, items)
      return true
    } catch {
      return false
    }
  }

  _normalize(source, id) {
    const now = Date.now()
    const created = Number(source.createdAt) || now
    const structured = sanitizeWindows(source.windows)
    const tabs = structured.windows.length ? structured.tabs : sanitizeTabs(source.tabs)
    return {
      id,
      name: cleanText(source.name, 120) || 'Oturum',
      createdAt: created,
      updatedAt: Number(source.updatedAt) || created,
      tabs,
      windows: structured.windows,
      groups: sanitizeGroups(source.groups),
      activeIndex: Math.min(Math.max(0, Number(source.activeIndex) || 0), Math.max(0, tabs.length - 1)),
      source: cleanText(source.source, 40),
      workspace: !!source.workspace,
      time: Number(source.time) || now
    }
  }

  list() {
    try {
      return this._all().map((item) => ({
        id: String(item.id == null ? '' : item.id),
        name: cleanText(item.name, 120),
        createdAt: Number(item.createdAt) || 0,
        updatedAt: Number(item.updatedAt) || 0,
        count: Array.isArray(item.tabs) ? item.tabs.length : 0,
        windowCount: Array.isArray(item.windows) && item.windows.length ? item.windows.length : (Array.isArray(item.tabs) && item.tabs.length ? 1 : 0),
        source: cleanText(item.source, 40),
        workspace: !!item.workspace
      }))
    } catch {
      return []
    }
  }

  /** Geçerli pencere durumundan yeni bir oturum kaydeder. */
  save(name, current, opts = {}) {
    try {
      if (!current || !Array.isArray(current.tabs)) return null
      const now = Date.now()
      const record = this._normalize({
        name,
        createdAt: now,
        updatedAt: now,
        tabs: current.tabs,
        groups: current.groups,
        workspace: !!(opts && opts.workspace),
        time: current.time == null ? now : current.time
      }, newId())
      const items = this._all()
      items.push(record)
      return this._save(items) ? record : null
    } catch {
      return null
    }
  }

  open(id) {
    try {
      const target = String(id)
      const record = this._all().find((item) => String(item.id) === target)
      return record ? JSON.parse(JSON.stringify(record)) : null
    } catch {
      return null
    }
  }

  rename(id, name) {
    try {
      const title = cleanText(name, 120)
      if (!title) return false
      const items = this._all()
      const target = String(id)
      const record = items.find((item) => String(item.id) === target)
      if (!record) return false
      record.name = title
      record.updatedAt = Date.now()
      return this._save(items)
    } catch {
      return false
    }
  }

  remove(id) {
    try {
      const target = String(id)
      const items = this._all().filter((item) => String(item.id) !== target)
      return this._save(items)
    } catch {
      return false
    }
  }

  export(id) {
    try {
      const record = this.open(id)
      return record ? JSON.stringify(record, null, 2) : ''
    } catch {
      return ''
    }
  }

  /** JSON oturum dosyasını içeri aktarır; id çakışırsa yeni id üretir. */
  import(json) {
    try {
      const parsed = typeof json === 'string' ? JSON.parse(json) : json
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.tabs)) {
        return { ok: false, id: null, error: 'Geçersiz oturum dosyası' }
      }
      const items = this._all()
      let id = cleanText(parsed.id, 120)
      if (!id || items.some((item) => String(item.id) === id)) id = newId()
      const record = this._normalize(parsed, id)
      items.push(record)
      if (!this._save(items)) return { ok: false, id: null, error: 'Oturum kaydedilemedi' }
      return { ok: true, id, error: '' }
    } catch {
      return { ok: false, id: null, error: 'Oturum dosyası okunamadı' }
    }
  }
}

module.exports = { SessionManager, sanitizeTabs, sanitizeWindows, ALLOWED_PROTOCOLS, MAX_TABS, MAX_WINDOWS }
