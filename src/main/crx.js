'use strict'

const fs = require('node:fs')
const path = require('node:path')
const yauzl = require('yauzl')

const CRX_MAGIC = 'Cr24'
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]) /* PK\x03\x04 */
const DEFAULT_MAX_TOTAL_BYTES = 200 * 1024 * 1024
const DEFAULT_MAX_ENTRIES = 10000

/** CRX2/CRX3 başlığını ayırır ve ZIP damgasını doğrular. */
function parseCRX(filePath) {
  const data = fs.readFileSync(filePath)
  if (data.length < 16 || data.toString('ascii', 0, 4) !== CRX_MAGIC) {
    throw new Error('Geçersiz CRX dosyası: Cr24 imzası bulunamadı')
  }
  const version = data.readUInt32LE(4)
  let offset
  const header = { version }
  if (version === 2) {
    if (data.length < 16) throw new Error('CRX2 başlığı eksik')
    const publicKeyLength = data.readUInt32LE(8)
    const signatureLength = data.readUInt32LE(12)
    header.publicKeyLength = publicKeyLength
    header.signatureLength = signatureLength
    header.headerSize = 16 + publicKeyLength + signatureLength
    offset = header.headerSize
  } else if (version === 3) {
    const headerSize = data.readUInt32LE(8)
    header.headerSize = headerSize
    offset = 16 + headerSize
  } else {
    throw new Error(`Desteklenmeyen CRX sürümü: ${version}`)
  }
  if (!Number.isSafeInteger(offset) || offset < 16 || offset + 4 > data.length) {
    throw new Error('CRX başlığı bozuk veya ZIP verisi eksik')
  }
  if (!data.subarray(offset, offset + 4).equals(ZIP_MAGIC)) {
    throw new Error('CRX içinde geçerli bir ZIP verisi bulunamadı')
  }
  return { zipBuffer: data.subarray(offset), header }
}

/** Dosyanın CRX olup olmadığını imza ve sürümden anlar; hata fırlatmaz. */
function isCRX(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r')
    try {
      const head = Buffer.alloc(8)
      if (fs.readSync(fd, head, 0, head.length, 0) !== 8) return false
      return head.toString('ascii', 0, 4) === CRX_MAGIC && [2, 3].includes(head.readUInt32LE(4))
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return false
  }
}

/** Arşiv girdisini hedef dizinin dışına çıkmadan güvenli yola çevirir. */
function safeName(name) {
  if (typeof name !== 'string' || !name) throw new Error('Geçersiz arşiv girdisi adı')
  if (name.includes('\\') || /^[a-zA-Z]:/.test(name) || name.startsWith('/') || /[\u0000-\u001f]/.test(name)) {
    throw new Error('Güvenli olmayan arşiv yolu')
  }
  const parts = name.split('/')
  if (parts.includes('..')) throw new Error('Güvenli olmayan arşiv yolu: ..')
  return parts.filter(Boolean)
}

