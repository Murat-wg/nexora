'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

/**
 * Nexora PDF görüntüleyici katmanı: açma/doğrulama, sayfa ve form bilgisi
 * çıkarma, ek açıklama (annotation) / form kayıtlarını profil deposunda
 * saklama ve güvenli yerel PDF akışı (Range destekli).
 *
 * Ek açıklamalar ve form değerleri orijinal PDF dosyasına yazılmaz; yan
 * kayıt (sidecar) olarak profil deposunda `pdfStudio` altında tutulur ve
 * istenirse JSON olarak dışa aktarılır. Modül ağ isteği yapmaz.
 */

const MAX_PDF_BYTES = 256 * 1024 * 1024
const MAX_PAGES = 5000
const MAX_ANNOTATIONS = 1000
const MAX_TEXT = 4000
const MAX_POINTS = 2000
const MAX_FORM_VALUES = 300
const MAX_FORM_FIELDS = 200
const MAX_DOCUMENTS = 200
const MAX_PARSED_FORM_FIELDS = 200
const DEFAULT_PAGE = Object.freeze({ width: 595.28, height: 841.89 })

const ANNOTATION_TYPES = Object.freeze([
  'highlight', 'underline', 'strikeout', 'note', 'ink', 'textbox'
])
const ANNOTATION_COLORS = Object.freeze([
  '#fde047', '#fca5a5', '#86efac', '#93c5fd', '#d8b4fe', '#f9a8d4', '#fdba74', '#ffffff', '#111827'
])
const FORM_FIELD_TYPES = Object.freeze(['text', 'checkbox', 'signature'])
const DENY_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function isPdfBuffer(input) {
  if (!input) return false
  const buffer = Buffer.isBuffer(input) ? input : (input instanceof Uint8Array ? Buffer.from(input) : null)
  if (!buffer || buffer.length < 5) return false
  const head = buffer.subarray(0, Math.min(1024, buffer.length)).toString('latin1')
  return head.includes('%PDF-')
}

function clamp01(value, fallback = 0) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(1, Math.max(0, number))
}

