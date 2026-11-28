'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const { spawn } = require('node:child_process')
const { EventEmitter } = require('node:events')
const { app, dialog, shell } = require('electron')

const yauzl = require('yauzl')
const tarStream = require('tar-stream')

const MAX_PREVIEW = 512 * 1024
const MAX_TOTAL = 2 * 1024 * 1024 * 1024
const MAX_ENTRIES = 20000

const ARCHIVE_RE = /\.(zip|jar|apk|crx|tar|tgz|tar\.gz|tar\.bz2|tar\.xz|gz|bz2|xz|7z|rar|cab|iso|arj|lzh|lha)$/i

const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'json', 'jsonc', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'css', 'scss',
  'less', 'html', 'htm', 'xml', 'csv', 'tsv', 'log', 'ini', 'cfg', 'conf', 'yml', 'yaml', 'toml',
  'py', 'rb', 'go', 'rs', 'java', 'c', 'cpp', 'h', 'hpp', 'cs', 'php', 'sh', 'bat', 'cmd', 'ps1',
  'sql', 'svg', 'properties', 'gradle', 'vue', 'svelte', 'lua'
])

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif'])

const IMAGE_MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon', avif: 'image/avif'
}

/** Girdi adını güvenli, göreli bir POSIX yoluna çevirir (zip-slip koruması). */
function normalizeEntryName(name) {
  let value = String(name || '').replace(/\\/g, '/')
  value = value.replace(/^[a-zA-Z]:/, '').replace(/^\/+/, '')
  const parts = []
  for (const part of value.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      parts.pop()
      continue
    }
    parts.push(part.replace(/[:*?"<>|\u0000-\u001f]/g, '_'))
  }
  return parts.join('/')
}

function safeTarget(root, relative) {
  const clean = normalizeEntryName(relative)
  if (!clean) return null
  const target = path.resolve(root, ...clean.split('/'))
  const base = path.resolve(root) + path.sep
  return target.startsWith(base) ? target : null
}

const MIME_ARCHIVE = {
  'application/zip': { kind: 'zip', compression: null, label: 'ZIP', ext: '.zip' },
  'application/x-zip-compressed': { kind: 'zip', compression: null, label: 'ZIP', ext: '.zip' },
  'application/java-archive': { kind: 'zip', compression: null, label: 'JAR', ext: '.jar' },
  'application/vnd.android.package-archive': { kind: 'zip', compression: null, label: 'APK', ext: '.apk' },
  'application/x-7z-compressed': { kind: 'sevenzip', compression: null, label: '7Z', ext: '.7z' },
  'application/vnd.rar': { kind: 'sevenzip', compression: null, label: 'RAR', ext: '.rar' },
  'application/x-rar-compressed': { kind: 'sevenzip', compression: null, label: 'RAR', ext: '.rar' },
  'application/x-rar': { kind: 'sevenzip', compression: null, label: 'RAR', ext: '.rar' },
  'application/x-tar': { kind: 'tar', compression: null, label: 'TAR', ext: '.tar' },
  'application/gzip': { kind: 'gz', compression: 'gz', label: 'GZ', ext: '.gz' },
  'application/x-gzip': { kind: 'gz', compression: 'gz', label: 'GZ', ext: '.gz' },
  'application/x-bzip2': { kind: 'raw', compression: 'bz2', label: 'BZ2', ext: '.bz2' },
  'application/x-xz': { kind: 'raw', compression: 'xz', label: 'XZ', ext: '.xz' },
  'application/vnd.ms-cab-compressed': { kind: 'sevenzip', compression: null, label: 'CAB', ext: '.cab' },
  'application/x-cab': { kind: 'sevenzip', compression: null, label: 'CAB', ext: '.cab' },
  'application/x-iso9660-image': { kind: 'sevenzip', compression: null, label: 'ISO', ext: '.iso' }
}

/** Dosya imzasından biçim tespiti; uzantı yanlış veya eksik olduğunda kullanılır. */
function sniffArchive(filePath) {
  let fd
  try {
    fd = fs.openSync(filePath, 'r')
    const buf = Buffer.alloc(32784)
    const read = fs.readSync(fd, buf, 0, buf.length, 0)
    const b = buf.subarray(0, read)
    if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5 || b[2] === 7)) {
      return { kind: 'zip', compression: null, label: 'ZIP', ext: '.zip' }
    }
    if (b.length >= 6 && b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf && b[4] === 0x27 && b[5] === 0x1c) {
      return { kind: 'sevenzip', compression: null, label: '7Z', ext: '.7z' }
    }
    if (b.length >= 7 && b[0] === 0x52 && b[1] === 0x61 && b[2] === 0x72 && b[3] === 0x21 && b[4] === 0x1a && b[5] === 0x07) {
      return { kind: 'sevenzip', compression: null, label: 'RAR', ext: '.rar' }
    }
    if (b.length >= 3 && b[0] === 0x1f && b[1] === 0x8b && b[2] === 0x08) {
      return { kind: 'gz', compression: 'gz', label: 'GZ', ext: '.gz' }
    }
    if (b.length >= 262 && b.toString('ascii', 257, 262) === 'ustar') {
      return { kind: 'tar', compression: null, label: 'TAR', ext: '.tar' }
    }
    if (b.length >= 4 && b.toString('ascii', 0, 3) === 'BZh' && b[3] >= 0x31 && b[3] <= 0x39) {
      return { kind: 'raw', compression: 'bz2', label: 'BZ2', ext: '.bz2' }
    }
    if (b.length >= 6 && b[0] === 0xfd && b[1] === 0x37 && b[2] === 0x7a && b[3] === 0x58 && b[4] === 0x5a && b[5] === 0x00) {
      return { kind: 'raw', compression: 'xz', label: 'XZ', ext: '.xz' }
    }
    if (b.length >= 4 && b.toString('ascii', 0, 4) === 'MSCF') {
      return { kind: 'sevenzip', compression: null, label: 'CAB', ext: '.cab' }
    }
    if (b.length >= 32774 && b.toString('ascii', 32769, 32774) === 'CD001') {
      return { kind: 'sevenzip', compression: null, label: 'ISO', ext: '.iso' }
    }
    if (b.length >= 2 && b[0] === 0x60 && b[1] === 0xea) {
      return { kind: 'sevenzip', compression: null, label: 'ARJ', ext: '.arj' }
    }
  } catch {
    /* dosya yok veya okunamıyor */
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch { /* yoksay */ }
    }
  }
  return null
}

