'use strict'

/**
 * Chrome/Edge oturum dosyalarını Nexora oturum kaydına dönüştürür.
 * SNSS ikili akışı yapılandırılmış olarak okunur; ayrıştırılamayan dosyalarda
 * URL taraması yedek yöntem olarak kullanılır. JSON/metin dışa aktarımlarında
 * pencere, sekme sırası, grup ve sabitlenmiş bilgisi birebir korunur.
 *
 * Bu modül saf Node.js kullanır; Electron veya ağ erişimi yoktur.
 */

const path = require('node:path')
const { createSkipped } = require('./import-skipped')

const MAX_FILE_BYTES = 32 * 1024 * 1024
const MAX_TABS = 200
const MAX_WINDOWS = 10
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'nexora:', 'file:'])
const HTTP_PROTOCOLS = new Set(['http:', 'https:'])

function cleanURL(raw, protocols = ALLOWED_PROTOCOLS, skipped) {
  if (typeof raw !== 'string') {
    if (skipped) skipped.add('empty', raw)
    return null
  }
  const text = raw.trim().replace(/[\u0000\uFFFD]+$/, '').replace(/[.,;:!?)\]"'`]+$/, '')
  if (!text) {
    if (skipped) skipped.add('empty', raw)
    return null
  }
  if (text.length >= 4096) {
    if (skipped) skipped.add('limit', raw)
    return null
  }
  try {
    const url = new URL(text)
    if (!protocols.has(url.protocol)) {
      if (skipped) skipped.add('protocol', raw)
      return null
    }
    if (protocols === HTTP_PROTOCOLS && !url.hostname) {
      if (skipped) skipped.add('empty', raw)
      return null
    }
    return url.href
  } catch {
    if (skipped) skipped.add('parse', raw)
    return null
  }
}

function cleanTitle(value, max = 200) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)
}

function safeText(value, max = 200) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\r\n\t]+/g, ' ').trim().slice(0, max)
}

function plausibleText(value) {
  if (typeof value !== 'string' || value.length < 2) return false
  for (const char of value) {
    const code = char.codePointAt(0)
    if (code === 9 || code === 10 || code === 13) continue
    if (code < 32 || code === 127 || code === 0xfffd) return false
  }
  return true
}

/** Chromium Pickle dizelerini (UTF-16LE veya UTF-8, sonlandırıcı NUL dahil) okur. */
function pickleStrings(payload) {
  const out = []
  if (!Buffer.isBuffer(payload)) return out
  // Pickle gövdesinin ilk dört baytı toplam uzunluktur.
  let offset = payload.length >= 4 ? 4 : 0
  while (offset + 6 <= payload.length) {
    const count = payload.readUInt32LE(offset)
    if (count >= 2 && count <= 2048) {
      const wideLength = count * 2
      if (offset + 4 + wideLength <= payload.length && payload.readUInt16LE(offset + 4 + wideLength - 2) === 0) {
        const value = payload.toString('utf16le', offset + 4, offset + 4 + wideLength - 2)
        if (plausibleText(value)) {
          out.push(value)
          offset += 4 + wideLength
          continue
        }
      }
      if (offset + 4 + count <= payload.length && payload[offset + 3 + count] === 0) {
        const value = payload.toString('utf8', offset + 4, offset + 3 + count)
        if (plausibleText(value)) {
          out.push(value)
          offset += 4 + count
          continue
        }
      }
    }
    offset += 1
  }
  return out
}

function commandAt(buffer, offset) {
  if (offset < 0 || offset + 8 > buffer.length) return null
  const id = buffer.readUInt32LE(offset)
  const size = buffer.readInt32LE(offset + 4)
  if (!Number.isInteger(id) || id < 1 || id > 24) return null
  if (size < 4 || size > 2 * 1024 * 1024 || offset + 8 + size > buffer.length) return null
  return { id, payload: buffer.subarray(offset + 8, offset + 8 + size), end: offset + 8 + size }
}