function decodePdfString(raw) {
  return String(raw || '')
    .replace(/\\([()\\])/g, '$1')
    .replace(/\\([nrtbf])/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * PDF baytlarından sayfa sayısı, ilk sayfa boyutu ve (varsa) AcroForm alan
 * adlarını en iyi çaba ile çıkarır. Şifreli/sıkıştırılmış belgelerde alanlar
 * bulunamazsa görüntüleyici yine açılır; kullanıcı katman üzerinden form
 * alanı ekleyebilir.
 */
function parsePdfInfo(input) {
  if (!isPdfBuffer(input)) return null
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input)
  const text = buffer.toString('latin1')
  const versionMatch = text.match(/%PDF-(\d\.\d)/)

  let declared = 0
  const countRe = /\/Type\s*\/Pages\b[\s\S]{0,800}?\/Count\s+(\d+)/g
  let match
  while ((match = countRe.exec(text))) {
    const value = Number(match[1])
    if (Number.isFinite(value) && value > declared) declared = value
  }
  const reverseCountRe = /\/Count\s+(\d+)[\s\S]{0,800}?\/Type\s*\/Pages\b/g
  while ((match = reverseCountRe.exec(text))) {
    const value = Number(match[1])
    if (Number.isFinite(value) && value > declared) declared = value
  }
  const pageObjects = (text.match(/\/Type\s*\/Page\b/g) || []).length
  let pageCount = declared > 0 ? declared : (pageObjects > 0 ? pageObjects : 1)
  pageCount = Math.max(1, Math.min(MAX_PAGES, Math.floor(pageCount)))

  let pageWidth = DEFAULT_PAGE.width
  let pageHeight = DEFAULT_PAGE.height
  const box = text.match(/\/MediaBox\s*\[\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*\]/)
  if (box) {
    const x1 = Number(box[1])
    const y1 = Number(box[2])
    const x2 = Number(box[3])
    const y2 = Number(box[4])
    const width = Math.abs(x2 - x1)
    const height = Math.abs(y2 - y1)
    if (width >= 50 && height >= 50 && width <= 20000 && height <= 20000) {
      pageWidth = width
      pageHeight = height
    }
  }
  let rotation = 0
  const rotateMatch = text.match(/\/Rotate\s+(-?\d+)/)
  if (rotateMatch) {
    const value = Number(rotateMatch[1])
    if (Number.isFinite(value)) rotation = ((value % 360) + 360) % 360
  }
  if (rotation === 90 || rotation === 270) {
    const swap = pageWidth
    pageWidth = pageHeight
    pageHeight = swap
  }

  const forms = []
  const seen = new Set()
  const typeMap = { Tx: 'text', Btn: 'checkbox', Ch: 'choice', Sig: 'signature' }
  const fieldRe = /\/T\s*\(((?:\\.|[^\\)]){1,120})\)/g
  while ((match = fieldRe.exec(text)) && forms.length < MAX_PARSED_FORM_FIELDS) {
    const name = decodePdfString(match[1]).slice(0, 120)
    if (!name || seen.has(name) || DENY_KEYS.has(name)) continue
    let typeMatch = null
    const objectStart = text.lastIndexOf('obj', match.index)
    if (objectStart >= 0 && match.index - objectStart < 8000) {
      const objectEnd = text.indexOf('endobj', match.index)
      const scope = text.slice(objectStart, objectEnd >= 0 ? objectEnd + 6 : text.length)
      typeMatch = scope.match(/\/FT\s*\/(Tx|Btn|Ch|Sig)\b/)
    }
    if (!typeMatch) {
      const from = Math.max(0, match.index - 500)
      const to = Math.min(text.length, match.index + match[0].length + 500)
      const around = text.slice(from, to)
      const needle = match[0]
      const center = around.indexOf(needle)
      let best = null
      const nearbyRe = /\/FT\s*\/(Tx|Btn|Ch|Sig)\b/g
      let candidate
      while ((candidate = nearbyRe.exec(around))) {
        const distance = Math.abs(candidate.index - center)
        if (!best || distance < best.distance) best = { match: candidate, distance }
      }
      typeMatch = best && best.match
    }
    if (!typeMatch) continue
    seen.add(name)
    forms.push({ name, type: typeMap[typeMatch[1]] || 'text' })
  }

  return {
    version: versionMatch ? versionMatch[1] : '',
    pageCount,
    pageWidth: Math.round(pageWidth * 100) / 100,
    pageHeight: Math.round(pageHeight * 100) / 100,
    rotation,
    formFields: forms
  }
}

function normalizePathKey(filePath) {
  const resolved = path.resolve(String(filePath || ''))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function documentId(filePath) {
  return crypto.createHash('sha1').update(normalizePathKey(filePath)).digest('hex').slice(0, 24)
}

function hexToRgb(hex) {
  const clean = String(hex || '').replace(/^#/, '')
  if (!/^[0-9a-f]{6}$/i.test(clean)) return { r: 253, g: 224, b: 71 }
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16)
  }
}

function validColor(color, fallback = '#fde047') {
  const value = String(color || '').trim().toLowerCase()
  return ANNOTATION_COLORS.includes(value) ? value : fallback
}

function sanitizeAnnotation(raw, pageCount, fallbackId) {
  if (!raw || typeof raw !== 'object') return null
  const type = ANNOTATION_TYPES.includes(raw.type) ? raw.type : null
  if (!type) return null
  let page = Math.floor(Number(raw.page))
  if (!Number.isFinite(page)) page = 0
  page = Math.max(0, Math.min(Math.max(0, pageCount - 1), page))

  let id = String(raw.id == null ? '' : raw.id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)
  if (!id) id = String(fallbackId || ('a' + page))
  let x = clamp01(raw.x, 0)
  let y = clamp01(raw.y, 0)
  let width = clamp01(raw.w, type === 'note' ? 0.04 : (type === 'textbox' ? 0.3 : 0.1))
  let height = clamp01(raw.h, type === 'note' ? 0.04 : (type === 'textbox' ? 0.08 : 0.05))
  if (type === 'note' && width < 0.02) width = 0.04
  if (type === 'note' && height < 0.02) height = 0.04
  if (x + width > 1) x = Math.max(0, 1 - width)
  if (y + height > 1) y = Math.max(0, 1 - height)
  if (type !== 'note' && type !== 'textbox' && type !== 'ink') {
    /* Vurgu/altı çizili/üstü çizili dikdörtgenleri en az birkaç piksel tut. */
    if (width === 0 && height === 0) return null
  }

  const points = []
  if (type === 'ink' && Array.isArray(raw.points)) {
    const limit = Math.min(raw.points.length, MAX_POINTS)
    for (let i = 0; i < limit; i++) {
      const point = raw.points[i]
      if (!Array.isArray(point) || point.length < 2) continue
      const px = clamp01(point[0], NaN)
      const py = clamp01(point[1], NaN)
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue
      points.push([Math.round(px * 10000) / 10000, Math.round(py * 10000) / 10000])
    }
    if (points.length < 2) return null
  }

  const now = Date.now()
  const createdAt = Number.isFinite(Number(raw.createdAt)) && Number(raw.createdAt) > 0 ? Number(raw.createdAt) : now
  const updatedAt = Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0 ? Number(raw.updatedAt) : createdAt

  return {
    id,
    type,
    page,
    x: Math.round(x * 10000) / 10000,
    y: Math.round(y * 10000) / 10000,
    w: Math.round(width * 10000) / 10000,
    h: Math.round(height * 10000) / 10000,
    color: validColor(raw.color, type === 'note' ? '#fde047' : '#fde047'),
    opacity: Math.min(1, Math.max(0.1, Number.isFinite(Number(raw.opacity)) ? Number(raw.opacity) : 0.55)),
    text: String(raw.text == null ? '' : raw.text).slice(0, MAX_TEXT),
    points,
    createdAt,
    updatedAt
  }
}

