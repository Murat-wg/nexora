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
const { createSkipped } = require('./import-skipped')
const bookmarkTree = require('./bookmarks')

function logError(where, err) {
  console.error(LOG, where + ':', err && err.message ? err.message : err)
}

function failure(err, skipped) {
  return {
    ok: false,
    added: 0,
    skipped: skipped ? skipped.result() : undefined,
    error: err && err.message ? err.message : String(err)
  }
}

function cancelled(skipped) {
  return { ok: false, cancelled: true, skipped: skipped ? skipped.result() : undefined, error: null }
}

function label(provider) {
  return provider === 'edge' ? 'Edge' : 'Chrome'
}

function count(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

/** Validate/normalize an http(s) URL; return null for anything else. */
function cleanURL(raw, skipped) {
  if (typeof raw !== 'string') {
    if (skipped) skipped.add('empty', raw)
    return null
  }
  const text = raw.trim().replace(/[\u0000\uFFFD]+$/, '').replace(/[.,;:!?)\]"'`]+$/, '')
  if (!text) {
    if (skipped) skipped.add('empty', raw)
    return null
  }
  if (text.length >= 2048) {
    if (skipped) skipped.add('limit', raw)
    return null
  }
  if (!/^https?:\/\//i.test(text)) {
    if (skipped) skipped.add('protocol', raw)
    return null
  }
  try {
    const url = new URL(text)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) {
      if (skipped) skipped.add('empty', raw)
      return null
    }
    return url.href
  } catch {
    if (skipped) skipped.add('parse', raw)
    return null
  }
}

/** Convert a Chrome/Edge Bookmarks JSON document to Nexora bookmark rows.
 *  Nested folders are preserved in `folderPath` (root → leaf); the caller
 *  creates the matching folder rows. Plain arrays and `{ bookmarks: [] }`
 *  documents are still accepted for backwards compatibility. */
function parseBookmarksJSON(text, skipped) {
  const data = typeof text === 'string' ? JSON.parse(text) : text
  const out = []
  const seen = new Set()

  function pushURL(raw, name, time, path) {
    const url = cleanURL(raw, skipped)
    if (!url) return
    if (seen.has(url)) {
      if (skipped) skipped.add('duplicate', url)
      return
    }
    if (out.length >= MAX_BOOKMARKS) {
      if (skipped) skipped.add('cap', url)
      return
    }
    seen.add(url)
    const folderPath = path.map((part) => bookmarkTree.normalizeName(part)).filter(Boolean).slice(0, 10)
    out.push({
      id: crypto.randomUUID(),
      url,
      title: String(name || url).slice(0, 500),
      time: time === null ? Date.now() : time,
      folderPath
    })
  }

  function walk(node, path) {
    if (!node || typeof node !== 'object') return
    const isFolder = node.type === 'folder' || Array.isArray(node.children)
    if (!isFolder && (node.type === 'url' || typeof node.url === 'string')) {
      pushURL(node.url, node.name, chromeTime(node.date_added), path)
      return
    }
    const name = bookmarkTree.normalizeName(node.name)
    const next = name ? [...path, name] : path
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child, next)
    }
  }

  if (data && typeof data === 'object' && !Array.isArray(data) && data.roots && typeof data.roots === 'object') {
    const roots = data.roots
    /* bookmark_bar kökün adı taşınmaz; diğer kökler görünür klasör olur. */
    if (roots.bookmark_bar) {
      if (Array.isArray(roots.bookmark_bar.children)) {
        for (const child of roots.bookmark_bar.children) walk(child, [])
      } else {
        walk(roots.bookmark_bar, [])
      }
    }
    if (roots.other) {
      if (Array.isArray(roots.other.children)) {
        for (const child of roots.other.children) walk(child, ['Diğer yer imleri'])
      } else {
        walk(roots.other, [])
      }
    }
    if (roots.synced) {
      if (Array.isArray(roots.synced.children)) {
        for (const child of roots.synced.children) walk(child, ['Mobil yer imleri'])
      } else {
        walk(roots.synced, [])
      }
    }
    return out
  }

  const list = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray(data.bookmarks) ? data.bookmarks : null
  if (list) {
    for (const item of list) walk(item, [])
    return out
  }
  throw new Error('Bookmarks JSON kökleri (roots) bulunamadı')
}