function detectByMime(mime) {
  const key = String(mime || '').split(';')[0].trim().toLowerCase()
  return MIME_ARCHIVE[key] ? { ...MIME_ARCHIVE[key] } : null
}

function detect(filePath, mime) {
  const lower = String(filePath || '').toLowerCase()
  let found = null
  if (/\.tar\.gz$/.test(lower) || lower.endsWith('.tgz')) {
    found = { kind: 'tar', compression: 'gz', label: 'TGZ', ext: path.extname(filePath).toLowerCase() }
  } else if (/\.tar\.bz2$/.test(lower)) {
    found = { kind: 'tar', compression: 'bz2', label: 'TAR.BZ2', ext: '.bz2' }
  } else if (/\.tar\.xz$/.test(lower)) {
    found = { kind: 'tar', compression: 'xz', label: 'TAR.XZ', ext: '.xz' }
  } else {
    const ext = path.extname(lower)
    if (ext === '.zip' || ext === '.jar' || ext === '.apk' || ext === '.crx') {
      found = { kind: 'zip', compression: null, label: ext.slice(1).toUpperCase(), ext }
    } else if (ext === '.tar') {
      found = { kind: 'tar', compression: null, label: 'TAR', ext }
    } else if (ext === '.gz') {
      found = { kind: 'gz', compression: 'gz', label: 'GZ', ext }
    } else if (ext === '.bz2' || ext === '.xz') {
      found = { kind: 'raw', compression: ext.slice(1), label: ext.slice(1).toUpperCase(), ext }
    } else if (['.7z', '.rar', '.cab', '.iso', '.arj', '.lzh', '.lha'].includes(ext)) {
      found = { kind: 'sevenzip', compression: null, label: ext.slice(1).toUpperCase(), ext }
    }
  }
  return found || sniffArchive(filePath) || detectByMime(mime)
}

function isArchive(filePath) {
  return !!detect(filePath)
}

