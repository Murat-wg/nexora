'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

/* İndirme katmanının yan etkisiz yardımcıları. Bu dosya Electron'a bağlı
   değildir; birim testleri tarayıcı başlatmadan çalışabilir. */

const INSTALLER_RE = /\.(exe|msi)$/i
const EXECUTABLE_RE = /\.(exe|bat|cmd|com|scr|msi|msp|mst|hta|ps1|psm1|pif|vbs|vbe|js|jse|wsf|wsh|scf|lnk|appref-ms|gadget|cpl|sys|drv|ocx)$/i
const ARCHIVE_RE = /\.(zip|jar|apk|crx|tar|tgz|tar\.gz|tar\.bz2|tar\.xz|gz|bz2|xz|7z|rar|cab|iso|arj|lzh|lha)$/i
const ARCHIVE_MIME_RE = /^application\/(zip|x-zip-compressed|java-archive|vnd\.android\.package-archive|x-7z-compressed|vnd\.rar|x-rar(-compressed)?|x-tar|gzip|x-gzip|x-bzip2|x-64-compressed|x-xz|x-cab|vnd\.ms-cab-compressed|x-iso9660-image)(;|$)/i

function clampInt(value, fallback, min, max) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}

/** "bytes 0-0/12345" veya "bytes 100-199/*" biçimini ayrıştırır. */
function parseContentRange(value) {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(String(value == null ? '' : value).trim())
  if (!match) return null
  const start = Number(match[1])
  const end = Number(match[2])
  const total = match[3] === '*' ? null : Number(match[3])
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return null
  if (total != null && (!Number.isSafeInteger(total) || total < end + 1)) return null
  return { start, end, total, length: end - start + 1 }
}

function parseContentLength(value) {
  const parsed = Number(String(value == null ? '' : value).trim())
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
}

/** Kullanıcıdan gelen SHA-256 metnini 64 karakterlik küçük hex'e indirger. */
function normalizeHash(value) {
  const hash = String(value == null ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/^sha-?256\s*[:=]?\s*/, '')
    .replace(/[\s-]/g, '')
  return /^[a-f0-9]{64}$/.test(hash) ? hash : null
}

/** Toplam baytı en fazla `requested` parçaya böler. */
function segmentRanges(total, requested) {
  if (!Number.isSafeInteger(total) || total <= 0) return []
  const count = clampInt(requested, 1, 1, 16)
  const usable = Math.max(1, Math.min(count, total))
  const ranges = []
  let start = 0
  for (let index = 0; index < usable; index++) {
    const end = index === usable - 1
      ? total - 1
      : Math.floor(((index + 1) * total) / usable) - 1
    if (end >= start) {
      ranges.push({ index: ranges.length, start, end, length: end - start + 1 })
      start = end + 1
    }
  }
  return ranges
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

/** Parça dosyalarını sırayla birleştirir; hedef daha önce varsa üzerine yazar. */
async function mergeParts(parts, targetPath) {
  const out = fs.createWriteStream(targetPath, { flags: 'w' })
  let outError = null
  let finished = false
  out.on('error', (error) => { outError = error })
  try {
    for (const part of parts) {
      if (outError) throw outError
      await new Promise((resolve, reject) => {
        const input = fs.createReadStream(part)
        let settled = false
        const finish = (error) => {
          if (settled) return
          settled = true
          input.destroy()
          if (error) reject(error)
          else if (outError) reject(outError)
          else resolve()
        }
        input.once('error', finish)
        input.once('end', () => finish())
        input.pipe(out, { end: false })
      })
    }
    await new Promise((resolve, reject) => {
      if (outError) {
        reject(outError)
        return
      }
      out.end(() => (outError ? reject(outError) : resolve()))
    })
    finished = true
  } finally {
    if (!finished) {
      try { out.destroy() } catch { /* yoksay */ }
    }
  }
}

function isInstallerFile(filePath) {
  return INSTALLER_RE.test(String(filePath || ''))
}

function isExecutableName(filePath) {
  return EXECUTABLE_RE.test(String(filePath || ''))
}

function isRiskyDownload(filename, mime) {
  const name = String(filename || '')
  return isExecutableName(name) || ARCHIVE_RE.test(name) || ARCHIVE_MIME_RE.test(String(mime || ''))
}

function parseDefenderResult(result = {}) {
  const code = Number(result.code)
  const text = `${result.stdout || ''}\n${result.stderr || ''}`.trim()
  const line = text.split(/\r?\n/).map((value) => value.trim()).find(Boolean) || ''

  if (result.timedOut) return { state: 'error', detail: 'Tarama zaman aşımına uğradı' }

  if (code === 0) {
    const suspicious = /(threat detected|threats? found|malware found|virus found|trojan found|tehdit bulundu|tehdit algılandı)/i
    if (suspicious.test(text) && !/no threats?/i.test(text)) {
      return { state: 'threat', detail: line || 'Tehdit bulundu' }
    }
    return { state: 'clean', detail: 'Tehdit bulunamadı' }
  }
  if (code === 2) return { state: 'threat', detail: line || 'Tehdit bulundu' }
  return {
    state: 'error',
    detail: line || (Number.isFinite(code) ? `MpCmdRun çıkış kodu ${code}` : 'Tarama başlatılamadı')
  }
}

/** Windows Defender CLI adaylarını (platform sürümleri dâhil) listeler. */
function defenderCandidates(env = process.env) {
  const programData = env.ProgramData || 'C:\\ProgramData'
  const programFiles = env.ProgramFiles || 'C:\\Program Files'
  const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  const candidates = [
    path.join(programFiles, 'Windows Defender', 'MpCmdRun.exe'),
    path.join(programFilesX86, 'Windows Defender', 'MpCmdRun.exe')
  ]
  const platformRoot = path.join(programData, 'Microsoft', 'Windows Defender', 'Platform')
  try {
    const versions = fs.readdirSync(platformRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse()
    for (const version of versions) {
      candidates.push(path.join(platformRoot, version, 'MpCmdRun.exe'))
    }
  } catch {
    /* Defender platform dizini yoksa yalnızca sabit yollar denenir. */
  }
  return candidates
}

function findDefender(env = process.env) {
  if (process.platform !== 'win32' && env !== process.env) {
    /* Testlerde Windows olmayan ortamda da adayları doğrulayabilmek için
       yalnızca gerçek çalışma zamanında platforma bakılır. */
  }
  for (const candidate of defenderCandidates(env)) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      /* yoksay */
    }
  }
  return null
}

module.exports = {
  ARCHIVE_RE,
  EXECUTABLE_RE,
  INSTALLER_RE,
  clampInt,
  defenderCandidates,
  findDefender,
  isExecutableName,
  isInstallerFile,
  isRiskyDownload,
  mergeParts,
  normalizeHash,
  parseContentLength,
  parseContentRange,
  parseDefenderResult,
  segmentRanges,
  sha256File
}