/** Convert a copied Chrome/Edge History SQLite file to Nexora history rows. */
function parseHistoryDB(file, skipped) {
  const tables = readTables(file, ['urls', 'visits'])
  const urlRows = Array.isArray(tables.urls) ? tables.urls : []
  const visitRows = Array.isArray(tables.visits) ? tables.visits : []

  const byId = new Map()
  for (const row of urlRows) {
    const id = Number(row && row.id)
    const url = cleanURL(row && row.url, skipped)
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
      if (byUrl.size >= MAX_HISTORY) {
        if (skipped) skipped.add('cap', key)
        continue
      }
      byUrl.set(key, { id: crypto.randomUUID(), url: key, title: entry.title, time, visits })
    }
  }
  return [...byUrl.values()].sort((a, b) => b.time - a.time).slice(0, MAX_HISTORY)
}

/** http(s) adreslerini kök URL'e göre çözümler; diğer şemaları reddeder. */
function httpURL(raw, base) {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const url = base ? new URL(raw.trim(), base) : new URL(raw.trim())
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) return null
    return url.href
  } catch {
    return null
  }
}

/** Chrome content setting kayıtlarından Nexora site izinleri çıkarır. */
function parseProfilePermissions(preferences, skipped) {
  const out = { entries: [], skipped: 0 }
  const content = preferences && preferences.profile && preferences.profile.content_settings
  const exceptions = content && content.exceptions
  if (!exceptions || typeof exceptions !== 'object') return out
  const seen = new Set()
  const sections = [
    ['camera', 'camera'],
    ['microphone_stream', 'microphone'],
    ['notifications', 'notifications'],
    ['geolocation', 'geolocation']
  ]

  function add(pattern, type, raw) {
    const setting = raw && typeof raw === 'object' ? raw.setting : raw
    const value = Number(setting) === 1 ? 'allow' : Number(setting) === 2 ? 'block' : null
    if (!value) return
    const origin = patternOrigin(pattern)
    if (!origin) {
      out.skipped += 1
      if (skipped) skipped.add('permission', pattern)
      return
    }
    const key = `${origin}|${type}`
    if (seen.has(key)) return
    seen.add(key)
    out.entries.push({ origin, type, value })
  }

  for (const [section, type] of sections) {
    const rows = exceptions[section]
    if (!rows || typeof rows !== 'object') continue
    for (const [pattern, raw] of Object.entries(rows)) add(pattern, type, raw)
  }
  const media = exceptions.media
  if (media && typeof media === 'object') {
    for (const [pattern, raw] of Object.entries(media)) {
      if (!raw || typeof raw !== 'object') continue
      add(pattern, 'camera', { setting: raw.camera })
      add(pattern, 'microphone', { setting: raw.microphone })
    }
  }
  return out
}

