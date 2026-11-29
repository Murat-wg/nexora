'use strict'

/**
 * Chrome/Edge veri içe aktarma yardımcıları (ana süreç).
 * Yer imleri JSON, geçmiş SQLite ve oturum dosyaları desteklenir.
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')

const LOG = '[nexora] içe aktarma:'
const MAX_BOOKMARKS = 5000
const MAX_HISTORY = 6000
const MAX_SESSION_FILES = 50
const MAX_SESSION_URLS = 10000
const URL_TEXT = /https?:\/\/[^\s"'<>\\`\u0000-\u001f\u007f]+/gi

let dialog = null
try {
  dialog = require('electron').dialog
} catch {
  /* Node test ortamında electron modülü yol dizesi döndürür */
}

const { readTables, chromeTime } = require('./sqlite-lite')
const { parseSessionFile, toSessionRecord } = require('./session-import')

function logError(where, err) {
  console.error(LOG, where + ':', err && err.message ? err.message : err)
}

function failure(err) {
  return { ok: false, added: 0, error: err && err.message ? err.message : String(err) }
}

function cancelled() {
  return { ok: false, cancelled: true, error: null }
}

function label(provider) {
  return provider === 'edge' ? 'Edge' : 'Chrome'
}

function count(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

/** Validate/normalize an http(s) URL; return null for anything else. */
function cleanURL(raw) {
  if (typeof raw !== 'string') return null
  let text = raw.trim().replace(/[\u0000\uFFFD]+$/, '').replace(/[.,;:!?)\]"'`]+$/, '')
  if (!text || text.length >= 2048 || !/^https?:\/\//i.test(text)) return null
  try {
    const url = new URL(text)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) return null
    return url.href
  } catch {
    return null
  }
}

/** Convert a Chrome/Edge Bookmarks JSON document to Nexora bookmark rows. */
function parseBookmarksJSON(text) {
  const data = typeof text === 'string' ? JSON.parse(text) : text
  if (!data || typeof data !== 'object' || !data.roots || typeof data.roots !== 'object') {
    throw new Error('Bookmarks JSON kökleri (roots) bulunamadı')
  }
  const out = []
  const seen = new Set()

  function walk(node) {
    if (!node || typeof node !== 'object') return
    if (node.type !== 'folder' && (node.type === 'url' || typeof node.url === 'string')) {
      const url = cleanURL(node.url)
      if (url && !seen.has(url) && out.length < MAX_BOOKMARKS) {
        seen.add(url)
        const time = chromeTime(node.date_added)
        out.push({
          id: crypto.randomUUID(),
          url,
          title: String(node.name || url).slice(0, 500),
          time: time === null ? Date.now() : time
        })
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child)
    }
  }

  for (const key of ['bookmark_bar', 'other', 'synced']) {
    if (data.roots[key]) walk(data.roots[key])
  }
  return out
}

/** Convert a copied Chrome/Edge History SQLite file to Nexora history rows. */
function parseHistoryDB(file) {
  const tables = readTables(file, ['urls', 'visits'])
  const urlRows = Array.isArray(tables.urls) ? tables.urls : []
  const visitRows = Array.isArray(tables.visits) ? tables.visits : []

  const byId = new Map()
  for (const row of urlRows) {
    const id = Number(row && row.id)
    const url = cleanURL(row && row.url)
    if (!Number.isFinite(id) || !url) continue
    byId.set(id, {
      id,
      url,
      title: typeof row.title === 'string' ? row.title.slice(0, 500) : url,
      time: chromeTime(row.last_visit_time),
      visits: count(row.visit_count)
    })
  }

  // visits tablosu gerçek ziyaret zamanlarını (ve sayısını) taşır.
  const visitCounts = new Map()
  for (const visit of visitRows) {
    const id = Number(visit && visit.url)
    const entry = byId.get(id)
    if (!entry) continue
    const time = chromeTime(visit.visit_time)
    if (time !== null && (entry.time === null || time > entry.time)) entry.time = time
    visitCounts.set(id, (visitCounts.get(id) || 0) + 1)
  }

  const byUrl = new Map()
  for (const entry of byId.values()) {
    const time = entry.time === null ? Date.now() : entry.time
    const visits = Math.max(entry.visits, visitCounts.get(entry.id) || 0)
    // Aynı URL farklı id'lerle kayıtlı olabilir; en yeni zamanı koru.
    const key = entry.url
    const previous = byUrl.get(key)
    if (previous) {
      if (time > previous.time) {
        previous.time = time
        previous.title = entry.title
      }
      previous.visits = Math.max(previous.visits, visits)
    } else {
      byUrl.set(key, { id: crypto.randomUUID(), url: key, title: entry.title, time, visits })
    }
  }
  return [...byUrl.values()].sort((a, b) => b.time - a.time).slice(0, MAX_HISTORY)
}

/** Scan a session file buffer for UTF-8 and UTF-16LE http(s) URLs. */
function scanSessionURLs(buffer) {
  if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer || [])
  const found = []
  const seen = new Set()

  function scan(text) {
    const re = new RegExp(URL_TEXT.source, 'gi')
    let match
    while ((match = re.exec(text)) !== null) {
      if (found.length >= MAX_SESSION_URLS) return
      const url = cleanURL(match[0])
      if (url && !seen.has(url)) {
        seen.add(url)
        found.push(url)
      }
    }
  }

  scan(buffer.toString('utf8'))
  // SNSS dosyalarındaki dizeler UTF-16LE'dir; iki hizalama da taranır.
  for (const start of [0, 1]) {
    if (start < buffer.length) scan(buffer.subarray(start).toString('utf16le'))
  }
  return found
}