/** ZIP verisini güvenli biçimde dizine açar (yazma tamamlanınca çözülür). */
function extractZipBuffer(zipBuffer, targetDir, opts = {}) {
  return new Promise((resolve, reject) => {
    const requestedTotal = Number(opts.maxTotalBytes)
    const requestedEntries = Number(opts.maxEntries)
    const maxTotalBytes = requestedTotal > 0 ? requestedTotal : DEFAULT_MAX_TOTAL_BYTES
    const maxEntries = requestedEntries > 0 ? requestedEntries : DEFAULT_MAX_ENTRIES
    const root = path.resolve(targetDir)
    fs.mkdirSync(root, { recursive: true })

    let zip = null
    let settled = false
    let total = 0
    let written = 0
    let entries = 0

    const done = (error) => {
      if (settled) return
      settled = true
      if (zip) {
        try { zip.close() } catch { /* yoksay */ }
      }
      if (error) reject(error)
      else resolve(root)
    }
    const nextEntry = () => {
      if (!settled) zip.readEntry()
    }

    yauzl.fromBuffer(zipBuffer, { lazyEntries: true, autoClose: false }, (err, opened) => {
      if (err) return done(err)
      zip = opened
      zip.readEntry()
      zip.on('entry', (entry) => {
        let parts
        try {
          parts = safeName(entry.fileName)
        } catch (error) {
          return done(error)
        }
        /* Unix modunda S_IFLNK: sembolik bağlantıları reddet. */
        const mode = (entry.externalFileAttributes >>> 16) & 0xffff
        if ((mode & 0o170000) === 0o120000) return done(new Error('Sembolik bağlantı içeren arşiv reddedildi'))

        entries += 1
        total += entry.uncompressedSize || 0
        if (entries > maxEntries) return done(new Error('Arşivde çok fazla dosya var'))
        if (total > maxTotalBytes || written > maxTotalBytes) return done(new Error('Çıkarılan dosyalar çok büyük'))

        const dest = path.resolve(root, ...parts)
        const rel = path.relative(root, dest)
        if (rel.startsWith('..') || path.isAbsolute(rel)) return done(new Error('Güvenli olmayan arşiv yolu'))

        if (/\/$/.test(entry.fileName)) {
          try {
            fs.mkdirSync(dest, { recursive: true })
          } catch (error) {
            return done(error)
          }
          return nextEntry()
        }
        try {
          fs.mkdirSync(path.dirname(dest), { recursive: true })
        } catch (error) {
          return done(error)
        }
        zip.openReadStream(entry, (streamErr, src) => {
          if (streamErr) return done(streamErr)
          const out = fs.createWriteStream(dest, { flags: 'wx' })
          src.on('data', (chunk) => {
            written += chunk.length
            if (written > maxTotalBytes) {
              src.destroy()
              out.destroy()
              done(new Error('Çıkarılan dosyalar çok büyük'))
            }
          })
          src.on('error', done)
          out.on('error', done)
          out.on('finish', nextEntry)
          src.pipe(out)
        })
      })
      zip.on('end', () => done())
      zip.on('error', done)
    })
  })
}

/** Çıkarılan eklentinin manifest.json dosyasını doğrular. */
function readManifest(dir) {
  const file = path.join(dir, 'manifest.json')
  if (!fs.existsSync(file)) throw new Error('manifest.json bulunamadı')
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!manifest || typeof manifest !== 'object') throw new Error('manifest.json geçersiz')
  if (!manifest.name || !manifest.version) throw new Error('manifest.json eksik alanlar içeriyor')
  if (manifest.manifest_version !== 2 && manifest.manifest_version !== 3) {
    throw new Error('Desteklenmeyen manifest sürümü')
  }
  return manifest
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* yoksay */ }
}

/** CRX dosyasını dizine açar ve manifest'i döndürür. */
async function extractCRX(filePath, targetDir, opts = {}) {
  try {
    const { zipBuffer } = parseCRX(filePath)
    await extractZipBuffer(zipBuffer, targetDir, opts)
    return { dir: targetDir, manifest: readManifest(targetDir) }
  } catch (err) {
    cleanup(targetDir)
    throw err
  }
}

/** Düz ZIP dosyasını dizine açar ve manifest'i döndürür. */
async function extractZipFile(filePath, targetDir, opts = {}) {
  try {
    const zipBuffer = fs.readFileSync(filePath)
    if (!zipBuffer.subarray(0, 4).equals(ZIP_MAGIC)) throw new Error('Geçerli bir ZIP dosyası değil')
    await extractZipBuffer(zipBuffer, targetDir, opts)
    return { dir: targetDir, manifest: readManifest(targetDir) }
  } catch (err) {
    cleanup(targetDir)
    throw err
  }
}

module.exports = { parseCRX, extractCRX, extractZipFile, isCRX }