/** SNSS komut akışını (id, uzunluk, yük) olası hizalamalardan okur. */
function walkCommands(buffer) {
  const starts = [0, 4, 8, 12, 16]
  const limit = Math.min(buffer.length - 8, 4096)
  for (let index = 0; index <= limit && starts.length < 64; index += 1) {
    if (
      (buffer[index] === 1 || buffer[index] === 2 || buffer[index] === 3) &&
      buffer[index + 1] === 0 && buffer[index + 2] === 0 && buffer[index + 3] === 0
    ) {
      starts.push(index)
    }
  }
  let best = []
  for (const start of new Set(starts)) {
    const first = commandAt(buffer, start)
    if (!first) continue
    const commands = [first]
    let offset = first.end
    while (commands.length < 50000) {
      const next = commandAt(buffer, offset)
      if (!next) break
      commands.push(next)
      offset = next.end
    }
    if (commands.length > best.length) best = commands
    if (best.length >= 200) break
  }
  return best.length >= 3 ? best : []
}

function scanURLs(buffer) {
  const found = []
  const seen = new Set()
  const pattern = /https?:\/\/[^\s"'<>\\`\u0000-\u001f\u007f]+/gi
  for (const text of [buffer.toString('utf8'), buffer.toString('utf16le'), buffer.subarray(1).toString('utf16le')]) {
    let match
    pattern.lastIndex = 0
    while ((match = pattern.exec(text)) !== null) {
      const url = cleanURL(match[0], HTTP_PROTOCOLS)
      if (url && !seen.has(url) && found.length < MAX_TABS) {
        seen.add(url)
        found.push(url)
      }
    }
  }
  return found
}

function navEntry(payload) {
  const strings = pickleStrings(payload)
  let url = null
  let title = ''
  for (const value of strings) {
    if (!url) {
      url = cleanURL(value, HTTP_PROTOCOLS)
      if (url) continue
    } else if (!title && value !== url && !/^https?:\/\//i.test(value)) {
      title = cleanTitle(value)
    }
  }
  if (!url) {
    for (const text of [payload.toString('utf8'), payload.toString('utf16le')]) {
      const match = /https?:\/\/[^\s"'<>\\`\u0000-\u001f\u007f]+/i.exec(text)
      if (match) {
        url = cleanURL(match[0], HTTP_PROTOCOLS)
        if (url) break
      }
    }
  }
  return url ? { url, title } : null
}

/** Sekme komutu, URL taşımayan ve küçük tamsayı alanları bulunan kayıttır. */
function looksLikeTabCommand(command) {
  const payload = command.payload
  if (payload.length < 12 || payload.length > 512) return false
  if (pickleStrings(payload).length) return false
  let positive = 0
  let small = false
  const limit = Math.min(payload.length, 40)
  for (let offset = 4; offset + 4 <= limit; offset += 4) {
    const value = payload.readUInt32LE(offset)
    if (value > 0 && value < 10000000) positive += 1
    if (value > 0 && value < 1000) small = true
  }
  return positive >= 2 && small
}

function dedupe(tabs, skipped) {
  const out = []
  const seen = new Set()
  for (const tab of tabs) {
    if (!tab || !tab.url) continue
    if (seen.has(tab.url)) {
      if (skipped) skipped.add('duplicate', tab.url)
      continue
    }
    seen.add(tab.url)
    if (out.length >= MAX_TABS) {
      if (skipped) skipped.add('cap', tab.url)
      continue
    }
    out.push(tab)
  }
  return out
}

function parseSNSS(buffer, skipped) {
  const commands = walkCommands(buffer)
  const entries = commands.map((command) => navEntry(command.payload))
  const navigations = entries.filter(Boolean)
  const navIds = new Set(commands.filter((_command, index) => entries[index]).map((command) => command.id))

  const candidates = new Map()
  for (const command of commands) {
    if (navIds.has(command.id) || !looksLikeTabCommand(command)) continue
    candidates.set(command.id, (candidates.get(command.id) || 0) + 1)
  }
  let tabId = null
  for (const [id, count] of candidates) {
    if (count < 1 || count > navigations.length) continue
    if (tabId === null || count > candidates.get(tabId)) tabId = id
  }

  let tabs = []
  let structured = false
  if (tabId !== null) {
    let pending = []
    for (let index = 0; index < commands.length; index += 1) {
      if (entries[index]) {
        pending.push(entries[index])
        continue
      }
      if (commands[index].id !== tabId || !pending.length) continue
      const current = pending[pending.length - 1]
      tabs.push({ url: current.url, title: current.title, pinned: false, groupId: null })
      pending = []
    }
    structured = tabs.length > 0
  }
  if (!tabs.length) tabs = navigations.map((entry) => ({ ...entry, pinned: false, groupId: null }))

  let fallback = false
  if (!tabs.length) {
    tabs = scanURLs(buffer).map((url) => ({ url, title: '', pinned: false, groupId: null }))
    fallback = true
  }
  tabs = dedupe(tabs, skipped)
  return {
    source: 'snss',
    tabs,
    windows: [{ tabs, activeIndex: 0, groups: [] }],
    groups: [],
    stats: { commands: commands.length, structured, fallback }
  }
}

function normalizeTabs(items, skipped) {
  const out = []
  for (const item of Array.isArray(items) ? items : []) {
    let raw = item
    if (typeof item === 'string') raw = { url: item }
    if (!raw || typeof raw !== 'object') {
      if (skipped) skipped.add('empty', item)
      continue
    }
    const url = cleanURL(raw.url || raw.href || raw.address, ALLOWED_PROTOCOLS, skipped)
    if (!url) continue
    if (out.length >= MAX_TABS) {
      if (skipped) skipped.add('cap', url)
      continue
    }
    out.push({
      url,
      title: cleanTitle(raw.title || raw.name),
      groupId: raw.groupId == null ? null : safeText(String(raw.groupId), 80),
      pinned: !!raw.pinned
    })
  }
  return out
}

function parseJSONSession(text, filename, skipped) {
  const data = typeof text === 'string' ? JSON.parse(text) : text
  if (!data || typeof data !== 'object') throw new Error('Geçersiz oturum JSON dosyası')

  const source = Array.isArray(data) ? { tabs: data } : data
  const rootTabs = source.tabs || (source.session && source.session.tabs)
  const windows = []
  if (Array.isArray(source.windows)) {
    for (const value of source.windows.slice(0, MAX_WINDOWS)) {
      const raw = Array.isArray(value) ? { tabs: value } : value
      if (!raw || typeof raw !== 'object') continue
      windows.push({
        tabs: normalizeTabs(raw.tabs || raw.tabUrls, skipped),
        activeIndex: Number(raw.activeIndex) || 0,
        groups: Array.isArray(raw.groups) ? raw.groups : []
      })
    }
  }
  if (!windows.length) windows.push({ tabs: normalizeTabs(rootTabs, skipped), activeIndex: Number(source.activeIndex) || 0, groups: source.groups || [] })

  const groups = []
  const seenGroups = new Set()
  const collect = (items) => {
    for (const group of Array.isArray(items) ? items : []) {
      if (!group || typeof group !== 'object') continue
      const id = safeText(String(group.id == null ? '' : group.id), 80)
      if (!id || seenGroups.has(id)) continue
      seenGroups.add(id)
      groups.push({ id, name: cleanTitle(group.name, 120), color: safeText(group.color, 40), collapsed: !!group.collapsed })
    }
  }
  collect(source.groups)
  for (const window of windows) collect(window.groups)

  for (const window of windows) window.tabs = dedupe(window.tabs, skipped)
  const flat = windows.length > 1
    ? dedupe(windows.flatMap((window) => window.tabs), skipped)
    : windows[0].tabs.slice()
  const total = flat.length
  let used = 0
  for (const window of windows) {
    const keep = Math.min(window.tabs.length, MAX_TABS - used)
    window.tabs = window.tabs.slice(0, keep)
    used += window.tabs.length
  }
  return {
    source: 'json',
    tabs: flat.slice(0, MAX_TABS),
    windows: windows.slice(0, MAX_WINDOWS).filter((window) => window.tabs.length),
    groups,
    activeIndex: Number(source.activeIndex) || 0,
    stats: { commands: 0, structured: true, fallback: false, total }
  }
}

function parseTextSession(text, filename, skipped) {
  const pattern = /https?:\/\/[^\s"'<>\\`]+/gi
  const tabs = []
  for (const line of String(text).split(/\r?\n/)) {
    const match = pattern.exec(line)
    pattern.lastIndex = 0
    if (!match) continue
    const url = cleanURL(match[0], HTTP_PROTOCOLS, skipped)
    if (!url) continue
    const separator = line.indexOf(' | ')
    const title = separator > 0 ? cleanTitle(line.slice(0, separator)) : ''
    tabs.push({ url, title, pinned: false, groupId: null })
    if (tabs.length >= MAX_TABS) break
  }
  const cleanTabs = dedupe(tabs, skipped)
  return {
    source: 'text',
    tabs: cleanTabs,
    windows: [{ tabs: cleanTabs.slice(), activeIndex: 0, groups: [] }],
    groups: [],
    stats: { commands: 0, structured: true, fallback: true }
  }
}

function parseHTMLSession(text, skipped) {
  const tabs = []
  const pattern = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi
  let match
  while ((match = pattern.exec(String(text))) !== null && tabs.length < MAX_TABS) {
    const url = cleanURL(match[1] || match[2] || match[3], HTTP_PROTOCOLS, skipped)
    if (!url) continue
    const title = cleanTitle(match[4].replace(/<[^>]+>/g, ''))
    tabs.push({ url, title, pinned: false, groupId: null })
  }
  const cleanTabs = dedupe(tabs, skipped)
  return {
    source: 'html',
    tabs: cleanTabs,
    windows: [{ tabs: cleanTabs.slice(), activeIndex: 0, groups: [] }],
    groups: [],
    stats: { commands: 0, structured: true, fallback: true }
  }
}

/** Tek bir oturum dosyasını ayrıştırır; hata durumunda exception fırlatır. */
function parseSessionFile(filename, buffer, skipped) {
  const data = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || [])
  if (!data.length) throw new Error('Oturum dosyası boş')
  if (data.length > MAX_FILE_BYTES) throw new Error('Oturum dosyası çok büyük')
  const name = safeText(filename, 200)
  const extension = path.extname(name).toLowerCase()
  const head = data.length ? data[0] : 0
  if (extension === '.json' || head === 0x7b || head === 0x5b) {
    return parseJSONSession(data.toString('utf8').replace(/^\uFEFF/, ''), name, skipped)
  }
  if (extension === '.html' || extension === '.htm') return parseHTMLSession(data.toString('utf8'), skipped)
  const text = data.toString('utf8')
  if (!text.includes('\u0000') && /https?:\/\//i.test(text) && text.split(/\r?\n/).length > 1) {
    return parseTextSession(text, name, skipped)
  }
  return parseSNSS(data, skipped)
}

/** Kayda yazılacak sekmeyi son bir kez doğrular. */
function recordTab(tab, skipped) {
  const url = cleanURL(tab && tab.url, ALLOWED_PROTOCOLS, skipped)
  if (!url) return null
  return {
    url,
    title: cleanTitle(tab.title),
    groupId: tab.groupId == null ? null : safeText(String(tab.groupId), 80),
    pinned: !!tab.pinned
  }
}

function recordTabs(tabs, skipped) {
  return dedupe((Array.isArray(tabs) ? tabs : []).map((tab) => recordTab(tab, skipped)).filter(Boolean), skipped)
}

/** Ayrıştırılmış oturumu SessionManager kaydına çevirir. */
function toSessionRecord(parsed, sourceName, skipped) {
  const windows = (Array.isArray(parsed.windows) ? parsed.windows : [])
    .filter((window) => window && Array.isArray(window.tabs) && window.tabs.length)
    .slice(0, MAX_WINDOWS)
    .map((window) => ({
      tabs: recordTabs(window.tabs, skipped),
      activeIndex: Number(window.activeIndex) || 0,
      groups: Array.isArray(window.groups) ? window.groups : []
    }))
    .filter((window) => window.tabs.length)
  const tabs = recordTabs(windows.length ? windows.flatMap((window) => window.tabs) : parsed.tabs || [], skipped)
  let used = 0
  for (const window of windows) {
    const keep = Math.min(window.tabs.length, MAX_TABS - used)
    if (keep < window.tabs.length) {
      for (const tab of window.tabs.slice(keep)) if (skipped) skipped.add('cap', tab.url)
    }
    window.tabs = window.tabs.slice(0, keep)
    used += window.tabs.length
  }
  return {
    name: cleanTitle(sourceName, 120) || 'İçe aktarılan oturum',
    tabs,
    windows,
    groups: Array.isArray(parsed.groups) ? parsed.groups : [],
    activeIndex: Number(parsed.activeIndex) || 0,
    source: safeText(parsed.source, 40) || 'session',
    stats: parsed.stats || {},
    time: Date.now()
  }
}

module.exports = {
  parseSessionFile,
  parseSNSS,
  parseJSONSession,
  parseTextSession,
  toSessionRecord,
  cleanURL,
  dedupe,
  MAX_TABS,
  MAX_WINDOWS
}