/** Chrome `[*.]alan` ve `https://alan:443,*` desenlerinden origin çıkarır. */
function patternOrigin(pattern) {
  let value = String(pattern == null ? '' : pattern).split(',')[0].trim()
  if (!value || value.startsWith('[*.]') || value.includes('*')) return null
  if (!/^https?:\/\//i.test(value)) value = 'https://' + value
  const origin = httpURL(value)
  return origin ? new URL(origin).origin : null
}

/** Web Applications/_metadata dosyalarından Nexora PWA kayıtları çıkarır. */
function parseProfilePWAs(files, skipped) {
  const out = []
  const seen = new Set()
  for (const entry of Array.isArray(files) ? files : []) {
    try {
      const data = typeof entry.text === 'string' ? JSON.parse(entry.text) : entry.text
      if (!data || typeof data !== 'object') continue
      const base = httpURL(data.app_url)
      const manifest = data.manifest && typeof data.manifest === 'object' ? data.manifest : {}
      const startUrl = httpURL(manifest.start_url, base) || httpURL(data.app_url)
      if (!startUrl) {
        if (skipped) skipped.add('empty', data.app_url)
        continue
      }
      const scope = httpURL(manifest.scope, startUrl) || new URL('/', startUrl).href
      if (seen.has(startUrl)) {
        if (skipped) skipped.add('duplicate', startUrl)
        continue
      }
      seen.add(startUrl)
      const icons = Array.isArray(manifest.icons) ? manifest.icons : []
      let icon = null
      let iconSize = -1
      for (const item of icons) {
        const src = httpURL(item && item.src, startUrl)
        const size = Number(item && item.sizes && String(item.sizes).split('x')[0]) || 0
        if (src && size > iconSize) {
          icon = src
          iconSize = size
        }
      }
      out.push({
        id: crypto.createHash('sha1').update(startUrl).digest('hex').slice(0, 16),
        name: String(manifest.name || manifest.short_name || new URL(startUrl).hostname).slice(0, 80),
        startUrl,
        scope,
        themeColor: typeof manifest.theme_color === 'string' ? manifest.theme_color.slice(0, 40) : null,
        iconUrl: icon || httpURL(manifest.icons && manifest.icons[0] && manifest.icons[0].src, startUrl),
        manifestUrl: httpURL(manifest.manifest_url || data.manifest_url, startUrl),
        version: String(manifest.version || '1').slice(0, 40)
      })
    } catch (err) {
      logError('PWA meta verisi ' + (entry && entry.file ? path.basename(entry.file) : ''), err)
      if (skipped) skipped.add('file', entry && entry.file ? path.basename(entry.file) : 'PWA')
    }
  }
  if (out.length > 100 && skipped) {
    for (const app of out.slice(100)) skipped.add('cap', app.startUrl)
  }
  return out.slice(0, 100)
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

/** Birden fazla SNSS/Session/Tabs dosyasını tek Nexora oturum kaydına çevirir. */
function readSessionFiles(files, sourceName, skipped) {
  const collector = skipped || createSkipped()
  const windows = []
  const tabWindow = { tabs: [], activeIndex: 0, groups: [] }
  const groups = []
  const seenGroups = new Set()
  const stats = { files: 0, commands: 0, structured: false, fallback: false }
  let source = 'snss'

  const list = Array.isArray(files) ? files : []
  for (let index = 0; index < list.length; index += 1) {
    const file = list[index]
    const name = path.basename(file)
    if (index >= MAX_SESSION_FILES) {
      collector.add('cap', name)
      continue
    }
    try {
      const parsed = parseSessionFile(name, fs.readFileSync(file), collector)
      const info = parsed && parsed.stats ? parsed.stats : {}
      source = parsed.source || source
      stats.files += 1
      stats.commands += count(info.commands)
      stats.structured = stats.structured || !!info.structured
      stats.fallback = stats.fallback || !!info.fallback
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
      collector.add('file', name)
    }
  }
  if (tabWindow.tabs.length) windows.push(tabWindow)
  if (!windows.length) {
    return {
      ok: false, added: 0, urls: [], session: null, stats,
      skipped: collector.result(), error: 'Oturum dosyalarında sekme bulunamadı'
    }
  }
  const session = toSessionRecord({ source, windows, groups, activeIndex: 0, stats }, sourceName || 'İçe aktarılan oturum', collector)
  const urls = session.tabs.map((tab) => tab.url)
  return {
    ok: true, added: urls.length, urls, session, stats: session.stats,
    skipped: collector.result(), error: null
  }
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

  async pickAndImportBookmarks(provider, filesOverride, skipped) {
    const collector = skipped || createSkipped()
    try {
      const files = filesOverride || await this._pick({
        title: `${label(provider)} yer imlerini içe aktar`,
        properties: ['openFile'],
        filters: [{ name: 'Bookmarks* (JSON)', extensions: ['*'] }]
      })
      if (!files) return cancelled(collector)

      const incoming = parseBookmarksJSON(fs.readFileSync(files[0], 'utf8').replace(/^\uFEFF/, ''), collector)
      const stored = this.store.get('bookmarks', [])
      const existing = Array.isArray(stored) ? stored : []
      let folders = bookmarkTree.sanitizeFolders(this.store.get('bookmarkFolders', []))
      let foldersAdded = 0

      /* İçe aktarılan yol (root → leaf) için klasörleri sırayla oluşturur. */
      const ensureFolder = (path) => {
        let parentId = null
        for (const part of Array.isArray(path) ? path : []) {
          const name = bookmarkTree.normalizeName(part)
          if (!name) continue
          const lower = name.toLocaleLowerCase('tr')
          const existingFolder = folders.find((folder) => (
            (folder.parentId || null) === (parentId || null) &&
            folder.name.toLocaleLowerCase('tr') === lower
          ))
          if (existingFolder) {
            parentId = existingFolder.id
            continue
          }
          const created = bookmarkTree.createFolder(folders, { name, parentId })
          if (!created.ok) break
          folders = created.folders
          foldersAdded += 1
          parentId = created.folder.id
        }
        return parentId
      }

      const merged = existing.slice()
      const seen = new Set()
      for (const item of existing) {
        const url = cleanURL(item && item.url)
        if (url) seen.add(url)
      }
      let added = 0
      for (const item of incoming) {
        if (seen.has(item.url)) {
          collector.add('duplicate', item.url)
          continue
        }
        seen.add(item.url)
        const folderId = Array.isArray(item.folderPath) && item.folderPath.length
          ? ensureFolder(item.folderPath)
          : null
        merged.push({
          id: item.id,
          url: item.url,
          title: item.title,
          time: item.time,
          folderId
        })
        added++
      }
      const final = merged.slice(-MAX_BOOKMARKS)
      if (merged.length > final.length) {
        for (const item of merged.slice(0, merged.length - final.length)) collector.add('cap', item.url)
      }
      this.store.set('bookmarks', final)
      this.store.set('bookmarkFolders', folders)
      this.store.save()
      return {
        ok: true,
        added,
        foldersAdded,
        total: final.length,
        skipped: collector.result(),
        error: null
      }
    } catch (err) {
      logError('yer imleri', err)
      collector.add('file', label(provider))
      return failure(err, collector)
    }
  }

  async pickAndImportHistory(provider, filesOverride, skipped) {
    const collector = skipped || createSkipped()
    let temp = null
    try {
      const files = filesOverride || await this._pick({
        title: `${label(provider)} geçmişini içe aktar`,
        properties: ['openFile'],
        filters: [{ name: 'History (SQLite)', extensions: ['*'] }]
      })
      if (!files) return cancelled(collector)

      // Chrome dosyayı kilitli tutar; kopya üzerinde çalış.
      temp = path.join(os.tmpdir(), `nexora-history-${process.pid}-${crypto.randomUUID()}`)
      fs.copyFileSync(files[0], temp)
      const incoming = parseHistoryDB(temp, collector)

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
        const url = cleanURL(item.url, collector)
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
      const sorted = [...byUrl.values()].sort((a, b) => b.time - a.time)
      const final = sorted.slice(0, MAX_HISTORY)
      for (const item of sorted.slice(MAX_HISTORY)) collector.add('cap', item.url)
      const added = incoming.filter((item) => !existingUrls.has(item.url) && byUrl.has(item.url)).length
      this.store.set('history', final)
      this.store.save()
      return { ok: true, added, total: final.length, skipped: collector.result(), error: null }
    } catch (err) {
      logError('geçmiş', err)
      collector.add('file', label(provider))
      return failure(err, collector)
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

  async pickAndImportSessions(provider, filesOverride, skipped) {
    const collector = skipped || createSkipped()
    try {
      const files = filesOverride || await this._pick({
        title: `${label(provider)} oturum dosyalarını seç`,
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'SNSS / Tabs / Session / JSON', extensions: ['snss', 'session', 'tabs', 'json', '*'] }]
      })
      if (!files) return cancelled(collector)
      // Oturum depoyu değiştirmez; çağıran kaydetme/açma işlemini ayrıca yapar.
      return readSessionFiles(files, `${label(provider)} oturumu`, collector)
    } catch (err) {
      logError('oturumlar', err)
      return failure(err, collector)
    }
  }

  /* ------------------- iletişimsiz (dialogsuz) profil geçişi ----------------- */

  /** Test ortamı için kök dizin geçersiz kılınabilir; renderer bundan haberdar değildir. */
  profileRoot(provider) {
    const envKey = provider === 'edge' ? 'NEXORA_EDGE_USER_DATA' : 'NEXORA_CHROME_USER_DATA'
    if (process.env[envKey]) return path.resolve(process.env[envKey])
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    return provider === 'edge'
      ? path.join(local, 'Microsoft', 'Edge', 'User Data')
      : path.join(local, 'Google', 'Chrome', 'User Data')
  }

  listProfiles(provider) {
    const root = this.profileRoot(provider)
    const profiles = []
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const dir = path.join(root, entry.name)
        const markers = ['Bookmarks', 'History', 'Preferences', 'Web Applications']
        if (markers.some((name) => fs.existsSync(path.join(dir, name)))) {
          profiles.push({ name: entry.name, path: dir })
        }
      }
    } catch (err) {
      logError('profiller', err)
    }
    return profiles
  }

  /** Yalnızca algılanan profil dizinlerine izin verir; keyfi disk okuması engellenir. */
  resolveProfile(provider, profilePath) {
    const key = provider === 'edge' ? 'edge' : 'chrome'
    const profiles = this.listProfiles(key)
    if (!profilePath) return profiles[0] || null
    const wanted = path.resolve(String(profilePath))
    const root = path.resolve(this.profileRoot(key))
    if (path.dirname(wanted).toLowerCase() !== root.toLowerCase()) return null
    return profiles.find((item) => path.resolve(item.path).toLowerCase() === wanted.toLowerCase()) || null
  }

  profileFiles(profilePath) {
    const files = { bookmarks: null, history: null, sessions: [], preferences: null, pwaMetadata: [] }
    const bookmarks = path.join(profilePath, 'Bookmarks')
    const history = path.join(profilePath, 'History')
    const preferences = path.join(profilePath, 'Preferences')
    if (fs.existsSync(bookmarks)) files.bookmarks = bookmarks
    if (fs.existsSync(history)) files.history = history
    if (fs.existsSync(preferences)) files.preferences = preferences

    const candidates = []
    const sessionsDir = path.join(profilePath, 'Sessions')
    if (fs.existsSync(sessionsDir)) {
      try {
        for (const name of fs.readdirSync(sessionsDir)) {
          if (/^(Session|Tabs|SNSS)_|^Current (Session|Tabs)$|^Last (Session|Tabs)$/i.test(name)) {
            candidates.push(path.join(sessionsDir, name))
          }
        }
      } catch (err) {
        logError('oturum dizini', err)
      }
    }
    for (const name of ['Current Session', 'Current Tabs', 'Last Session', 'Last Tabs']) {
      const file = path.join(profilePath, name)
      if (fs.existsSync(file)) candidates.push(file)
    }
    files.sessions = candidates.filter((file) => {
      try {
        const stat = fs.statSync(file)
        return stat.isFile() && stat.size > 0 && stat.size <= 32 * 1024 * 1024
      } catch {
        return false
      }
    }).slice(0, 20)

    const metadataDir = path.join(profilePath, 'Web Applications', '_metadata')
    if (fs.existsSync(metadataDir)) {
      try {
        files.pwaMetadata = fs.readdirSync(metadataDir)
          .filter((name) => /\.json$/i.test(name))
          .slice(0, 100)
          .map((name) => {
            const file = path.join(metadataDir, name)
            try {
              return { file, text: fs.readFileSync(file, 'utf8').slice(0, 1024 * 1024) }
            } catch {
              return null
            }
          })
          .filter(Boolean)
      } catch (err) {
        logError('PWA dizini', err)
      }
    }
    return files
  }

  readProfilePermissions(profilePath, skipped) {
    const file = path.join(profilePath, 'Preferences')
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
      return parseProfilePermissions(data, skipped)
    } catch (err) {
      logError('site izinleri', err)
      if (skipped) skipped.add('file', 'Preferences')
      return { entries: [], skipped: 0 }
    }
  }

  readProfilePWAs(profilePath, skipped) {
    return parseProfilePWAs(this.profileFiles(profilePath).pwaMetadata, skipped)
  }

  /** Önizleme için okur; hiçbir Nexora verisini değiştirmez. */
  async inspectProfile(provider, profilePath) {
    const key = provider === 'edge' ? 'edge' : 'chrome'
    const collector = createSkipped()
    const result = {
      ok: true,
      provider: key,
      profiles: this.listProfiles(key),
      profile: null,
      items: {
        bookmarks: { available: false, count: 0 },
        history: { available: false, count: 0 },
        sessions: { available: false, files: 0, tabs: 0, windows: 0, stats: {} },
        permissions: { available: false, count: 0, skipped: 0, entries: [] },
        pwa: { available: false, count: 0, entries: [] }
      },
      session: null,
      warnings: [],
      skipped: null,
      error: null
    }
    const profile = this.resolveProfile(key, profilePath)
    if (!profile) {
      result.ok = false
      result.error = 'Profil bulunamadı'
      return result
    }
    result.profile = profile
    const files = this.profileFiles(profile.path)

    if (files.bookmarks) {
      try {
        const rows = parseBookmarksJSON(fs.readFileSync(files.bookmarks, 'utf8').replace(/^\uFEFF/, ''), collector)
        result.items.bookmarks = { available: rows.length > 0, count: rows.length }
      } catch (err) {
        collector.add('file', 'Bookmarks')
        result.warnings.push('Yer imleri okunamadı: ' + err.message)
      }
    }
    if (files.history) {
      let temp = null
      try {
        temp = path.join(os.tmpdir(), `nexora-history-preview-${process.pid}-${crypto.randomUUID()}`)
        fs.copyFileSync(files.history, temp)
        const rows = parseHistoryDB(temp, collector)
        result.items.history = { available: rows.length > 0, count: rows.length }
      } catch (err) {
        collector.add('file', 'History')
        result.warnings.push('Geçmiş okunamadı: ' + err.message)
      } finally {
        if (temp) {
          try { fs.unlinkSync(temp) } catch { /* zaten silinmiş */ }
        }
      }
    }
    if (files.sessions.length) {
      const parsed = readSessionFiles(files.sessions, `${label(key)} oturumu`, collector)
      if (parsed.session) {
        result.session = parsed.session
        result.items.sessions = {
          available: true,
          files: files.sessions.length,
          tabs: parsed.session.tabs.length,
          windows: Math.max(1, parsed.session.windows.length),
          stats: parsed.stats || {}
        }
      } else {
        result.warnings.push('Oturum okunamadı: ' + (parsed.error || 'sekme bulunamadı'))
      }
    }
    const permissions = this.readProfilePermissions(profile.path, collector)
    result.items.permissions = {
      available: permissions.entries.length > 0,
      count: permissions.entries.length,
      skipped: permissions.skipped,
      entries: permissions.entries
    }
    if (permissions.skipped) result.warnings.push(`${permissions.skipped} joker origin desteklenmediği için atlandı`)
    const pwa = this.readProfilePWAs(profile.path, collector)
    result.items.pwa = { available: pwa.length > 0, count: pwa.length, entries: pwa }
    result.skipped = collector.result()
    return result
  }

  /** Seçili verileri kopyalar; site izni/PWA kayıtlarını IPC'nin uygulaması için döndürür. */
  async importFromProfile(provider, profilePath, selection) {
    const key = provider === 'edge' ? 'edge' : 'chrome'
    const collector = createSkipped()
    const profile = this.resolveProfile(key, profilePath)
    if (!profile) {
      return {
        ok: false, provider: key, profile: null, bookmarks: null, history: null,
        session: null, permissions: [], pwa: [], warnings: [],
        skipped: collector.result(),
        error: 'Profil bulunamadı veya izin verilmeyen yol'
      }
    }
    const pick = (name) => !selection || selection[name] !== false
    const files = this.profileFiles(profile.path)
    const result = {
      ok: true,
      provider: key,
      profile,
      bookmarks: null,
      history: null,
      session: null,
      permissions: [],
      pwa: [],
      warnings: [],
      skipped: null,
      error: null
    }
    try {
      if (pick('bookmarks') && files.bookmarks) {
        const res = await this.pickAndImportBookmarks(key, [files.bookmarks], collector)
        if (res.ok) result.bookmarks = res
        else result.warnings.push('Yer imleri: ' + (res.error || 'aktarılamadı'))
      }
      if (pick('history') && files.history) {
        const res = await this.pickAndImportHistory(key, [files.history], collector)
        if (res.ok) result.history = res
        else result.warnings.push('Geçmiş: ' + (res.error || 'aktarılamadı'))
      }
      if (pick('sessions') && files.sessions.length) {
        const res = readSessionFiles(files.sessions, `${label(key)} oturumu`, collector)
        if (res.ok) result.session = res.session
        else result.warnings.push('Oturum: ' + (res.error || 'aktarılamadı'))
      }
      if (pick('permissions')) result.permissions = this.readProfilePermissions(profile.path, collector).entries
      if (pick('pwa')) result.pwa = this.readProfilePWAs(profile.path, collector)
    } catch (err) {
      logError('profil geçişi', err)
      collector.add('file', label(key))
      result.ok = false
      result.error = err && err.message ? err.message : String(err)
    }
    result.skipped = collector.result()
    return result
  }

  /** Geri uyumlu: algılanan profilleri listeler. */
  async detectProfiles(provider) {
    return this.listProfiles(provider === 'edge' ? 'edge' : 'chrome')
  }
}

module.exports = {
  Importer,
  parseBookmarksJSON,
  parseHistoryDB,
  parseProfilePermissions,
  parseProfilePWAs,
  readSessionFiles,
  scanSessionURLs
}
