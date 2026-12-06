'use strict'

/*
 * FTP istemcisi — düz FTP için C++ Winsock TCP katmanı (veya JS `net`
 * yedeği), FTPS için Node.js TLS yığını üzerinde çalışır.
 *
 * Chromium FTP desteğini kaldırdığı için `ftp://`, `ftps://` ve `ftpes://`
 * indirmeleri bu modülle yapılır. Desteklenen aktarım modları:
 *   - pasif mod (EPSV, ardından PASV) ve aktif mod (EPRT/PORT) geri dönüşü
 *   - örtük FTPS (`ftps://`, varsayılan 990) ve açık FTPS (`ftpes://`, AUTH TLS)
 *   - SIZE/REST desteklemeyen sunucularda akış indirmesi (bkz. ftp-download.js)
 *
 * `createFtpRequestFactory` çıktısı, `segmented-download.js` içindeki
 * `net.request` benzeri sözleşmeyi sağlar: setHeader/end/abort, response
 * olayı, data/end/aborted ve pause/resume. Böylece FTP indirmeleri HTTP Range
 * parçalı indirme motoruyla aynı yolu kullanır; aralık desteklenmiyorsa
 * indirme yöneticisi tek akış motoruna geçer.
 */

const net = require('node:net')
const tls = require('node:tls')
const dgram = require('node:dgram')
const path = require('node:path')
const { EventEmitter } = require('node:events')

const DEFAULT_PORT = 21
const IMPLICIT_TLS_PORT = 990
const COMMAND_TIMEOUT = 30000
const DATA_TIMEOUT = 60000
const MAX_LINE = 16 * 1024
const MAX_BUFFER = 128 * 1024
const FTP_PROTOCOLS = new Set(['ftp:', 'ftps:', 'ftpes:'])

function decode(value) {
  try {
    return decodeURIComponent(String(value == null ? '' : value))
  } catch {
    return null
  }
}

function hasControlChars(value) {
  return /[\r\n\u0000]/.test(String(value == null ? '' : value))
}

function isIpAddress(host) {
  return net.isIP(String(host || '')) !== 0
}

/**
 * `ftp://`, `ftpes://` veya `ftps://` adresini çözer.
 * Geçersiz veya kontrol karakteri içeren adreslerde `null` döndürür.
 */
function parseFtpUrl(raw) {
  let url
  try {
    url = new URL(String(raw == null ? '' : raw))
  } catch {
    return null
  }
  if (!FTP_PROTOCOLS.has(url.protocol)) return null
  if (!url.hostname) return null

  const host = url.hostname.replace(/^\[|\]$/g, '')
  const defaultPort = url.protocol === 'ftps:' ? IMPLICIT_TLS_PORT : DEFAULT_PORT
  const port = url.port ? Number(url.port) : defaultPort
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) return null

  const rawUser = url.username ? decode(url.username) : ''
  const rawPass = url.password ? decode(url.password) : ''
  if (rawUser === null || rawPass === null) return null

  const user = rawUser || 'anonymous'
  const password = url.username || url.password ? rawPass : 'anonymous@nexora'
  if (hasControlChars(user) || hasControlChars(password) || hasControlChars(host)) return null

  const decodedPath = decode(url.pathname || '/')
  if (decodedPath === null || hasControlChars(decodedPath)) return null

  let filePath = decodedPath.replace(/;type=[aid]$/i, '')
  if (!filePath.startsWith('/')) filePath = '/' + filePath
  const directory = !filePath || filePath.endsWith('/')
  const filename = directory ? '' : path.posix.basename(filePath)
  if (filename === '.' || filename === '..') return null

  return {
    host,
    port,
    user,
    password,
    path: filePath,
    filename,
    directory,
    anonymous: !url.username && !url.password,
    tls: url.protocol === 'ftps:' ? 'implicit' : url.protocol === 'ftpes:' ? 'explicit' : 'none'
  }
}

function isFtpEligible(url) {
  try {
    return FTP_PROTOCOLS.has(new URL(String(url || '')).protocol)
  } catch {
    return false
  }
}

