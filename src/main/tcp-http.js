'use strict'

/*
 * HTTP/1.1 istemcisi — C++ TCP soketi üzerinden.
 *
 * `segmented-download.js` Chromium'un `net.request` nesnesine benzer bir
 * arabirim bekler. Bu modül aynı sözleşmeyi (setHeader/end/abort, response
 * olayı, data/end/aborted) düz TCP üzerinden sağlar. Yalnızca `http://`
 * adresleri desteklenir; HTTPS, proxy, çerez ve TLS Chromium katmanında kalır.
 */

const { EventEmitter } = require('node:events')

const MAX_REDIRECTS = 5
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308])
const MAX_HEADER_BYTES = 64 * 1024

function isTcpEligible(url) {
  try {
    return new URL(String(url || '')).protocol === 'http:'
  } catch {
    return false
  }
}

class TcpHttpResponse extends EventEmitter {
  constructor(statusCode, headers, request) {
    super()
    this.statusCode = statusCode
    this.headers = headers
    this.statusMessage = ''
    this.httpVersion = '1.1'
    this._request = request
  }

  pause() {
    this._request.pause()
  }

  resume() {
    this._request.resume()
  }

  destroy(error) {
    this._request.destroy(error)
  }
}

class TcpHttpRequest extends EventEmitter {
  constructor(options, tcp) {
    super()
    this.tcp = tcp
    this.method = String(options.method || 'GET').toUpperCase()
    this.url = String(options.url || '')
    this.timeout = Number(options.timeout) > 0 ? Number(options.timeout) : 60000
    this.redirect = options.redirect === 'manual' ? 'manual' : 'follow'
    this.headers = {}

    this._connection = null
    this._buffer = Buffer.alloc(0)
    this._state = 'idle'
    this._response = null
    this._aborted = false
    this._done = false
    this._paused = false
    this._timer = null
    this._redirects = 0
    this._bodyMode = 'close'
    this._remaining = 0
    this._chunkState = 'size'
    this._chunkRemaining = 0
  }

  setHeader(name, value) {
    if (name === undefined || value === undefined) return
    this.headers[String(name)] = String(value)
  }

  getHeader(name) {
    const key = String(name).toLowerCase()
    for (const [header, value] of Object.entries(this.headers)) {
      if (header.toLowerCase() === key) return value
    }
    return undefined
  }

  removeHeader(name) {
    const key = String(name).toLowerCase()
    for (const header of Object.keys(this.headers)) {
      if (header.toLowerCase() === key) delete this.headers[header]
    }
  }

  end(chunk) {
    this._start(chunk)
  }

  abort() {
    if (this._done || this._aborted) return
    this._aborted = true
    this._cleanup()
    this._closeConnection()
  }

  pause() {
    if (this._done) return
    this._paused = true
    if (this._connection) this._connection.pause()
  }

  resume() {
    if (this._done) return
    this._paused = false
    if (this._connection) this._connection.resume()
    this._drainBody()
  }

  destroy(error) {
    if (this._done) return
    this._aborted = true
    this._cleanup()
    this._closeConnection()
    if (error) this._emitError(error)
  }

  _start(chunk) {
    if (this._state !== 'idle') return
    this._state = 'headers'
    this._open(this.url)
    if (chunk && this._connection) {
      const body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      this._connection.send(body)
    }
  }