class Importer {
  constructor(store) {
    this.store = store
  }

  async _pick(options) {
    if (!dialog || typeof dialog.showOpenDialog !== 'function') {
      throw new Error('electron.dialog.showOpenDialog kullanılamıyor')
    }
    const result = await dialog.showOpenDialog(options)
    if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) return null
    return result.filePaths
  }

  async pickAndImportBookmarks(provider) {
    try {
      const files = await this._pick({
        title: `${label(provider)} yer imlerini içe aktar`,
        properties: ['openFile'],
        filters: [{ name: 'Bookmarks* (JSON)', extensions: ['*'] }]
      })
      if (!files) return cancelled()

      const incoming = parseBookmarksJSON(fs.readFileSync(files[0], 'utf8').replace(/^\uFEFF/, ''))
      const stored = this.store.get('bookmarks', [])
      const existing = Array.isArray(stored) ? stored : []
      const merged = existing.slice()
      const seen = new Set()
      for (const item of existing) {
        const url = cleanURL(item && item.url)
        if (url) seen.add(url)
      }
      let added = 0
      for (const item of incoming) {
        if (seen.has(item.url)) continue
        seen.add(item.url)
        merged.push(item)
        added++
      }
      const final = merged.slice(-MAX_BOOKMARKS)
      this.store.set('bookmarks', final)
      this.store.save()
      return { ok: true, added, total: final.length, error: null }
    } catch (err) {
      logError('yer imleri', err)
      return failure(err)
    }
  }

  async pickAndImportHistory(provider) {
    let temp = null
    try {
      const files = await this._pick({
        title: `${label(provider)} geçmişini içe aktar`,
        properties: ['openFile'],
        filters: [{ name: 'History (SQLite)', extensions: ['*'] }]
      })
      if (!files) return cancelled()

      // Chrome dosyayı kilitli tutar; kopya üzerinde çalış.
      temp = path.join(os.tmpdir(), `nexora-history-${process.pid}-${crypto.randomUUID()}`)
      fs.copyFileSync(files[0], temp)
      const incoming = parseHistoryDB(temp)

      const stored = this.store.get('history', [])
      const existing = Array.isArray(stored) ? stored : []
      const existingUrls = new Set()
      for (const item of existing) {
        const url = cleanURL(item && item.url)
        if (url) existingUrls.add(url)
      }
      const byUrl = new Map()
      for (const item of [...existing, ...incoming]) {
        if (!item || typeof item !== 'object') continue
        const url = cleanURL(item.url)
        if (!url) continue
        const time = Number.isFinite(Number(item.time)) ? Number(item.time) : Date.now()
        const visits = count(item.visits)
        const previous = byUrl.get(url)
        if (previous) {
          if (time > previous.time) {
            previous.time = time
            previous.title = String(item.title || previous.title).slice(0, 500)
          }
          previous.visits = Math.max(previous.visits, visits)
        } else {
          byUrl.set(url, {
            id: typeof item.id === 'string' && item.id ? item.id : crypto.randomUUID(),
            url,
            title: String(item.title || url).slice(0, 500),
            time,
            visits
          })
        }
      }
      const final = [...byUrl.values()].sort((a, b) => b.time - a.time).slice(0, MAX_HISTORY)
      const added = incoming.filter((item) => !existingUrls.has(item.url) && byUrl.has(item.url)).length
      this.store.set('history', final)
      this.store.save()
      return { ok: true, added, total: final.length, error: null }
    } catch (err) {
      logError('geçmiş', err)
      return failure(err)
    } finally {
      if (temp) {
        try {
          fs.unlinkSync(temp)
        } catch {
          /* kopya zaten silinmiş olabilir */
        }
      }
    }
  }

  async pickAndImportSessions(provider) {
    try {
      const files = await this._pick({
        title: `${label(provider)} oturum dosyalarını seç`,
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'SNSS / Tabs / Session / JSON', extensions: ['snss', 'session', 'tabs', 'json', '*'] }]
      })
      if (!files) return cancelled()

      const windows = []
      const tabWindow = { tabs: [], activeIndex: 0, groups: [] }
      const groups = []
      const seenGroups = new Set()
      const stats = { files: 0, commands: 0, structured: false, fallback: false }
      let source = 'snss'

      for (const file of files.slice(0, MAX_SESSION_FILES)) {
        const name = path.basename(file)
        try {
          const parsed = parseSessionFile(name, fs.readFileSync(file))
          source = parsed.source || source
          stats.files += 1
          stats.commands += Number(parsed.stats && parsed.stats.commands) || 0
          stats.structured = stats.structured || !!(parsed.stats && parsed.stats.structured)
          stats.fallback = stats.fallback || !!(parsed.stats && parsed.stats.fallback)
          for (const group of Array.isArray(parsed.groups) ? parsed.groups : []) {
            const id = group && group.id == null ? '' : String(group.id || '')
            if (!id || seenGroups.has(id)) continue
            seenGroups.add(id)
            groups.push(group)
          }
          // Tabs_* dosyaları tek sekmenin anlık görüntüsüdür; hepsini tek pencerede topla.
          if (/^tabs[_-]/i.test(name)) {
            for (const tab of parsed.tabs || []) tabWindow.tabs.push(tab)
          } else {
            for (const window of parsed.windows || []) windows.push(window)
          }
        } catch (err) {
          logError('oturum dosyası ' + name, err)
        }
      }
      if (tabWindow.tabs.length) windows.push(tabWindow)
      if (!windows.length) return { ok: false, added: 0, urls: [], session: null, error: 'Oturum dosyalarında sekme bulunamadı' }

      const session = toSessionRecord({
        source,
        windows,
        groups,
        activeIndex: 0,
        stats
      }, `${label(provider)} oturumu`)
      const urls = session.tabs.map((tab) => tab.url)
      // Oturum depoyu değiştirmez; çağıran kaydetme/açma işlemini ayrıca yapar.
      return { ok: true, added: urls.length, urls, session, stats: session.stats, error: null }
    } catch (err) {
      logError('oturumlar', err)
      return failure(err)
    }
  }

  /** Well-known Chrome/Edge profile directories containing Bookmarks or History. */
  async detectProfiles(provider) {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    const roots = []
    if (provider === 'chrome') roots.push(path.join(local, 'Google', 'Chrome', 'User Data'))
    if (provider === 'edge') roots.push(path.join(local, 'Microsoft', 'Edge', 'User Data'))
    const profiles = []
    for (const root of roots) {
      try {
        const entries = fs.readdirSync(root, { withFileTypes: true })
        for (const entry of entries) {
          if (!entry.isDirectory()) continue
          const dir = path.join(root, entry.name)
          if (fs.existsSync(path.join(dir, 'Bookmarks')) || fs.existsSync(path.join(dir, 'History'))) {
            profiles.push({ name: entry.name, path: dir })
          }
        }
      } catch (err) {
        logError('profiller', err)
      }
    }
    return profiles
  }
}

module.exports = { Importer, parseBookmarksJSON, parseHistoryDB, scanSessionURLs }
