'use strict'

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const {
  mergeParts,
  parseContentLength,
  parseContentRange,
  segmentRanges,
  sha256File
} = require('./download-utils')

const PROGRESS_INTERVAL = 250
const PROBE_TIMEOUT = 20000
const REQUEST_TIMEOUT = 45000

/* Electron'a bağımlılık yalnızca gerçek istek anında çözülür. Böylece bu
   modül ve birim testleri düz Node.js sürecinde de yüklenebilir. */
function electronRequest(options) {
  const { net } = require('electron')
  return net.request(options)
}

class DownloadCancelledError extends Error {
  constructor() {
    super('İndirme iptal edildi')
    this.code = 'cancelled'
  }
}

class RateLimiter {
  constructor(bytesPerSecond) {
    this.rate = Math.max(0, Number(bytesPerSecond) || 0)
    this.capacity = Math.max(this.rate, 64 * 1024)
    this.tokens = this.capacity
    this.last = Date.now()
  }

  /** Parçayı tüketir; gerekiyorsa beklenecek milisaniyeyi döndürür. */
  consume(bytes) {
    if (this.rate <= 0) return 0
    const now = Date.now()
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) * this.rate) / 1000)
    this.last = now
    this.tokens -= Math.max(0, Number(bytes) || 0)
    if (this.tokens >= 0) return 0
    return Math.max(1, Math.ceil((-this.tokens / this.rate) * 1000))
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function requestHeaders(session) {
  const headers = {
    'Accept-Encoding': 'identity',
    'Cache-Control': 'no-cache',
    Range: 'bytes=0-0'
  }
  try {
    if (session && typeof session.getUserAgent === 'function') {
      const ua = session.getUserAgent()
      if (ua) headers['User-Agent'] = ua
    }
  } catch {
    /* yoksay */
  }
  return headers
}

/**
 * Aralık isteklerini destekleyen HTTP(S) sunucularında parçalı indirme.
 * Chromium oturumunu kullanır; çerezler ve kullanıcı aracısı korunur.
 */
class SegmentedDownload extends EventEmitter {
  constructor(options = {}) {
    super()
    this.id = options.id
    this.url = String(options.url || '')
    this.targetPath = String(options.targetPath || '')
    this.total = Number(options.total) || 0
    this.etag = String(options.etag || '')
    this.lastModified = String(options.lastModified || '')
    this.segments = Number(options.segments) || 4
    this.speedLimit = Number(options.speedLimit) || 0
    this.session = options.session || null
    this.request = options.request || electronRequest
    this.tempDir = options.tempDir || `${this.targetPath}.nexora-part`
    this.statePath = path.join(this.tempDir, 'state.json')
    this.mergePath = `${this.targetPath}.nexora-merge`
    this.ranges = []
    this.received = 0
    this.hash = ''
    this.paused = false
    this.cancelled = false
    this.started = false
    this.finished = false
    this.active = new Set()
    this.requests = new Set()
    this.timers = new Set()
    this.lastProgressAt = 0
    this.lastStateAt = 0
    this.limiter = this.speedLimit > 0 ? new RateLimiter(this.speedLimit) : null
    this.state = null
  }

  partPath(index) {
    return path.join(this.tempDir, `part-${index}`)
  }

  async start() {
    if (this.started) return this.result()
    this.started = true
    await fsp.mkdir(this.tempDir, { recursive: true })
    await this.loadOrCreateState()
    this.received = await this.existingBytes()
    this.emitProgress(true)
    try {
      await Promise.all(this.ranges.map((range) => this.downloadRange(range)))
      await this.finish()
      return this.result()
    } catch (error) {
      if (this.cancelled || error.code === 'cancelled') throw new DownloadCancelledError()
      throw error
    }
  }

  result() {
    return {
      path: this.targetPath,
      received: this.received,
      total: this.total,
      hash: this.hash
    }
  }

  async loadOrCreateState() {
    let saved = null
    try {
      saved = JSON.parse(await fsp.readFile(this.statePath, 'utf8'))
    } catch {
      saved = null
    }
    const valid = saved &&
      Number(saved.total) === this.total &&
      Array.isArray(saved.ranges) &&
      saved.ranges.length > 0 &&
      (!saved.etag || !this.etag || saved.etag === this.etag) &&
      (!saved.lastModified || !this.lastModified || saved.lastModified === this.lastModified)

    if (valid) {
      this.state = saved
      this.ranges = saved.ranges.map((range, index) => ({
        index: Number.isSafeInteger(range.index) ? range.index : index,
        start: Number(range.start),
        end: Number(range.end),
        length: Number(range.length)
      })).filter((range) =>
        Number.isSafeInteger(range.start) &&
        Number.isSafeInteger(range.end) &&
        range.end >= range.start &&
        range.length === range.end - range.start + 1
      )
      if (this.ranges.length) return
    }

    try { await fsp.rm(this.tempDir, { recursive: true, force: true }) } catch { /* yoksay */ }
    await fsp.mkdir(this.tempDir, { recursive: true })
    this.ranges = segmentRanges(this.total, this.segments)
    if (!this.ranges.length) throw new Error('İndirme boyutu geçersiz')
    this.state = {
      url: this.url,
      total: this.total,
      etag: this.etag,
      lastModified: this.lastModified,
      startedAt: Date.now(),
      ranges: this.ranges.map((range) => ({ ...range }))
    }
    await this.writeState(true)
  }