/** İndirme kaydı için uzantı + MIME + dosya imzası birlikte kontrol edilir. */
function isArchiveFile(filePath, mime, name) {
  return !!(detect(filePath, mime) || detect(name, mime) || detectByMime(mime))
}

function mimeFor(name) {
  const ext = path.extname(String(name || '')).slice(1).toLowerCase()
  return IMAGE_MIME[ext] || 'application/octet-stream'
}

function isTextName(name) {
  const base = path.basename(String(name || ''))
  const ext = path.extname(base).slice(1).toLowerCase()
  return TEXT_EXT.has(ext) || /^(readme|license|changelog|authors|notice|copying)(\.|$)/i.test(base)
}

function isImageName(name) {
  return IMAGE_EXT.has(path.extname(String(name || '')).slice(1).toLowerCase())
}

function looksLikeText(data) {
  const sample = data.subarray(0, 4096)
  if (!sample.length) return true
  if (sample.includes(0)) return false
  let printable = 0
  for (const byte of sample) {
    if (byte === 9 || byte === 10 || byte === 13 || (byte >= 32 && byte !== 127)) printable++
  }
  return printable / sample.length > 0.9
}

/* yauzl/tar-stream akışları async iterator ile güvenilir biçimde tüketilemiyor;
   olay tabanlı okuma kullanılır ve tüm dinleyiciler tek seferde temizlenir. */
function collectStream(stream, maxBytes = MAX_PREVIEW) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let done = false
    const finish = (error) => {
      if (done) return
      done = true
      stream.removeListener('data', onData)
      stream.removeListener('end', onEnd)
      stream.removeListener('error', onError)
      stream.removeListener('close', onClose)
      if (error) reject(error)
      else resolve({ data: Buffer.concat(chunks), truncated: size >= maxBytes })
    }
    const onData = (chunk) => {
      const room = Math.max(0, maxBytes - size)
      if (chunk.length > room) {
        if (room) chunks.push(chunk.subarray(0, room))
        size = maxBytes
        finish()
        if (typeof stream.destroy === 'function') stream.destroy()
        return
      }
      chunks.push(chunk)
      size += chunk.length
    }
    const onEnd = () => finish()
    const onError = (error) => finish(error)
    const onClose = () => finish()
    stream.on('data', onData)
    stream.on('end', onEnd)
    stream.on('error', onError)
    stream.on('close', onClose)
  })
}

function entryObject(name, size, compressed, dir, modified) {
  const clean = normalizeEntryName(name)
  if (!clean) return null
  return {
    id: clean,
    name: clean.split('/').pop() || clean,
    path: clean,
    size: Math.max(0, Number(size) || 0),
    compressed: Math.max(0, Number(compressed) || 0),
    dir: !!dir,
    modified: modified ? new Date(modified).toISOString() : null
  }
}

/** Arşivde açık klasör girişi olmasa bile ara klasörleri gezilebilir kılar. */
function withVirtualFolders(entries) {
  const seen = new Map()
  for (const entry of entries) {
    if (!entry || !entry.path) continue
    const old = seen.get(entry.path)
    if (!old || (!old.dir && entry.dir)) seen.set(entry.path, entry)
  }
  const result = [...seen.values()]
  for (const entry of [...result]) {
    const parts = entry.path.split('/')
    if (parts.length < 2) continue
    let acc = ''
    for (let i = 0; i < parts.length - 1; i++) {
      acc = acc ? acc + '/' + parts[i] : parts[i]
      if (seen.has(acc)) continue
      const folder = entryObject(acc + '/', 0, 0, true, null)
      if (!folder) continue
      seen.set(acc, folder)
      result.push(folder)
    }
  }
  return result
}

/* ------------------------------- ZIP ---------------------------------- */

function zipEntries(filePath) {
  return new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, autoClose: false }, (err, zip) => {
      if (err) return reject(err)
      const seen = new Set()
      const entries = []
      let stopped = false
      const finish = (error) => {
        if (stopped) return
        stopped = true
        try { zip.close() } catch { /* yoksay */ }
        error ? reject(error) : resolve(entries)
      }
      zip.readEntry()
      zip.on('entry', (entry) => {
        if (entries.length >= MAX_ENTRIES) return finish(new Error('Arşivde çok fazla dosya var'))
        const dir = /\/$/.test(entry.fileName)
        const item = entryObject(entry.fileName, entry.uncompressedSize, entry.compressedSize, dir, entry.getLastModDate())
        if (item && !seen.has(item.path)) {
          seen.add(item.path)
          entries.push(item)
        }
        zip.readEntry()
      })
      zip.on('end', () => finish())
      zip.on('error', finish)
    })
  })
}