function waitFor(emitter, event, timeout, label) {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => finish(new Error(label || 'FTP bağlantısı zaman aşımına uğradı')), timeout)
    const cleanup = () => {
      clearTimeout(timer)
      emitter.removeListener(event, onEvent)
      emitter.removeListener('error', onError)
    }
    const finish = (error) => {
      if (settled) return
      settled = true
      cleanup()
      if (error) reject(error)
      else resolve()
    }
    const onEvent = () => finish(null)
    const onError = (error) => finish(error)
    emitter.once(event, onEvent)
    emitter.once('error', onError)
  })
}

/* Node `net`/`tls` soketlerini FtpControl ve FtpRequest sözleşmesine uyarlar. */
class SocketChannel extends EventEmitter {
  constructor(socket, options = {}) {
    super()
    this.socket = socket
    this.connected = false
    this.closed = false
    this.secure = !!options.secure
    this._forwardData = (chunk) => this.emit('data', chunk)
    this._forwardError = (error) => this.emit('error', error)
    this._forwardClose = () => {
      if (this.closed) return
      this.closed = true
      this.emit('close')
    }
    this._forwardConnect = () => {
      if (this.connected) return
      this.connected = true
      this.emit('connect')
    }
    socket.on('data', this._forwardData)
    socket.on('error', this._forwardError)
    socket.on('close', this._forwardClose)
    if (this.secure) socket.once('secureConnect', this._forwardConnect)
    else socket.once('connect', this._forwardConnect)
  }

  get rawSocket() {
    return this.socket
  }

  detach() {
    if (!this.socket) return
    this.socket.removeListener('data', this._forwardData)
    this.socket.removeListener('error', this._forwardError)
    this.socket.removeListener('close', this._forwardClose)
    this.socket.removeListener('secureConnect', this._forwardConnect)
    this.socket.removeListener('connect', this._forwardConnect)
  }

  send(data) {
    if (this.closed || !this.socket || this.socket.destroyed) {
      throw new Error('FTP bağlantısı kapalı')
    }
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(String(data))
    this.socket.write(buffer)
    return buffer.length
  }

  close() {
    if (!this.socket || this.socket.destroyed) return
    try { this.socket.destroy() } catch { /* yoksay */ }
  }

  pause() {
    if (this.socket) this.socket.pause()
  }

  resume() {
    if (this.socket) this.socket.resume()
  }
}

/* UDP bağlantısı paket göndermez; yerel arayüz adresini öğrenmek için kullanılır. */
function localAddressFor(host, port) {
  return new Promise((resolve) => {
    const fallback = net.isIPv6(host) ? '::1' : '127.0.0.1'
    let socket
    try {
      socket = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4')
    } catch {
      resolve(fallback)
      return
    }
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      try { socket.close() } catch { /* yoksay */ }
      resolve(value || fallback)
    }
    socket.once('error', () => finish(fallback))
    try {
      socket.connect(Number(port), String(host), () => {
        try { finish(socket.address().address) } catch { finish(fallback) }
      })
    } catch {
      finish(fallback)
    }
  })
}

/* FTP yanıtlarını satır satır ayrıştırır; çok satırlı yanıtları birleştirir. */
class FtpControl extends EventEmitter {
  constructor(tcp, host, port, timeout = COMMAND_TIMEOUT, options = {}) {
    super()
    this.tcp = tcp
    this.host = host
    this.port = port
    this.timeout = timeout
    this.tlsMode = options.tls || 'none'
    this.tlsOptions = options.tlsOptions || {}
    this.serverName = isIpAddress(host) ? undefined : host
    this.tlsSession = null
    this.protectedData = false
    this.connection = null
    this.buffer = ''
    this.waiters = []
    this.multiline = null
    this.lastResponse = null
    this.closed = false
  }

  get tls() {
    return this.tlsMode !== 'none'
  }

  async open() {
    this.connection = this.tlsMode === 'none'
      ? await this._openPlain()
      : this.tlsMode === 'implicit'
        ? await this._openTls()
        : await this._openPlainSocket()
    this._attach(this.connection)

    /* Karşılama yanıtı `connect` ile aynı turda gelebilir; bu durumda
       `_dispatch` onu `lastResponse` alanına yazar. */
    let greeting = this.lastResponse
    this.lastResponse = null
    if (!greeting) greeting = await this.waitFinal(this.timeout)
    if (greeting.code === 120) greeting = await this.waitFinal(this.timeout)
    if (greeting.code !== 220) {
      throw new Error(`FTP sunucusu bağlantıyı reddetti (${greeting.code})`)
    }

    if (this.tlsMode === 'explicit') {
      const response = await this.command('AUTH TLS')
      if (response.code !== 234 && response.code !== 334) {
        throw new Error(`FTP sunucusu TLS başlatmayı reddetti (${response.code})`)
      }
      await this._upgradeTls()
    }
    return greeting
  }