  async existingBytes() {
    let total = 0
    for (const range of this.ranges) {
      try {
        const stat = await fsp.stat(this.partPath(range.index))
        total += Math.min(stat.size, range.length)
      } catch {
        /* parça henüz yok */
      }
    }
    return total
  }

  async writeState(force = false) {
    if (!this.state) return
    const now = Date.now()
    if (!force && now - this.lastStateAt < 1000) return
    this.lastStateAt = now
    const parts = []
    for (const range of this.ranges) {
      let size = 0
      try { size = (await fsp.stat(this.partPath(range.index))).size } catch { /* yoksay */ }
      parts.push({ index: range.index, received: Math.min(size, range.length) })
    }
    this.state.parts = parts
    this.state.updatedAt = now
    try {
      await fsp.writeFile(this.statePath, JSON.stringify(this.state), 'utf8')
    } catch {
      /* geçici durum yazılamazsa indirme sürer */
    }
  }

  emitProgress(force = false) {
    const now = Date.now()
    if (!force && now - this.lastProgressAt < PROGRESS_INTERVAL) return
    this.lastProgressAt = now
    this.emit('progress', {
      received: this.received,
      total: this.total,
      paused: this.paused
    })
    if (now - this.lastStateAt >= 1000) this.writeState().catch(() => {})
  }

  timing(ms) {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      if (!this.cancelled && !this.paused) {
        try { this.resumeResponses() } catch { /* yoksay */ }
      }
    }, Math.max(1, ms))
    this.timers.add(timer)
    return timer
  }

  resumeResponses() {
    for (const response of this.active) {
      try { response.resume() } catch { /* yoksay */ }
    }
  }

  async downloadRange(range) {
    if (this.cancelled) throw new DownloadCancelledError()
    const partPath = this.partPath(range.index)
    let existing = 0
    try { existing = (await fsp.stat(partPath)).size } catch { existing = 0 }
    if (existing > range.length) {
      await fsp.rm(partPath, { force: true })
      existing = 0
    }
    if (existing === range.length) return

    const start = range.start + existing
    const stream = fs.createWriteStream(partPath, { flags: existing > 0 ? 'a' : 'w' })
    const streamErrors = []
    stream.on('error', (error) => streamErrors.push(error))

    await new Promise((resolve, reject) => {
      let settled = false
      let request = null
      let response = null
      let timer = null
      const cleanupTimer = () => {
        if (timer) clearTimeout(timer)
        timer = null
      }
      const finish = (error) => {
        if (settled) return
        settled = true
        cleanupTimer()
        this.requests.delete(request)
        if (response) this.active.delete(response)
        try { if (request) request.abort() } catch { /* yoksay */ }
        stream.end(() => {
          if (error) reject(error)
          else if (streamErrors.length) reject(streamErrors[0])
          else resolve()
        })
      }

      try {
        request = this.request({
          method: 'GET',
          url: this.url,
          session: this.session || undefined,
          useSessionCookies: true,
          redirect: 'follow'
        })
      } catch (error) {
        stream.destroy()
        reject(error)
        return
      }
      this.requests.add(request)

      const headers = requestHeaders(this.session)
      headers.Range = `bytes=${start}-${range.end}`
      for (const [key, value] of Object.entries(headers)) request.setHeader(key, value)

      timer = setTimeout(() => finish(new Error('İndirme isteği zaman aşımına uğradı')), REQUEST_TIMEOUT)

      request.on('response', (res) => {
        if (settled) {
          try { res.resume() } catch { /* yoksay */ }
          return
        }
        this.requests.delete(request)
        response = res
        this.active.add(res)
        const status = Number(res.statusCode) || 0
        const contentRange = parseContentRange(res.headers['content-range'])
        if (status === 416 && existing === range.length) {
          cleanupTimer()
          res.resume()
          finish()
          return
        }
        if (status !== 206 || !contentRange || contentRange.start !== start || contentRange.end !== range.end) {
          cleanupTimer()
          res.resume()
          finish(new Error(status === 200
            ? 'Sunucu aralık indirmeyi desteklemiyor'
            : `Beklenmeyen yanıt (${status})`))
          return
        }

        res.on('data', (chunk) => {
          if (this.cancelled) {
            finish(new DownloadCancelledError())
            return
          }
          if (this.paused) {
            try { res.pause() } catch { /* yoksay */ }
            return
          }
          if (!chunk || !chunk.length) return
          if (streamErrors.length) {
            finish(streamErrors[0])
            return
          }
          const wrote = stream.write(chunk)
          this.received += chunk.length
          this.emitProgress()
          if (this.limiter) {
            const wait = this.limiter.consume(chunk.length)
            if (wait > 0) {
              try { res.pause() } catch { /* yoksay */ }
              this.timing(wait)
            }
          }
          if (!wrote) {
            try { res.pause() } catch { /* yoksay */ }
            stream.once('drain', () => {
              if (!this.cancelled && !this.paused) {
                try { res.resume() } catch { /* yoksay */ }
              }
            })
          }
        })
        res.once('end', () => {
          finish()
        })
        res.once('aborted', () => {
          if (this.cancelled) finish(new DownloadCancelledError())
          else finish(new Error('İndirme bağlantısı kesildi'))
        })
        res.once('error', (error) => {
          finish(error)
        })
        if (this.paused) {
          try { res.pause() } catch { /* yoksay */ }
        }
      })

      request.once('error', (error) => {
        this.requests.delete(request)
        if (this.cancelled) finish(new DownloadCancelledError())
        else finish(error)
      })
      request.end()
    })
  }

  async finish() {
    const sizes = []
    for (const range of this.ranges) {
      let size = 0
      try { size = (await fsp.stat(this.partPath(range.index))).size } catch { size = 0 }
      if (size !== range.length) {
        throw new Error(`Parça ${range.index + 1} eksik (${size}/${range.length})`)
      }
      sizes.push(size)
    }
    const mergedBytes = sizes.reduce((sum, value) => sum + value, 0)
    if (mergedBytes !== this.total) throw new Error('Birleştirilen boyut toplamla uyuşmuyor')
    await mergeParts(this.ranges.map((range) => this.partPath(range.index)), this.mergePath)
    await fsp.rename(this.mergePath, this.targetPath)
    this.hash = await sha256File(this.targetPath)
    this.received = this.total
    this.finished = true
    this.emitProgress(true)
    try { await fsp.rm(this.tempDir, { recursive: true, force: true }) } catch { /* yoksay */ }
    this.emit('done', { path: this.targetPath, total: this.total, hash: this.hash })
  }

  pause() {
    if (this.finished || this.cancelled) return
    this.paused = true
    for (const response of this.active) {
      try { response.pause() } catch { /* yoksay */ }
    }
    this.emitProgress(true)
  }

  resume() {
    if (this.finished || this.cancelled) return
    this.paused = false
    this.resumeResponses()
    this.emitProgress(true)
  }

  async cancel() {
    if (this.cancelled) return
    this.cancelled = true
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    for (const request of this.requests) {
      try { request.abort() } catch { /* yoksay */ }
    }
    this.requests.clear()
    for (const response of this.active) {
      try { response.destroy(new DownloadCancelledError()) } catch { /* yoksay */ }
    }
    this.active.clear()
    try { await fsp.rm(this.tempDir, { recursive: true, force: true }) } catch { /* yoksay */ }
    try { await fsp.rm(this.mergePath, { force: true }) } catch { /* yoksay */ }
  }
}