function zipRead(filePath, wanted) {
  return new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, autoClose: false }, (err, zip) => {
      if (err) return reject(err)
      let stopped = false
      const finish = (error) => {
        if (stopped) return
        stopped = true
        try { zip.close() } catch { /* yoksay */ }
        if (error) reject(error)
      }
      zip.readEntry()
      zip.on('entry', (entry) => {
        if (/\/$/.test(entry.fileName) || normalizeEntryName(entry.fileName) !== wanted) {
          zip.readEntry()
          return
        }
        zip.openReadStream(entry, (err2, stream) => {
          if (err2) return finish(err2)
          collectStream(stream)
            .then((result) => { finish(); resolve(result) })
            .catch(finish)
        })
      })
      zip.on('end', () => {
        finish()
        resolve({ data: Buffer.alloc(0), truncated: false, missing: true })
      })
      zip.on('error', finish)
    })
  })
}

function zipExtract(filePath, target, wanted) {
  return new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, autoClose: false }, (err, zip) => {
      if (err) return reject(err)
      let count = 0
      let total = 0
      let stopped = false
      const finish = (error) => {
        if (stopped) return
        stopped = true
        try { zip.close() } catch { /* yoksay */ }
        error ? reject(error) : resolve(count)
      }
      zip.readEntry()
      zip.on('entry', (entry) => {
        const name = normalizeEntryName(entry.fileName)
        if (!name) return zip.readEntry()
        if (wanted && !wanted.some((w) => name === w || name.startsWith(w + '/'))) return zip.readEntry()
        total += entry.uncompressedSize || 0
        if (total > MAX_TOTAL) return finish(new Error('Çıkarılan dosyalar çok büyük'))
        const dest = safeTarget(target, name)
        if (!dest) return zip.readEntry()
        if (/\/$/.test(entry.fileName)) {
          fs.mkdirSync(dest, { recursive: true })
          count++
          return zip.readEntry()
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        zip.openReadStream(entry, (err2, src) => {
          if (err2) return finish(err2)
          const out = fs.createWriteStream(dest)
          src.on('error', finish)
          out.on('error', finish)
          out.on('finish', () => {
            count++
            zip.readEntry()
          })
          src.pipe(out)
        })
      })
      zip.on('end', () => finish())
      zip.on('error', finish)
    })
  })
}

/* ------------------------------- TAR ---------------------------------- */

function tarInput(filePath, compression) {
  let stream = fs.createReadStream(filePath)
  if (compression === 'gz') stream = stream.pipe(zlib.createGunzip())
  else if (compression === 'bz2' || compression === 'xz') throw new Error('Bu sıkıştırma için 7-Zip gerekir')
  return stream
}

function tarEntries(filePath, compression) {
  return new Promise((resolve, reject) => {
    const extract = tarStream.extract()
    const entries = []
    let stopped = false
    const finish = (error) => {
      if (stopped) return
      stopped = true
      error ? reject(error) : resolve(entries)
    }
    extract.on('entry', (header, stream, next) => {
      const item = entryObject(header.name, header.size, 0, header.type === 'directory', header.mtime)
      if (item && entries.length < MAX_ENTRIES) entries.push(item)
      stream.on('end', next)
      stream.resume()
    })
    extract.on('finish', () => finish())
    extract.on('error', finish)
    let source
    try {
      source = tarInput(filePath, compression)
    } catch (error) {
      return finish(error)
    }
    source.on('error', finish)
    source.pipe(extract)
  })
}