function sanitizeAnnotations(raw, pageCount) {
  const list = Array.isArray(raw) ? raw : []
  const out = []
  const ids = new Set()
  for (let i = 0; i < list.length && out.length < MAX_ANNOTATIONS; i++) {
    const item = sanitizeAnnotation(list[i], pageCount, 'a' + i)
    if (!item) continue
    if (ids.has(item.id)) item.id = item.id + '-' + out.length
    ids.add(item.id)
    out.push(item)
  }
  return out
}

function sanitizeForms(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const out = {}
  let count = 0
  for (const key of Object.keys(source)) {
    if (count >= MAX_FORM_VALUES) break
    const clean = String(key || '').trim().slice(0, 120)
    if (!clean || DENY_KEYS.has(clean)) continue
    const value = source[key]
    if (typeof value === 'boolean') {
      out[clean] = value
    } else if (typeof value === 'string' || typeof value === 'number') {
      out[clean] = String(value).slice(0, MAX_TEXT)
    } else {
      continue
    }
    count += 1
  }
  return out
}

function sanitizeFormFields(raw, pageCount) {
  const list = Array.isArray(raw) ? raw : []
  const out = []
  const ids = new Set()
  const names = new Set()
  for (let i = 0; i < list.length && out.length < MAX_FORM_FIELDS; i++) {
    const item = list[i]
    if (!item || typeof item !== 'object') continue
    const name = String(item.name == null ? '' : item.name).trim().slice(0, 120)
    if (!name || DENY_KEYS.has(name) || names.has(name)) continue
    let id = String(item.id == null ? '' : item.id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)
    if (!id || ids.has(id)) id = 'f' + i + '_' + out.length
    let page = Math.floor(Number(item.page))
    if (!Number.isFinite(page)) page = 0
    page = Math.max(0, Math.min(Math.max(0, pageCount - 1), page))
    const type = FORM_FIELD_TYPES.includes(item.type) ? item.type : 'text'
    let x = clamp01(item.x, 0.1)
    let y = clamp01(item.y, 0.1)
    let w = Math.max(0.05, clamp01(item.w, 0.3))
    let h = Math.max(0.03, clamp01(item.h, 0.06))
    if (x > 1 - w) {
      x = Math.max(0, 1 - w)
    }
    if (y > 1 - h) {
      y = Math.max(0, 1 - h)
    }
    if (w > 1 - x) w = Math.max(0.05, 1 - x)
    if (h > 1 - y) h = Math.max(0.03, 1 - y)
    ids.add(id)
    names.add(name)
    out.push({
      id,
      name,
      type,
      page,
      x: Math.round(x * 10000) / 10000,
      y: Math.round(y * 10000) / 10000,
      w: Math.round(w * 10000) / 10000,
      h: Math.round(h * 10000) / 10000
    })
  }
  return out
}