  async _openPlain() {
    const connection = this.tcp.connect(this.host, this.port, { timeout: this.timeout })
    await waitFor(connection, 'connect', this.timeout, 'FTP bağlantısı zaman aşımına uğradı')
    return connection
  }

  /* Açık FTPS'te kontrol soketi TLS'e yükseltileceği için ham Node soketi gerekir. */
  async _openPlainSocket() {
    const socket = net.connect({ host: this.host, port: this.port })
    const channel = new SocketChannel(socket)
    await waitFor(channel, 'connect', this.timeout, 'FTP bağlantısı zaman aşımına uğradı')
    return channel
  }

  async _openTls(existingSocket = null, targetPort = 0) {
    const options = { ...this.tlsOptions, minVersion: 'TLSv1.2', host: this.host }
    if (existingSocket) {
      options.socket = existingSocket
    } else {
      options.port = targetPort || this.port
      if (this.tlsSession) options.session = this.tlsSession
    }
    if (this.serverName) options.servername = this.serverName
    const socket = tls.connect(options)
    const channel = new SocketChannel(socket, { secure: true })
    await waitFor(channel, 'connect', this.timeout, 'FTP TLS el sıkışması zaman aşımına uğradı')
    try { this.tlsSession = socket.getSession() } catch { /* yoksay */ }
    return channel
  }

  async _upgradeTls() {
    const previous = this.connection
    const raw = previous && previous.rawSocket
    if (!raw) throw new Error('FTP kontrol bağlantısı TLS için uygun değil')
    previous.detach()
    previous.removeAllListeners()
    this.connection = null
    const channel = await this._openTls(raw)
    this._attach(channel)
  }

  _attach(connection) {
    this.connection = connection
    connection.on('data', (chunk) => this._onData(chunk))
    connection.on('error', (error) => this._failAll(error))
    connection.on('close', () => this._failAll(new Error('FTP kontrol bağlantısı kapandı')))
  }

  _onData(chunk) {
    if (this.closed || !chunk || !chunk.length) return
    this.buffer += chunk.toString('latin1')
    if (this.buffer.length > MAX_BUFFER && this.buffer.indexOf('\n') < 0) {
      this._failAll(new Error('FTP yanıtı çok uzun'))
      return
    }

    let index
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      let line = this.buffer.slice(0, index)
      this.buffer = this.buffer.slice(index + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      if (line.length > MAX_LINE) {
        this._failAll(new Error('FTP yanıt satırı çok uzun'))
        return
      }
      this._onLine(line)
    }
  }

  _onLine(line) {
    if (!line) return
    if (this.multiline) {
      this.multiline.lines.push(line)
      if (line.startsWith(`${this.multiline.code} `)) {
        const response = {
          code: this.multiline.code,
          message: this.multiline.lines.join('\n'),
          multiline: true
        }
        this.multiline = null
        this._dispatch(response)
      }
      return
    }

    const match = /^(\d{3})([ -]?)(.*)$/.exec(line)
    if (!match) return
    const code = Number(match[1])
    const separator = match[2]
    if (separator === '-') {
      this.multiline = { code, lines: [line] }
      return
    }
    this._dispatch({ code, message: match[3] || '', multiline: false })
  }

  _dispatch(response) {
    const waiter = this.waiters.shift()
    if (!waiter) {
      this.lastResponse = response
      return
    }
    clearTimeout(waiter.timer)
    waiter.resolve(response)
  }