function tarRead(filePath, compression, wanted) {
  return new Promise((resolve, reject) => {
    const extract = tarStream.extract()
    let stopped = false
    const done = (result) => {
      if (stopped) return
      stopped = true
      resolve(result)
    }
    const fail = (error) => {
      if (stopped) return
      stopped = true
      reject(error)
    }
    const missing = () => ({ data: Buffer.alloc(0), truncated: false, missing: true })
    extract.on('entry', (header, stream, next) => {
      if (normalizeEntryName(header.name) !== wanted || header.type === 'directory') {
        stream.on('end', next)
        stream.resume()
        return
      }
      collectStream(stream)
        .then((result) => {
          done(result)
          stream.resume()
          next()
        })
        .catch((error) => {
          fail(error)
          stream.resume()
          next()
        })
    })
    extract.on('finish', () => done(missing()))
    extract.on('error', fail)
    let source
    try {
      source = tarInput(filePath, compression)
    } catch (error) {
      return fail(error)
    }
    source.on('error', fail)
    source.pipe(extract)
  })
}

function tarExtract(filePath, compression, target, wanted) {
  return new Promise((resolve, reject) => {
    const extract = tarStream.extract()
    let count = 0
    let total = 0
    let stopped = false
    const finish = (error) => {
      if (stopped) return
      stopped = true
      error ? reject(error) : resolve(count)
    }
    extract.on('entry', (header, stream, next) => {
      const name = normalizeEntryName(header.name)
      if (!name || (wanted && !wanted.some((w) => name === w || name.startsWith(w + '/')))) {
        stream.on('end', next)
        stream.resume()
        return
      }
      total += header.size || 0
      if (total > MAX_TOTAL) return finish(new Error('Çıkarılan dosyalar çok büyük'))
      const dest = safeTarget(target, name)
      if (!dest) {
        stream.on('end', next)
        stream.resume()
        return
      }
      if (header.type === 'directory') {
        fs.mkdirSync(dest, { recursive: true })
        count++
        stream.on('end', next)
        stream.resume()
        return
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      const out = fs.createWriteStream(dest)
      out.on('error', finish)
      out.on('close', () => {
        count++
        next()
      })
      stream.on('error', finish)
      stream.pipe(out)
    })
    extract.on('finish', () => finish())
    extract.on('error', finish)
    let source
    try {
      source = tarInput(filePath, compression)
    } catch (error) {
      return finish(error)
    }
    source.on('error', finish)
    source.pipe(extract)
  })
}

/* --------------------------- Tek dosya GZ ------------------------------ */

function rawGzName(filePath) {
  const base = path.basename(filePath)
  return base.replace(/\.(gz|bz2|xz)$/i, '') || 'dosya'
}

function rawGzEntries(filePath) {
  const stat = fs.statSync(filePath)
  return [{
    id: rawGzName(filePath),
    name: rawGzName(filePath),
    path: rawGzName(filePath),
    size: 0,
    compressed: stat.size,
    dir: false,
    modified: new Date(stat.mtimeMs).toISOString()
  }]
}

function rawGzStream(filePath, compression) {
  if (compression === 'gz') return fs.createReadStream(filePath).pipe(zlib.createGunzip())
  throw new Error('Bu sıkıştırma için 7-Zip gerekir')
}

/* ------------------------------- 7-Zip --------------------------------- */

let sevenZipPath = null

function sevenZipBin() {
  if (sevenZipPath) return sevenZipPath
  if (app.isPackaged) {
    sevenZipPath = path.join(
      process.resourcesPath, 'app.asar.unpacked', 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe'
    )
  } else {
    sevenZipPath = require('7zip-bin').path7za
  }
  return sevenZipPath
}

function run7z(args, maxBytes = 16 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(sevenZipBin(), args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      return reject(error)
    }
    const chunks = []
    const errors = []
    let size = 0
    child.stdout.on('data', (chunk) => {
      if (size + chunk.length > maxBytes) return
      chunks.push(chunk)
      size += chunk.length
    })
    child.stderr.on('data', (chunk) => {
      if (errors.length < 8) errors.push(chunk.toString('utf8').slice(0, 2000))
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) {
        return reject(new Error(errors.join('').trim() || `7-Zip çıkış kodu ${code}`))
      }
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
  })
}