function sanitizeRecord(raw, pageCount, opts = {}) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const count = Math.max(1, Math.floor(Number(pageCount) || 1))
  const updatedAt = Number.isFinite(Number(source.updatedAt)) && Number(source.updatedAt) > 0
    ? Number(source.updatedAt)
    : (Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now())
  return {
    annotations: sanitizeAnnotations(source.annotations, count),
    forms: sanitizeForms(source.forms),
    formFields: sanitizeFormFields(source.formFields, count),
    updatedAt
  }
}

function parseRangeHeader(header, size) {
  if (!header) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(header).trim())
  if (!match) return { invalid: true }
  const total = Number(size)
  if (!Number.isFinite(total) || total < 0) return { invalid: true }
  let start
  let end
  if (match[1] === '' && match[2] === '') return { invalid: true }
  if (match[1] === '') {
    const suffix = Number(match[2])
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true }
    start = Math.max(0, total - suffix)
    end = total - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? total - 1 : Number(match[2])
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= total) {
    return { invalid: true }
  }
  end = Math.min(end, total - 1)
  return { start, end, length: end - start + 1 }
}

class PdfManager {
  constructor(store) {
    this.store = store
    this.files = new Map()
  }

  state() {
    const raw = this.store.get('pdfStudio')
    const docs = raw && raw.docs && typeof raw.docs === 'object' && !Array.isArray(raw.docs) ? raw.docs : {}
    return { version: 1, docs }
  }

  record(id, pageCount) {
    const docs = this.state().docs
    return sanitizeRecord(docs[id], pageCount)
  }

  /** PDF dosyasını doğrular, kaydeder ve görüntüleyici için bilgi döndürür. */
  open(filePath) {
    const resolved = path.resolve(String(filePath || ''))
    if (path.extname(resolved).toLowerCase() !== '.pdf') {
      return { error: 'Yalnızca PDF dosyaları görüntüleyicide açılabilir' }
    }
    let stat
    try {
      stat = fs.statSync(resolved)
    } catch {
      return { error: 'Dosya bulunamadı' }
    }
    if (!stat.isFile()) return { error: 'Dosya bulunamadı' }
    if (stat.size > MAX_PDF_BYTES) return { error: 'PDF dosyası 256 MB sınırını aşıyor' }
    if (stat.size < 5) return { error: 'Geçerli bir PDF dosyası değil' }
    let buffer
    try {
      buffer = fs.readFileSync(resolved)
    } catch (err) {
      return { error: err.message || 'Dosya okunamadı' }
    }
    if (!isPdfBuffer(buffer)) return { error: 'Geçerli bir PDF dosyası değil' }
    const parsed = parsePdfInfo(buffer)
    if (!parsed) return { error: 'Geçerli bir PDF dosyası değil' }
    const id = documentId(resolved)
    if (this.files.size >= 50 && !this.files.has(id)) {
      const oldest = this.files.keys().next().value
      if (oldest !== undefined) this.files.delete(oldest)
    }
    this.files.set(id, { path: resolved, size: stat.size, pageCount: parsed.pageCount })
    const record = this.record(id, parsed.pageCount)
    return {
      ok: true,
      id,
      path: resolved,
      name: path.basename(resolved),
      size: stat.size,
      pageCount: parsed.pageCount,
      pageWidth: parsed.pageWidth,
      pageHeight: parsed.pageHeight,
      rotation: parsed.rotation,
      version: parsed.version,
      formFields: parsed.formFields,
      record,
      url: 'nexora://pdf-file?id=' + encodeURIComponent(id)
    }
  }

  /** Ek açıklama/form kaydını doğrulayıp profile yazar. */
  save(id, raw) {
    const key = String(id || '')
    const entry = this.files.get(key)
    if (!entry) return { error: 'PDF oturumu bulunamadı' }
    const now = Date.now()
    const record = sanitizeRecord(raw, entry.pageCount, { now })
    record.updatedAt = now
    const state = this.state()
    state.docs[key] = record
    const keys = Object.keys(state.docs)
    if (keys.length > MAX_DOCUMENTS) {
      keys
        .sort((a, b) => Number(state.docs[a] && state.docs[a].updatedAt || 0) - Number(state.docs[b] && state.docs[b].updatedAt || 0))
        .slice(0, keys.length - MAX_DOCUMENTS)
        .forEach((old) => { delete state.docs[old] })
    }
    this.store.set('pdfStudio', { version: 1, docs: state.docs })
    return { ok: true, record }
  }

