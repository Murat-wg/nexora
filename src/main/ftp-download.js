'use strict'

/*
 * FTP tek akış indirmesi.
 *
 * Aralık (REST) veya SIZE desteği olmayan sunucularda parçalı motor
 * kullanılamaz. Bu motor dosyayı tek bir RETR akışıyla geçici dosyaya yazar,
 * tamamlanınca hedefe taşır ve SHA-256 özetini hesaplar. Duraklatma/devam,
 * hız sınırı ve iptal SegmentedDownload ile aynı sözleşmeyi izler.
 */

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const { EventEmitter } = require('node:events')
const { DownloadCancelledError, RateLimiter } = require('./segmented-download')
const { sha256File } = require('./download-utils')

const PROGRESS_INTERVAL = 250

class FtpStreamDownload extends EventEmitter {
  constructor(options = {}) {
    super()
    this.id = options.id
    this.url = String(options.url || '')
    this.targetPath = String(options.targetPath || '')
    this.total = Number(options.total) || 0
    this.speedLimit = Number(options.speedLimit) || 0
    this.request = options.request || null
    this.tempPath = options.tempPath || `${this.targetPath}.nexora-part`
    this.stream = null
    this.response = null
    this.req = null
    this.received = 0
    this.hash = ''
    this.paused = false
    this.cancelled = false
    this.started = false
    this.finished = false
    this.streamError = null
    this.flowBlocked = false
    this.rateBlockedUntil = 0
    this.limitTimer = null
    this.lastProgressAt = 0
    this.limiter = this.speedLimit > 0 ? new RateLimiter(this.speedLimit) : null
  }

  result() {
    return {
      path: this.targetPath,
      received: this.received,
      total: this.total || this.received,
      hash: this.hash
    }
  }

  async start() {
    if (this.started) return this.result()
    this.started = true
    if (typeof this.request !== 'function') throw new Error('FTP istek fabrikası bulunamadı')

    await fsp.rm(this.tempPath, { recursive: true, force: true })
    this.stream = fs.createWriteStream(this.tempPath)
    await new Promise((resolve, reject) => {
      this.stream.once('open', resolve)
      this.stream.once('error', reject)
    })
    /* Disk dolu veya izin hatası gibi yazma hataları `end` geri çağrısından
       önce oluşabilir; yakalanmazsa süreç çöker. Hatayı istek iptaline çevir. */
    this.stream.on('error', (error) => {
      this.streamError = error
      try { if (this.req) this.req.abort() } catch { /* yoksay */ }
    })

    try {
      await this._download()
      if (this.streamError) throw this.streamError
      await new Promise((resolve, reject) => {
        const stream = this.stream
        const onError = (error) => { cleanup(); reject(error) }
        const onFinish = () => { cleanup(); resolve() }
        const cleanup = () => {
          stream.removeListener('error', onError)
          stream.removeListener('finish', onFinish)
        }
        stream.once('error', onError)
        stream.once('finish', onFinish)
        try { stream.end() } catch (error) { cleanup(); reject(error) }
      })
      const stat = await fsp.stat(this.tempPath)
      if (this.total && stat.size !== this.total) {
        throw new Error(`FTP indirmesi eksik (${stat.size}/${this.total})`)
      }
      await fsp.rename(this.tempPath, this.targetPath)
      this.hash = await sha256File(this.targetPath)
      this.finished = true
      this.received = stat.size
      this.total = stat.size
      const result = this.result()
      this.emit('done', result)
      return result
    } catch (error) {
      try { this.stream.destroy() } catch { /* yoksay */ }
      try { await fsp.rm(this.tempPath, { recursive: true, force: true }) } catch { /* yoksay */ }
      if (this.cancelled || (error && error.code === 'cancelled')) throw new DownloadCancelledError()
      throw error
    } finally {
      this._clearTimers()
      this.stream = null
      this.req = null
      this.response = null
    }
  }

  _download() {
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (error) => {
        if (settled) return
        settled = true
        if (error) reject(error)
        else resolve()
      }

      let request
      try {
        request = this.request({ method: 'GET', url: this.url })
      } catch (error) {
        finish(error)
        return
      }
      this.req = request
      request.once('error', (error) => finish(error))
      request.once('aborted', () => finish(new Error('FTP indirme bağlantısı kesildi')))
      request.on('response', (response) => {
        if (settled) {
          try { response.resume() } catch { /* yoksay */ }
          return
        }
        const status = Number(response.statusCode) || 0
        if (status !== 200 && status !== 206) {
          finish(new Error(`Beklenmeyen FTP yanıtı (${status})`))
          return
        }
        this.response = response
        response.on('data', (chunk) => this._onData(chunk))
        response.once('end', () => finish(this.streamError))
        response.once('aborted', () => finish(this.streamError || new Error('FTP indirme bağlantısı kesildi')))
        response.once('error', (error) => finish(error))
        if (this.paused) {
          try { response.pause() } catch { /* yoksay */ }
        }
      })
      request.end()
    })
  }

  _onData(chunk) {
    if (this.cancelled || this.paused || !chunk || !chunk.length) return
    this.received += chunk.length
    const wrote = this.stream.write(chunk)
    this._emitProgress()
    if (this.limiter) {
      const wait = this.limiter.consume(chunk.length)
      if (wait > 0 && this.response) {
        this.rateBlockedUntil = Date.now() + wait
        try { this.response.pause() } catch { /* yoksay */ }
        this._clearLimitTimer()
        this.limitTimer = setTimeout(() => {
          this.limitTimer = null
          this.rateBlockedUntil = 0
          this._maybeResume()
        }, wait)
        if (typeof this.limitTimer.unref === 'function') this.limitTimer.unref()
      }
    }
    if (!wrote) {
      this.flowBlocked = true
      if (this.response) {
        try { this.response.pause() } catch { /* yoksay */ }
      }
      this.stream.once('drain', () => {
        this.flowBlocked = false
        this._maybeResume()
      })
    }
  }

  _maybeResume() {
    if (this.paused || this.cancelled || !this.response) return
    if (this.flowBlocked) return
    if (this.rateBlockedUntil > Date.now()) return
    try { this.response.resume() } catch { /* yoksay */ }
  }

  _emitProgress(force = false) {
    const now = Date.now()
    if (!force && now - this.lastProgressAt < PROGRESS_INTERVAL) return
    this.lastProgressAt = now
    this.emit('progress', {
      received: this.received,
      total: this.total,
      paused: this.paused
    })
  }

  _clearLimitTimer() {
    if (this.limitTimer) {
      clearTimeout(this.limitTimer)
      this.limitTimer = null
    }
  }

  _clearTimers() {
    this._clearLimitTimer()
    this.rateBlockedUntil = 0
    this.flowBlocked = false
  }

  pause() {
    if (this.finished || this.cancelled) return
    this.paused = true
    if (this.response) {
      try { this.response.pause() } catch { /* yoksay */ }
    }
    this._emitProgress(true)
  }

  resume() {
    if (this.finished || this.cancelled) return
    this.paused = false
    this._maybeResume()
    this._emitProgress(true)
  }

  async cancel() {
    if (this.cancelled) return
    this.cancelled = true
    this._clearTimers()
    if (this.req) {
      try { this.req.abort() } catch { /* yoksay */ }
    }
    if (this.response) {
      try { this.response.destroy(new DownloadCancelledError()) } catch { /* yoksay */ }
    }
    if (this.stream) {
      try { this.stream.destroy() } catch { /* yoksay */ }
    }
    try { await fsp.rm(this.tempPath, { recursive: true, force: true }) } catch { /* yoksay */ }
  }
}

module.exports = { FtpStreamDownload }