function parse7zList(output, filePath) {
  const lines = output.split(/\r?\n/)
  let started = false
  let current = null
  const entries = []
  const push = () => {
    if (!current || !current.rawPath) return
    const item = entryObject(
      current.rawPath, current.size, current.compressed, current.folder, current.modified
    )
    if (item) entries.push(item)
  }
  for (const line of lines) {
    if (/^\s*-{5,}\s*$/.test(line)) {
      if (started && current) push()
      started = true
      current = null
      continue
    }
    if (!started) continue
    const match = /^([A-Za-z][A-Za-z ]*?)\s*=\s*(.*)$/.exec(line)
    if (!match) continue
    const key = match[1].trim()
    const value = match[2].trim()
    if (key === 'Path') {
      if (current) push()
      current = { rawPath: value }
    } else if (current) {
      if (key === 'Folder') current.folder = value === '+'
      else if (key === 'Size') current.size = Number(value) || 0
      else if (key === 'Packed Size') current.compressed = Number(value) || 0
      else if (key === 'Modified') current.modified = value
      else if (key === 'Encrypted' && value === '+') current.encrypted = true
    }
  }
  if (current) push()
  if (!entries.length) {
    const stat = fs.statSync(filePath)
    const name = path.basename(filePath)
    entries.push(entryObject(name, 0, stat.size, false, new Date(stat.mtimeMs)))
  }
  return entries
}

async function sevenZipEntries(filePath) {
  const output = await run7z(['l', '-slt', '--', filePath])
  return parse7zList(output, filePath)
}

async function sevenZipExtract(filePath, target, wanted) {
  const args = ['x', '-y', '-o' + target, '--', filePath, ...(wanted || [])]
  await run7z(args)
  let count = 0
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name)
      if (fs.statSync(full).isDirectory()) walk(full)
      else count++
    }
  }
  try { walk(target) } catch { /* yoksay */ }
  return count
}

async function sevenZipRead(filePath, wanted) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-arc-'))
  try {
    await run7z(['e', '-y', '-o' + temp, '--', filePath, wanted])
    const found = path.join(temp, path.basename(wanted))
    if (!fs.existsSync(found)) return { data: Buffer.alloc(0), truncated: false, missing: true }
    const stat = fs.statSync(found)
    const data = fs.readFileSync(found).subarray(0, MAX_PREVIEW)
    return { data, truncated: stat.size > MAX_PREVIEW }
  } finally {
    try { fs.rmSync(temp, { recursive: true, force: true }) } catch { /* yoksay */ }
  }
}

/* --------------------------- Arşiv yöneticisi --------------------------- */

class ArchiveManager extends EventEmitter {
  constructor(store) {
    super()
    this.store = store
    const saved = store.get('recentArchives', [])
    this.recent = Array.isArray(saved) ? saved.slice(0, 20) : []
  }

  changed() {
    this.emit('changed', this.list())
  }

  list() {
    return this.recent
      .filter((item) => {
        try { return fs.existsSync(item.path) && fs.statSync(item.path).isFile() } catch { return false }
      })
      .map((item) => ({ ...item }))
  }

  saveRecent() {
    this.store.set('recentArchives', this.recent)
    this.changed()
  }

  addRecent(filePath) {
    const resolved = path.resolve(String(filePath || ''))
    const info = detect(resolved)
    if (!info) throw new Error('Desteklenmeyen arşiv biçimi')
    if (!fs.existsSync(resolved)) throw new Error('Dosya bulunamadı')
    const stat = fs.statSync(resolved)
    this.recent = [
      {
        path: resolved,
        name: path.basename(resolved),
        size: stat.size,
        kind: info.label,
        opened: Date.now()
      },
      ...this.recent.filter((item) => item.path !== resolved)
    ].slice(0, 20)
    this.saveRecent()
    return this.list()[0]
  }

  async open(owner) {
    const { canceled, filePaths } = await dialog.showOpenDialog(owner || null, {
      title: 'Sıkıştırılmış dosya aç',
      filters: [
        {
          name: 'Arşivler',
          extensions: [
            'zip', 'tar', 'tgz', 'gz', 'bz2', 'xz', '7z', 'rar', 'cab', 'iso',
            'jar', 'apk', 'crx', 'arj', 'lzh'
          ]
        },
        { name: 'Tüm dosyalar', extensions: ['*'] }
      ],
      properties: ['openFile']
    })
    if (canceled || !filePaths.length) return { canceled: true }
    try {
      return { ok: true, info: this.addRecent(filePaths[0]) }
    } catch (error) {
      return { error: error.message || String(error) }
    }
  }

