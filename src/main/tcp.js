'use strict'

/*
 * Nexora TCP köprüsü.
 *
 * Birincil arka uç, `native/tcp` altındaki C++ (Winsock) eklentisidir. Eklenti
 * derlenmemişse aynı sözleşme Node.js `net` modülüyle sağlanır; böylece
 * indirme yöneticisi ve testler derleme gerektirmeden çalışır.
 *
 * Sözleşme:
 *   connect(host, port, { timeout }) -> TcpConnection
 *     olaylar: connect, data (Buffer), close, error (Error)
 *   createServer() -> TcpServer
 *     olay: connection (TcpConnection)
 *
 * Not: Bu modül yalnızca ana süreçte kullanılır; renderer'a açılmaz.
 */

const net = require('node:net')
const path = require('node:path')
const { EventEmitter } = require('node:events')

const DEFAULT_TIMEOUT = 15000
const KEEPALIVE_MS = 60 * 1000

const MODULE_CANDIDATES = [
  path.join(__dirname, '..', '..', 'native', 'tcp', 'build', 'Release', 'nexora_tcp.node'),
  path.join(__dirname, '..', '..', 'native', 'tcp', 'build', 'Debug', 'nexora_tcp.node')
]

let nativeModule = null
let nativeError = ''

function loadNative() {
  if (process.env.NEXORA_TCP_BACKEND === 'js') {
    nativeError = 'NEXORA_TCP_BACKEND=js'
    return null
  }
  if (nativeModule) return nativeModule
  for (const candidate of MODULE_CANDIDATES) {
    try {
      // eslint-disable-next-line global-require, import/no-dynamic-require
      nativeModule = require(candidate)
      nativeError = ''
      return nativeModule
    } catch (error) {
      nativeError = error && error.message ? error.message : String(error)
    }
  }
  return null
}

loadNative()

function useNative() {
  return nativeModule !== null
}

function status() {
  const native = useNative()
  let info = null
  if (native) {
    try { info = nativeModule.info() } catch { info = null }
  }
  return {
    backend: native ? 'cpp' : 'js',
    native,
    fallback: !native,
    nativeError: native ? '' : nativeError,
    module: info
  }
}

function makeError(message) {
  return message instanceof Error ? message : new Error(String(message || 'TCP hatası'))
}

class TcpConnection extends EventEmitter {
  constructor(backend, nativeObject = null, socket = null) {
    super()
    this.backend = backend
    this._native = nativeObject
    this._socket = socket
    this._closed = false
    this._connected = false
    this._remote = null
    /* C++ arka ucunda libuv tutamağı yok; süreç açık kalsın diye
       bağlantı yaşadığı sürece bir zamanlayıcı tutulur. */
    this._keepalive = backend === 'cpp' ? setInterval(() => {}, KEEPALIVE_MS) : null
  }

  get connected() {
    return this._connected
  }

  send(data) {
    if (this._closed) throw new Error('TCP bağlantısı kapalı')
    if (this._native) return this._native.send(data)
    if (!this._socket || this._socket.destroyed) throw new Error('TCP bağlantısı kapalı')
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(String(data))
    this._socket.write(buffer)
    return buffer.length
  }

  close() {
    if (this._closed) return
    if (this._native) {
      try { this._native.close() } catch { /* yoksay */ }
    }
    if (this._socket && !this._socket.destroyed) {
      try { this._socket.destroy() } catch { /* yoksay */ }
    }
    this._finish()
  }

  pause() {
    if (this._native) {
      try { this._native.pause() } catch { /* yoksay */ }
    } else if (this._socket) {
      this._socket.pause()
    }
  }

  resume() {
    if (this._native) {
      try { this._native.resume() } catch { /* yoksay */ }
    } else if (this._socket) {
      this._socket.resume()
    }
  }

  setNoDelay(enabled = true) {
    if (this._native) {
      try { this._native.setNoDelay(!!enabled) } catch { /* yoksay */ }
    } else if (this._socket) {
      this._socket.setNoDelay(!!enabled)
    }
  }

  address() {
    if (this._remote) return { ...this._remote }
    if (this._native) {
      try { return this._native.address() } catch { return null }
    }
    if (this._socket && this._socket.remoteAddress) {
      return { address: this._socket.remoteAddress, port: this._socket.remotePort }
    }
    return null
  }

  _emitError(error) {
    if (this._closed) return
    if (this.listenerCount('error') > 0) this.emit('error', makeError(error))
  }

  _finish() {
    if (this._closed) return
    this._closed = true
    this._connected = false
    if (this._keepalive) {
      clearInterval(this._keepalive)
      this._keepalive = null
    }
    this.emit('close')
  }
}