  waitFinal(timeout = this.timeout) {
    if (this.closed) return Promise.reject(new Error('FTP bağlantısı kapalı'))
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null }
      waiter.timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter)
        if (index >= 0) this.waiters.splice(index, 1)
        reject(new Error('FTP komut yanıtı zaman aşımına uğradı'))
      }, timeout)
      if (typeof waiter.timer.unref === 'function') waiter.timer.unref()
      this.waiters.push(waiter)
    })
  }

  async command(line) {
    if (this.closed) throw new Error('FTP bağlantısı kapalı')
    this.connection.send(`${line}\r\n`)
    return this.waitFinal(this.timeout)
  }

  async login(user, password) {
    const userResponse = await this.command(`USER ${user}`)
    if (userResponse.code === 230) return
    if (userResponse.code !== 331) {
      throw new Error(`FTP kullanıcı adı reddedildi (${userResponse.code})`)
    }
    const passResponse = await this.command(`PASS ${password}`)
    if (passResponse.code !== 230 && passResponse.code !== 202) {
      throw new Error(`FTP parolası reddedildi (${passResponse.code})`)
    }
  }

  async size(filePath) {
    try {
      const response = await this.command(`SIZE ${filePath}`)
      if (response.code !== 213) return null
      const size = Number(String(response.message).trim())
      if (!Number.isSafeInteger(size) || size < 0) return null
      return size
    } catch {
      return null
    }
  }

  async modifiedTime(filePath) {
    try {
      const response = await this.command(`MDTM ${filePath}`)
      if (response.code !== 213) return 0
      const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(String(response.message).trim())
      if (!match) return 0
      return Date.UTC(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3]),
        Number(match[4]),
        Number(match[5]),
        Number(match[6])
      )
    } catch {
      return 0
    }
  }

  async restartSupported() {
    try {
      const response = await this.command('REST 0')
      return response.code === 350
    } catch {
      return false
    }
  }

  async protectData() {
    if (!this.tls) {
      this.protectedData = false
      return
    }
    const pbsz = await this.command('PBSZ 0')
    if (pbsz.code !== 200) throw new Error('FTPS koruma tamponu ayarlanamadı')
    const prot = await this.command('PROT P')
    if (prot.code !== 200) throw new Error('FTPS veri kanalı şifrelenemedi')
    this.protectedData = true
  }

  /* Önce EPSV, sonra PASV denenir; ikisi de başarısızsa aktif moda geçilir. */
  async passive() {
    try {
      const port = await this._epsv()
      return await this._connectData(port)
    } catch {
      /* EPSV yoksa PASV'a geç */
    }
    try {
      const port = await this._pasv()
      return await this._connectData(port)
    } catch {
      /* PASV da yoksa aktif moda geç */
    }
    return this.active()
  }

  async _epsv() {
    const response = await this.command('EPSV')
    if (response.code !== 229) throw new Error('EPSV desteklenmiyor')
    const match = /\(([^)]*)\)/.exec(String(response.message))
    if (!match) throw new Error('EPSV yanıtı geçersiz')
    const fields = match[1].split('|').filter((value) => value !== '')
    const port = Number(fields[fields.length - 1])
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
      throw new Error('EPSV portu geçersiz')
    }
    return port
  }

  async _pasv() {
    const response = await this.command('PASV')
    if (response.code !== 227) throw new Error('PASV desteklenmiyor')
    const match = /\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/.exec(String(response.message))
    if (!match) throw new Error('PASV yanıtı geçersiz')
    const port = Number(match[5]) * 256 + Number(match[6])
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
      throw new Error('PASV portu geçersiz')
    }
    return port
  }

  /* FTP bounce saldırılarını önlemek için veri bağlantısı her zaman kontrol
     bağlantısının kurulduğu sunucuya açılır; yanıttaki IP yok sayılır. */
  async _connectData(port) {
    if (this.protectedData) {
      return this._openTls(null, port)
    }
    const connection = this.tcp.connect(this.host, port, { timeout: this.timeout })
    try {
      await waitFor(connection, 'connect', this.timeout, 'FTP veri bağlantısı zaman aşımına uğradı')
    } catch (error) {
      setImmediate(() => {
        try { connection.close() } catch { /* yoksay */ }
      })
      throw error
    }
    return connection
  }

  async active() {
    /* EPRT adres ailesi RFC 2428'e göre 1 (IPv4) veya 2 (IPv6) olur. */
    const ipv6 = net.isIPv6(this.host)
    const family = ipv6 ? 2 : 1
    /* Dinleme soketi yalnızca kontrol bağlantısının yerel arayüzüne bağlanır;
       böylece rastgele port başka makinelerden erişilebilir olmaz. */
    const local = (await localAddressFor(this.host, this.port)).split('%')[0]
    const bind = local || (ipv6 ? '::1' : '127.0.0.1')
    const server = net.createServer()
    let accepted = null
    let rejectAccepted = null
    const connectionPromise = new Promise((resolve, reject) => {
      accepted = resolve
      rejectAccepted = reject
    })
    server.once('error', (error) => rejectAccepted(error))
    server.once('connection', (socket) => {
      socket.on('error', () => {})
      accepted(socket)
    })
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, bind, () => {
          server.removeListener('error', reject)
          resolve()
        })
      })
      const port = server.address().port
      let response = await this.command(`EPRT |${family}|${local}|${port}|`)
      if (response.code !== 200 && family === 1) {
        const parts = local.split('.')
        response = await this.command(`PORT ${parts.join(',')},${Math.floor(port / 256)},${port % 256}`)
      }
      if (response.code !== 200) {
        throw new Error(`FTP aktif mod başlatılamadı (${response.code})`)
      }
      let timer = null
      const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('FTP aktif veri bağlantısı zaman aşımına uğradı')), this.timeout)
        if (typeof timer.unref === 'function') timer.unref()
      })
      let raw
      try {
        raw = await Promise.race([connectionPromise, timeout])
      } finally {
        if (timer) clearTimeout(timer)
      }
      if (this.protectedData) {
        return await this._openTls(raw)
      }
      const channel = new SocketChannel(raw)
      channel.connected = true
      return channel
    } finally {
      try { server.close() } catch { /* yoksay */ }
    }
  }

  /* Soket kapatma her zaman bir sonraki tura ertelenir. C++ eklentisi `data`
     geri çağrısı sırasında başka bir soketi kapatmayı beklerse kilitlenir. */
  _releaseConnection() {
    const connection = this.connection
    this.connection = null
    if (!connection) return
    setImmediate(() => {
      try { connection.close() } catch { /* yoksay */ }
    })
  }

  close() {
    if (this.closed) return
    this.closed = true
    const error = new Error('FTP bağlantısı kapatıldı')
    const waiters = this.waiters.splice(0)
    for (const waiter of waiters) {
      clearTimeout(waiter.timer)
      waiter.reject(error)
    }
    this._releaseConnection()
    this.emit('close')
  }

  _failAll(error) {
    if (this.closed) return
    this.closed = true
    const waiters = this.waiters.splice(0)
    for (const waiter of waiters) {
      clearTimeout(waiter.timer)
      waiter.reject(error)
    }
    this._releaseConnection()
    this.emit('close')
  }
}