  _open(url) {
    if (this._aborted) return
    let parsed = null
    try {
      parsed = new URL(url)
    } catch {
      this._fail(new Error('Geçersiz indirme adresi'))
      return
    }
    if (parsed.protocol !== 'http:') {
      this._fail(new Error('TCP aktarımı yalnızca http:// adreslerini destekler'))
      return
    }

    const host = parsed.hostname
    const port = Number(parsed.port) || 80
    const target = `${parsed.pathname || '/'}${parsed.search || ''}`

    let connection = null
    try {
      connection = this.tcp.connect(host, port, { timeout: this.timeout })
    } catch (error) {
      this._fail(error)
      return
    }
    this._connection = connection

    const headers = { ...this.headers, Host: parsed.host, Connection: 'close' }
    const lines = [`${this.method} ${target} HTTP/1.1`]
    for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`)
    lines.push('', '')
    const head = lines.join('\r\n')

    connection.once('connect', () => {
      if (this._aborted || this._connection !== connection) return
      try {
        connection.setNoDelay(true)
        connection.send(head)
      } catch (error) {
        this._fail(error)
      }
    })
    connection.on('data', (chunk) => {
      if (this._connection !== connection) return
      this._onData(chunk)
    })
    connection.once('error', (error) => {
      if (this._connection !== connection) return
      this._fail(error)
    })
    connection.once('close', () => {
      if (this._connection !== connection) return
      this._onClose()
    })

    this._timer = setTimeout(() => {
      this._fail(new Error('TCP indirme isteği zaman aşımına uğradı'))
    }, this.timeout)
  }

  _onData(chunk) {
    if (this._aborted || this._done || !chunk || !chunk.length) return
    this._buffer = this._buffer.length ? Buffer.concat([this._buffer, chunk]) : Buffer.from(chunk)

    if (this._state === 'headers') {
      this._parseHeaders()
    }
    if (this._state === 'body') {
      this._drainBody()
    }
  }

  _parseHeaders() {
    const end = this._buffer.indexOf('\r\n\r\n')
    if (end < 0) {
      if (this._buffer.length > MAX_HEADER_BYTES) {
        this._fail(new Error('Sunucu yanıt başlıkları çok büyük'))
      }
      return
    }

    const raw = this._buffer.subarray(0, end).toString('latin1')
    this._buffer = this._buffer.subarray(end + 4)

    const rows = raw.split('\r\n')
    const statusLine = /^HTTP\/\d\.\d\s+(\d{3})\s*(.*)$/.exec(rows.shift() || '')
    if (!statusLine) {
      this._fail(new Error('Geçersiz HTTP yanıtı'))
      return
    }

    const statusCode = Number(statusLine[1])
    const headers = {}
    for (const row of rows) {
      if (!row) continue
      const index = row.indexOf(':')
      if (index <= 0) continue
      const name = row.slice(0, index).trim().toLowerCase()
      const value = row.slice(index + 1).trim()
      if (!name) continue
      if (name === 'set-cookie') {
        if (!Array.isArray(headers[name])) headers[name] = []
        headers[name].push(value)
      } else if (headers[name] !== undefined) {
        headers[name] = `${headers[name]}, ${value}`
      } else {
        headers[name] = value
      }
    }

    if (this.redirect === 'follow' && REDIRECT_CODES.has(statusCode) && headers.location) {
      this._redirects += 1
      if (this._redirects > MAX_REDIRECTS) {
        this._fail(new Error('Çok fazla HTTP yönlendirmesi'))
        return
      }
      let next = ''
      try {
        next = new URL(headers.location, this.url).toString()
      } catch {
        this._fail(new Error('Geçersiz yönlendirme adresi'))
        return
      }
      this.url = next
      this._buffer = Buffer.alloc(0)
      this._state = 'headers'
      this._closeConnection()
      this._open(next)
      return
    }

    const response = new TcpHttpResponse(statusCode, headers, this)
    response.statusMessage = statusLine[2] || ''
    this._response = response
    this._state = 'body'

    const transfer = String(headers['transfer-encoding'] || '').toLowerCase()
    if (transfer.includes('chunked')) {
      this._bodyMode = 'chunked'
    } else if (headers['content-length'] !== undefined) {
      const length = Number(headers['content-length'])
      this._bodyMode = Number.isFinite(length) && length >= 0 ? 'length' : 'close'
      this._remaining = this._bodyMode === 'length' ? length : 0
    } else {
      this._bodyMode = 'close'
    }

    this.emit('response', response)

    if (this._bodyMode === 'length' && this._remaining === 0) {
      this._finishBody()
      return
    }
    this._drainBody()
  }

  _drainBody() {
    if (this._aborted || this._done || this._state !== 'body' || this._paused) return

    if (this._bodyMode === 'chunked') {
      this._drainChunked()
      return
    }

    if (this._bodyMode === 'length') {
      while (this._remaining > 0 && this._buffer.length > 0 && !this._paused) {
        const take = Math.min(this._remaining, this._buffer.length)
        const piece = this._buffer.subarray(0, take)
        this._buffer = this._buffer.subarray(take)
        this._remaining -= take
        this._emitData(piece)
        if (this._remaining === 0) {
          this._finishBody()
          return
        }
      }
      return
    }

    if (this._buffer.length > 0) {
      const piece = this._buffer
      this._buffer = Buffer.alloc(0)
      this._emitData(piece)
    }
  }

  _drainChunked() {
    for (;;) {
      if (this._aborted || this._done || this._paused) return

      if (this._chunkState === 'size') {
        const index = this._buffer.indexOf('\r\n')
        if (index < 0) return
        const line = this._buffer.subarray(0, index).toString('ascii').split(';')[0].trim()
        this._buffer = this._buffer.subarray(index + 2)
        const size = parseInt(line, 16)
        if (!Number.isFinite(size) || size < 0) {
          this._fail(new Error('Geçersiz parça boyutu'))
          return
        }
        if (size === 0) {
          this._chunkState = 'trailer'
          continue
        }
        this._chunkRemaining = size
        this._chunkState = 'data'
      }

      if (this._chunkState === 'data') {
        if (this._buffer.length === 0) return
        const take = Math.min(this._chunkRemaining, this._buffer.length)
        const piece = this._buffer.subarray(0, take)
        this._buffer = this._buffer.subarray(take)
        this._chunkRemaining -= take
        this._emitData(piece)
        if (this._chunkRemaining === 0) this._chunkState = 'crlf'
      }

      if (this._chunkState === 'crlf') {
        if (this._buffer.length < 2) return
        this._buffer = this._buffer.subarray(2)
        this._chunkState = 'size'
      }

      if (this._chunkState === 'trailer') {
        const index = this._buffer.indexOf('\r\n')
        if (index < 0) return
        this._buffer = this._buffer.subarray(index + 2)
        this._finishBody()
        return
      }
    }
  }

  _emitData(piece) {
    if (!this._response || !piece || !piece.length) return
    this._response.emit('data', Buffer.from(piece))
  }

  _finishBody() {
    if (this._done || this._aborted) return
    this._state = 'done'
    this._done = true
    this._cleanup()
    this._closeConnection()
    if (this._response) this._response.emit('end')
  }

  _onClose() {
    if (this._aborted || this._done) return
    if (this._state === 'body' && this._bodyMode === 'close' && this._buffer.length === 0) {
      this._finishBody()
      return
    }
    if (this._state === 'body' && this._bodyMode === 'close') {
      this._drainBody()
      this._finishBody()
      return
    }
    if (this._state === 'headers') {
      this._fail(new Error('Sunucu yanıtı tamamlanmadan bağlantı kapandı'))
      return
    }
    if (this._response) {
      this._response.emit('aborted')
    }
    this._fail(new Error('İndirme bağlantısı kapandı'))
  }

  _fail(error) {
    if (this._done || this._aborted) return
    this._done = true
    this._cleanup()
    this._closeConnection()
    this._emitError(error)
    if (this._response) this._response.emit('aborted')
  }

  _emitError(error) {
    const normalized = error instanceof Error ? error : new Error(String(error))
    const target = this._response || this
    if (target.listenerCount('error') > 0) target.emit('error', normalized)
  }

  _cleanup() {
    if (this._timer) {
      clearTimeout(this._timer)
      this._timer = null
    }
  }

  _closeConnection() {
    const connection = this._connection
    this._connection = null
    if (!connection) return
    try { connection.close() } catch { /* yoksay */ }
  }
}

function createTcpRequestFactory(tcp) {
  const module = tcp || require('./tcp')
  return function tcpRequest(options) {
    return new TcpHttpRequest(options || {}, module)
  }
}

module.exports = {
  MAX_REDIRECTS,
  TcpHttpRequest,
  TcpHttpResponse,
  createTcpRequestFactory,
  isTcpEligible
}