function handleSocketEvent(connection, event, payload) {
  if (event === 'connect') {
    connection._connected = true
    if (connection._native) {
      try { connection._native.start() } catch (error) { connection._emitError(error) }
    }
    connection.emit('connect')
    return
  }
  if (event === 'data') {
    connection.emit('data', payload)
    return
  }
  if (event === 'error') {
    connection._emitError(makeError(payload))
    return
  }
  if (event === 'close') {
    connection._finish()
  }
}

function connectNative(host, port, timeout) {
  const connection = new TcpConnection('cpp')
  const dispatch = (event, payload) => handleSocketEvent(connection, event, payload)
  connection._native = nativeModule.connect(String(host), Number(port), timeout, dispatch)
  return connection
}

function connectJs(host, port, timeout) {
  const connection = new TcpConnection('js')
  const socket = net.connect({ host: String(host), port: Number(port) })
  connection._socket = socket
  socket.setNoDelay(true)
  if (timeout > 0) {
    socket.setTimeout(timeout, () => {
      socket.destroy(new Error('TCP bağlantısı zaman aşımına uğradı'))
    })
  }
  socket.once('connect', () => {
    socket.setTimeout(0)
    connection._connected = true
    connection.emit('connect')
  })
  socket.on('data', (chunk) => connection.emit('data', chunk))
  socket.on('error', (error) => connection._emitError(error))
  socket.on('close', () => connection._finish())
  return connection
}

function connect(host, port, options = {}) {
  const timeout = Number(options.timeout) > 0 ? Number(options.timeout) : DEFAULT_TIMEOUT
  if (useNative()) return connectNative(host, port, timeout)
  return connectJs(host, port, timeout)
}

class TcpServer extends EventEmitter {
  constructor(backend, nativeObject = null, server = null) {
    super()
    this.backend = backend
    this._native = nativeObject
    this._server = server
    this._closed = false
    this._address = null
    this._keepalive = backend === 'cpp' ? setInterval(() => {}, KEEPALIVE_MS) : null
  }

  listen(port = 0, host = '127.0.0.1') {
    return new Promise((resolve, reject) => {
      if (this._closed) {
        reject(new Error('TCP sunucusu kapalı'))
        return
      }
      if (this._native) {
        try {
          this._address = this._native.listen(String(host), Number(port))
          resolve({ ...this._address })
        } catch (error) {
          this.close()
          reject(makeError(error))
        }
        return
      }
      if (!this._server) {
        reject(new Error('TCP sunucusu hazır değil'))
        return
      }
      const onError = (error) => {
        this._server.removeListener('listening', onListening)
        this.close()
        reject(error)
      }
      const onListening = () => {
        this._server.removeListener('error', onError)
        const address = this._server.address()
        this._address = address && typeof address === 'object'
          ? { address: address.address, port: address.port }
          : { address: host, port: Number(port) }
        resolve({ ...this._address })
      }
      this._server.once('error', onError)
      this._server.once('listening', onListening)
      this._server.listen(Number(port), String(host))
    })
  }

  address() {
    if (this._address) return { ...this._address }
    if (this._native) {
      try { return this._native.address() } catch { return null }
    }
    if (this._server) {
      const address = this._server.address()
      if (address && typeof address === 'object') return { address: address.address, port: address.port }
    }
    return null
  }

  close() {
    if (this._closed) return
    this._closed = true
    if (this._keepalive) {
      clearInterval(this._keepalive)
      this._keepalive = null
    }
    if (this._native) {
      try { this._native.close() } catch { /* yoksay */ }
    }
    if (this._server) {
      try { this._server.close() } catch { /* yoksay */ }
    }
  }
}

function createServer() {
  if (useNative()) {
    const server = new TcpServer('cpp')
    const dispatch = (event, payload) => {
      if (event !== 'connection' || !payload) return
      const connection = new TcpConnection('cpp')
      connection._remote = {
        address: payload.remoteAddress || '',
        port: Number(payload.remotePort) || 0
      }
      const inner = (ev, data) => handleSocketEvent(connection, ev, data)
      connection._native = nativeModule.adopt(payload.handle, inner)
      server.emit('connection', connection)
    }
    server._native = nativeModule.createServer(dispatch)
    return server
  }

  const server = new TcpServer('js')
  server._server = net.createServer((socket) => {
    const connection = new TcpConnection('js', null, socket)
    connection._connected = true
    connection.setNoDelay(true)
    socket.on('data', (chunk) => connection.emit('data', chunk))
    socket.on('error', (error) => connection._emitError(error))
    socket.on('close', () => connection._finish())
    server.emit('connection', connection)
  })
  return server
}

module.exports = {
  DEFAULT_TIMEOUT,
  TcpConnection,
  TcpServer,
  connect,
  createServer,
  status,
  useNative
}