class FtpResponse extends EventEmitter {
  constructor(statusCode, headers, request) {
    super()
    this.statusCode = statusCode
    this.headers = headers
    this.statusMessage = statusCode === 206 ? 'Partial Content' : statusCode === 416 ? 'Range Not Satisfiable' : 'OK'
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

class FtpRequest extends EventEmitter {
  constructor(options, tcp) {
    super()
    this.tcp = tcp
    this.method = String(options.method || 'GET').toUpperCase()
    this.url = String(options.url || '')
    this.timeout = Number(options.timeout) > 0 ? Number(options.timeout) : DATA_TIMEOUT
    this.verifyTls = options.verifyTls !== false
    this.headers = {}

    this.control = null
    this.data = null
    this.response = null
    this.total = 0
    this.remaining = 0
    this.received = 0
    this.started = false
    this.done = false
    this.aborted = false
    this.paused = false
    this.pending = []
    this.timer = null
    this.closeTimer = null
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

  end() {
    if (this.started) return
    this.started = true
    this._start().catch((error) => this._fail(error))
  }

  abort() {
    if (this.done || this.aborted) return
    this.aborted = true
    this._cleanup()
    this._closeData()
    this._closeControl()
    if (this.response) this.response.emit('aborted')
    else if (this.listenerCount('aborted') > 0) this.emit('aborted')
  }

  destroy(error) {
    if (this.done) return
    this.abort()
    if (error && this.listenerCount('error') > 0) this.emit('error', error)
  }

  pause() {
    if (this.done) return
    this.paused = true
    if (this.data) {
      try { this.data.pause() } catch { /* yoksay */ }
    }
  }

  resume() {
    if (this.done) return
    this.paused = false
    if (this.data) {
      try { this.data.resume() } catch { /* yoksay */ }
    }
    this._flush()
  }

  async _start() {
    if (this.method !== 'GET') throw new Error('FTP yalnızca GET indirmelerini destekler')
    const parsed = parseFtpUrl(this.url)
    if (!parsed) throw new Error('Geçersiz FTP adresi')
    if (parsed.directory) throw new Error('FTP adresi bir dosya belirtmiyor')

    const control = new FtpControl(this.tcp, parsed.host, parsed.port, this.timeout, {
      tls: parsed.tls,
      tlsOptions: {
        rejectUnauthorized: this.verifyTls,
        minVersion: 'TLSv1.2'
      }
    })
    this.control = control
    control.on('close', () => {
      if (!this.done) this._fail(new Error('FTP kontrol bağlantısı kapandı'))
    })
    await control.open()
    await control.login(parsed.user, parsed.password)

    /* UTF-8 dosya adları için çoğu sunucuda gerekli; desteklenmiyorsa yoksay. */
    try { await control.command('OPTS UTF8 ON') } catch { /* yoksay */ }

    const typeResponse = await control.command('TYPE I')
    if (typeResponse.code !== 200) throw new Error('FTP ikili aktarım modu açılamadı')

    const total = await control.size(parsed.path)
    const modifiedAt = await control.modifiedTime(parsed.path)
    if (this.done || this.aborted) return

    await control.protectData()
    const restart = total != null ? await control.restartSupported() : false
    if (this.done || this.aborted) return

    this.total = total || 0
    if (total === 0) {
      this._emitEmpty(200, {
        'content-length': '0',
        'accept-ranges': restart ? 'bytes' : 'none'
      })
      return
    }

    const range = total != null && restart ? this._requestedRange(total) : null
    if (range && range.start >= total) {
      this._emitEmpty(416, { 'content-range': `bytes */${total}` })
      return
    }
    const start = range ? range.start : 0
    const end = range ? range.end : total != null ? total - 1 : null
    const length = total != null ? end - start + 1 : null

    const data = await control.passive()
    this.data = data
    data.on('data', (chunk) => this._onData(chunk))
    data.on('error', (error) => this._fail(error))
    data.on('close', () => this._onDataClose())

    if (start > 0) {
      const restResponse = await control.command(`REST ${start}`)
      if (restResponse.code !== 350) throw new Error('FTP kaldığı yerden devam desteklenmiyor')
    }

    const retrResponse = await control.command(`RETR ${parsed.path}`)
    if (retrResponse.code !== 125 && retrResponse.code !== 150) {
      throw new Error(`FTP dosyası açılamadı (${retrResponse.code})`)
    }
    if (this.done || this.aborted) return

    const headers = {
      'content-type': 'application/octet-stream',
      'accept-ranges': restart ? 'bytes' : 'none',
      'content-disposition': `attachment; filename="${parsed.filename.replace(/["\r\n\\]/g, '_')}"`,
      etag: `"ftp-${total || 0}-${modifiedAt || 0}"`
    }
    if (modifiedAt) headers['last-modified'] = new Date(modifiedAt).toUTCString()
    if (total != null) headers['content-length'] = String(length)
    if (range) headers['content-range'] = `bytes ${start}-${end}/${total}`

    this.response = new FtpResponse(range ? 206 : 200, headers, this)
    this.remaining = length == null ? -1 : length
    this._armTimer()
    this.emit('response', this.response)

    if (this.remaining === 0) {
      this._finish()
      return
    }
    this._flush()
  }

  _requestedRange(total) {
    const raw = String(this.getHeader('Range') || '').trim()
    if (!raw) return null
    const match = /^bytes=(\d+)-(\d*)$/i.exec(raw)
    if (!match) return null
    const start = Number(match[1])
    let end = match[2] === '' ? total - 1 : Number(match[2])
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0) {
      throw new Error('FTP aralık isteği geçersiz')
    }
    if (end >= total) end = total - 1
    if (end < start) throw new Error('FTP aralık isteği geçersiz')
    return { start, end }
  }

  _emitEmpty(statusCode, headers) {
    this.response = new FtpResponse(statusCode, {
      'content-type': 'application/octet-stream',
      'content-length': '0',
      ...headers
    }, this)
    this.emit('response', this.response)
    this._finish()
  }

  _onData(chunk) {
    if (this.done || this.aborted || !chunk || !chunk.length) return
    if (!this.response || this.paused) {
      this.pending.push(Buffer.from(chunk))
      return
    }
    this._deliver(chunk)
  }

  _deliver(chunk) {
    if (this.done || this.aborted || !chunk || !chunk.length) return
    let take = chunk.length
    if (this.remaining >= 0) take = Math.min(this.remaining, chunk.length)
    if (take > 0) {
      const piece = Buffer.from(chunk.subarray(0, take))
      this.received += piece.length
      if (this.remaining >= 0) this.remaining -= piece.length
      this._armTimer()
      this.response.emit('data', piece)
    }
    if (this.remaining === 0) {
      this._finish()
    } else if (take < chunk.length) {
      this.pending.push(Buffer.from(chunk.subarray(take)))
    }
  }

  _flush() {
    if (this.done || this.aborted || this.paused || !this.response) return
    const chunks = this.pending.splice(0)
    for (const chunk of chunks) {
      if (this.done || this.aborted || this.paused) {
        this.pending.unshift(chunk)
        break
      }
      this._deliver(chunk)
    }
  }

  _onDataClose() {
    if (this.done || this.aborted) return
    /* C++ TCP katmanında son veri olayı ile `close` aynı turda gelebilir.
       Bekleyen parçaları kaybetmemek için kapanışı kısa bir tur erteleriz. */
    this.paused = false
    this._flush()
    if (this.done || this.aborted) return
    if (this.closeTimer) clearTimeout(this.closeTimer)
    this.closeTimer = setTimeout(() => {
      this.closeTimer = null
      if (this.done || this.aborted) return
      this.paused = false
      this._flush()
      if (this.done || this.aborted) return
      if (this.remaining < 0) {
        this._finish()
        return
      }
      if (this.remaining > 0) {
        this._fail(new Error('FTP veri bağlantısı beklenenden önce kapandı'))
      }
    }, 100)
    if (typeof this.closeTimer.unref === 'function') this.closeTimer.unref()
  }

  _armTimer() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this._fail(new Error('FTP veri aktarımı zaman aşımına uğradı'))
    }, this.timeout)
    if (typeof this.timer.unref === 'function') this.timer.unref()
  }

  _finish() {
    if (this.done || this.aborted) return
    this.done = true
    this._cleanup()
    this._closeData()
    this._closeControl()
    if (this.response) this.response.emit('end')
  }

  _fail(error) {
    if (this.done || this.aborted) return
    this.done = true
    this._cleanup()
    this._closeData()
    this._closeControl()
    const normalized = error instanceof Error ? error : new Error(String(error))
    if (this.response) {
      if (this.response.listenerCount('aborted') > 0) this.response.emit('aborted')
      if (this.response.listenerCount('error') > 0) this.response.emit('error', normalized)
    }
    if (this.listenerCount('error') > 0) this.emit('error', normalized)
  }

  _cleanup() {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.closeTimer) {
      clearTimeout(this.closeTimer)
      this.closeTimer = null
    }
  }

  _closeData() {
    const data = this.data
    this.data = null
    if (!data) return
    setImmediate(() => {
      try { data.close() } catch { /* yoksay */ }
    })
  }

  _closeControl() {
    const control = this.control
    this.control = null
    if (!control) return
    setImmediate(() => {
      if (control.closed) return
      try { control.connection.send('QUIT\r\n') } catch { /* yoksay */ }
      try { control.close() } catch { /* yoksay */ }
    })
  }
}

function createFtpRequestFactory(tcp, options = {}) {
  const module = tcp || require('./tcp')
  return function ftpRequest(requestOptions) {
    return new FtpRequest({ verifyTls: options.verifyTls !== false, ...(requestOptions || {}) }, module)
  }
}

module.exports = {
  DEFAULT_PORT,
  IMPLICIT_TLS_PORT,
  FtpControl,
  FtpRequest,
  FtpResponse,
  createFtpRequestFactory,
  isFtpEligible,
  parseFtpUrl
}