  async inspect(filePath) {
    const resolved = path.resolve(String(filePath || ''))
    const info = detect(resolved)
    if (!info) throw new Error('Desteklenmeyen arşiv biçimi')
    if (!fs.existsSync(resolved)) throw new Error('Dosya bulunamadı')
    const stat = fs.statSync(resolved)
    let entries
    if (info.kind === 'zip') entries = await zipEntries(resolved)
    else if (info.kind === 'tar') entries = await tarEntries(resolved, info.compression)
    else if (info.kind === 'gz') entries = rawGzEntries(resolved)
    else if (info.kind === 'raw') entries = await sevenZipEntries(resolved)
    else entries = await sevenZipEntries(resolved)
    return {
      path: resolved,
      name: path.basename(resolved),
      kind: info.label,
      size: stat.size,
      entries: withVirtualFolders(entries).slice(0, MAX_ENTRIES)
    }
  }

  async read(filePath, wanted) {
    const resolved = path.resolve(String(filePath || ''))
    const info = detect(resolved)
    if (!info) throw new Error('Desteklenmeyen arşiv biçimi')
    const name = normalizeEntryName(wanted)
    if (!name) throw new Error('Geçersiz dosya adı')
    let result
    if (info.kind === 'zip') result = await zipRead(resolved, name)
    else if (info.kind === 'tar') result = await tarRead(resolved, info.compression, name)
    else if (info.kind === 'gz') {
      const stream = rawGzStream(resolved, info.compression)
      result = await collectStream(stream)
    } else if (info.kind === 'raw') result = await sevenZipRead(resolved, name)
    else result = await sevenZipRead(resolved, name)
    if (result.missing) return { missing: true, name }
    const data = result.data || Buffer.alloc(0)
    const out = { name, size: data.length, truncated: !!result.truncated }
    if (isImageName(name)) {
      out.kind = 'image'
      out.mime = mimeFor(name)
      out.dataUrl = `data:${out.mime};base64,${data.toString('base64')}`
    } else if (isTextName(name) || looksLikeText(data)) {
      out.kind = 'text'
      out.text = data.toString('utf8')
    } else {
      out.kind = 'binary'
      out.hex = data.subarray(0, 256).toString('hex').replace(/(.{2})/g, '$1 ').trim()
    }
    return out
  }

  async extract(filePath, wanted, owner) {
    const resolved = path.resolve(String(filePath || ''))
    const info = detect(resolved)
    if (!info) throw new Error('Desteklenmeyen arşiv biçimi')
    const { canceled, filePaths } = await dialog.showOpenDialog(owner || null, {
      title: 'Çıkarma klasörünü seç',
      properties: ['openDirectory', 'createDirectory']
    })
    if (canceled || !filePaths.length) return { canceled: true }
    const target = filePaths[0]
    fs.mkdirSync(target, { recursive: true })
    const requested = Array.isArray(wanted) && wanted.length ? wanted.map(normalizeEntryName).filter(Boolean) : null
    let count = 0
    if (info.kind === 'zip') count = await zipExtract(resolved, target, requested)
    else if (info.kind === 'tar') count = await tarExtract(resolved, info.compression, target, requested)
    else if (info.kind === 'gz') {
      const dest = safeTarget(target, rawGzName(resolved))
      if (!dest) throw new Error('Güvenli olmayan dosya adı')
      await new Promise((resolve, reject) => {
        const src = rawGzStream(resolved, info.compression)
        const out = fs.createWriteStream(dest)
        src.on('error', reject)
        out.on('error', reject)
        out.on('finish', resolve)
        src.pipe(out)
      })
      count = 1
    } else count = await sevenZipExtract(resolved, target, requested)
    shell.openPath(target).catch(() => {})
    this.addRecent(resolved)
    return { ok: true, target, count }
  }

  reveal(filePath) {
    if (!filePath) return false
    shell.showItemInFolder(path.resolve(filePath))
    return true
  }

  remove(filePath) {
    this.recent = this.recent.filter((item) => item.path !== filePath)
    this.saveRecent()
    return this.list()
  }

  clear() {
    this.recent = []
    this.saveRecent()
    return this.list()
  }
}

module.exports = { ArchiveManager, detect, isArchive, isArchiveFile, normalizeEntryName, safeTarget, ARCHIVE_RE }