  clear(id) {
    const key = String(id || '')
    const state = this.state()
    if (!state.docs[key]) return { ok: true, record: sanitizeRecord({}, 1) }
    delete state.docs[key]
    this.store.set('pdfStudio', { version: 1, docs: state.docs })
    return { ok: true }
  }

  /** Görüntüleyici sayfasının indirdiği yerel PDF akışı (Range destekli). */
  serve(request) {
    let id = ''
    try {
      id = new URL(request.url).searchParams.get('id') || ''
    } catch {
      id = ''
    }
    const entry = this.files.get(id)
    if (!entry) return new Response('Bulunamadı', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })
    const resolved = path.resolve(entry.path)
    if (path.extname(resolved).toLowerCase() !== '.pdf') {
      return new Response('Yasak', { status: 403 })
    }
    let stat
    try {
      stat = fs.statSync(resolved)
    } catch {
      return new Response('Bulunamadı', { status: 404 })
    }
    const size = stat.size
    const baseHeaders = {
      'content-type': 'application/pdf',
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-disposition': 'inline'
    }
    const rangeHeader = request.headers && typeof request.headers.get === 'function' ? request.headers.get('range') : null
    const range = parseRangeHeader(rangeHeader, size)
    if (range && range.invalid) {
      return new Response(null, { status: 416, headers: { ...baseHeaders, 'content-range': `bytes */${size}` } })
    }
    if (range) {
      const length = range.length
      const chunk = Buffer.allocUnsafe(length)
      let fd = null
      try {
        fd = fs.openSync(resolved, 'r')
        fs.readSync(fd, chunk, 0, length, range.start)
      } catch {
        return new Response('Okunamadı', { status: 500 })
      } finally {
        if (fd !== null) {
          try { fs.closeSync(fd) } catch { /* yoksay */ }
        }
      }
      return new Response(chunk, {
        status: 206,
        headers: {
          ...baseHeaders,
          'content-range': `bytes ${range.start}-${range.end}/${size}`,
          'content-length': String(length)
        }
      })
    }
    try {
      const data = fs.readFileSync(resolved)
      return new Response(data, { status: 200, headers: { ...baseHeaders, 'content-length': String(data.length) } })
    } catch {
      return new Response('Okunamadı', { status: 500 })
    }
  }

  exportText(id, raw) {
    const key = String(id || '')
    const entry = this.files.get(key)
    if (!entry) return { error: 'PDF oturumu bulunamadı' }
    const record = raw ? sanitizeRecord(raw, entry.pageCount) : this.record(key, entry.pageCount)
    const formData = record.formFields.map((field) => ({
      id: field.id,
      name: field.name,
      type: field.type,
      page: field.page + 1,
      value: Object.prototype.hasOwnProperty.call(record.forms, field.id) ? record.forms[field.id] : ''
    }))
    const payload = {
      app: 'Nexora',
      kind: 'pdf-annotations',
      version: 1,
      document: {
        name: path.basename(entry.path),
        pageCount: entry.pageCount
      },
      exportedAt: new Date().toISOString(),
      annotations: record.annotations.map((annotation) => ({ ...annotation, page: annotation.page + 1 })),
      formFields: record.formFields.map((field) => ({ ...field, page: field.page + 1 })),
      forms: record.forms,
      formData
    }
    return {
      ok: true,
      filename: path.basename(entry.path).replace(/\.pdf$/i, '') + '.nexora-pdf.json',
      content: JSON.stringify(payload, null, 2) + '\n',
      count: record.annotations.length,
      formCount: formData.length
    }
  }
}

module.exports = {
  MAX_PDF_BYTES,
  MAX_PAGES,
  MAX_ANNOTATIONS,
  MAX_TEXT,
  MAX_POINTS,
  MAX_FORM_VALUES,
  MAX_FORM_FIELDS,
  MAX_DOCUMENTS,
  DEFAULT_PAGE,
  ANNOTATION_TYPES,
  ANNOTATION_COLORS,
  FORM_FIELD_TYPES,
  isPdfBuffer,
  parsePdfInfo,
  documentId,
  hexToRgb,
  validColor,
  sanitizeAnnotation,
  sanitizeAnnotations,
  sanitizeForms,
  sanitizeFormFields,
  sanitizeRecord,
  parseRangeHeader,
  PdfManager
}