/** Aralık desteğini ve toplam boyutu öğrenir; desteklenmiyorsa null döner. */
function probeRange(url, session, requestFactory = electronRequest) {
  return new Promise((resolve) => {
    let settled = false
    let request = null
    const timer = setTimeout(() => finish(null), PROBE_TIMEOUT)

    function finish(value) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { if (request) request.abort() } catch { /* yoksay */ }
      resolve(value)
    }

    try {
      request = requestFactory({
        method: 'GET',
        url,
        session: session || undefined,
        useSessionCookies: true,
        redirect: 'follow'
      })
    } catch {
      finish(null)
      return
    }

    for (const [key, value] of Object.entries(requestHeaders(session))) {
      try { request.setHeader(key, value) } catch { /* yoksay */ }
    }

    request.on('response', (response) => {
      const status = Number(response.statusCode) || 0
      const contentRange = parseContentRange(response.headers['content-range'])
      const contentLength = parseContentLength(response.headers['content-length'])
      const acceptRanges = String(response.headers['accept-ranges'] || '').toLowerCase()
      const etag = String(response.headers.etag || '')
      const lastModified = String(response.headers['last-modified'] || '')
      const disposition = String(response.headers['content-disposition'] || '')

      /* Sunucu aralık desteğinin olmadığını açıkça bildiriyorsa (FTP akışı,
         bazı dinamik uç noktalar) 206 denemesi yapmadan akış moduna geç. */
      if (acceptRanges === 'none') {
        finish({
          supported: false,
          total: contentRange && contentRange.total != null ? contentRange.total : contentLength,
          etag,
          lastModified,
          disposition,
          acceptRanges
        })
        return
      }

      if (status === 206 && contentRange && contentRange.total != null) {
        finish({
          supported: true,
          total: contentRange.total,
          etag,
          lastModified,
          disposition,
          acceptRanges
        })
        return
      }

      /* Sunucu aralığı yok saydıysa gövdeyi indirmeye devam etme. */
      finish({
        supported: false,
        total: contentLength,
        etag,
        lastModified,
        disposition,
        acceptRanges
      })
    })

    request.once('error', () => finish(null))
    request.end()
  })
}

module.exports = {
  DownloadCancelledError,
  RateLimiter,
  SegmentedDownload,
  electronRequest,
  probeRange,
  sleep
}
