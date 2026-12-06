'use strict'

/*
 * Testler için en küçük FTP/FTPS sunucusu.
 *
 * Desteklenen komutlar: USER, PASS, TYPE, SIZE, MDTM, EPSV, PASV, EPRT, PORT,
 * REST, RETR, ABOR, PBSZ, PROT, AUTH, NOOP, PWD, CWD, QUIT. Yalnızca
 * 127.0.0.1 üzerinde dinler ve harici ağ gerektirmez.
 *
 * `tls: 'explicit'` AUTH TLS, `tls: 'implicit'` ise doğrudan TLS kontrol
 * bağlantısı kullanır. Sertifika verilmezse scripts/fixtures altındaki
 * kendinden imzalı test sertifikası yüklenir.
 */

const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const tls = require('node:tls')

const FIXTURE_DIR = path.join(__dirname, 'fixtures')

function startFtpServer(options = {}) {
  const payload = Buffer.isBuffer(options.payload) ? options.payload : Buffer.from(options.payload || '')
  const user = String(options.user || 'kullanici')
  const password = String(options.password || 'parola')
  const filePath = String(options.filePath || '/file.bin')
  const epsv = options.epsv !== false
  const pasv = options.pasv !== false
  const supportsSize = options.size !== false
  const supportsRest = options.rest !== false
  const tlsMode = options.tls === 'explicit' || options.tls === 'implicit' ? options.tls : 'none'
  const key = tlsMode === 'none' ? null : options.key || fs.readFileSync(path.join(FIXTURE_DIR, 'ftp-test-key.pem'))
  const cert = tlsMode === 'none' ? null : options.cert || fs.readFileSync(path.join(FIXTURE_DIR, 'ftp-test-cert.pem'))
  const sockets = new Set()
  const commands = []
  let controlServer = null

  function wrapData(raw) {
    if (!raw) return null
    sockets.add(raw)
    raw.on('error', () => {})
    raw.on('close', () => sockets.delete(raw))
    return raw
  }

  function handleControl(socket, controlSecure = false) {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.on('close', () => sockets.delete(socket))

    let buffer = ''
    let userOk = false
    let anonymousUser = false
    let loggedIn = false
    let rest = 0
    let dataServer = null
    let dataSocket = null
    let activeSocket = null
    let transfer = null
    let closed = false
    let protP = false
    let secure = controlSecure

    const send = (line) => {
      if (closed || socket.destroyed) return
      socket.write(`${line}\r\n`)
    }

    const destroyData = () => {
      transfer = null
      if (dataSocket) {
        try { dataSocket.destroy() } catch { /* yoksay */ }
        sockets.delete(dataSocket)
        dataSocket = null
      }
      if (activeSocket) {
        try { activeSocket.destroy() } catch { /* yoksay */ }
        sockets.delete(activeSocket)
        activeSocket = null
      }
      if (dataServer) {
        try { dataServer.close() } catch { /* yoksay */ }
        dataServer = null
      }
    }

    const sendTransfer = () => {
      if (!transfer || !dataSocket) return
      const offset = transfer.offset
      transfer = null
      const slice = payload.subarray(offset)
      dataSocket.end(slice, () => send('226 Transfer complete'))
    }

    const onData = (data) => {
      dataSocket = wrapData(data)
      if (transfer) sendTransfer()
    }

    const prepareData = (reply) => {
      destroyData()
      dataServer = protP
        ? tls.createServer({ key, cert }, onData)
        : net.createServer(onData)
      dataServer.on('error', () => {})
      dataServer.listen(0, '127.0.0.1', () => {
        if (closed || !dataServer) return
        const port = dataServer.address().port
        if (reply === 'epsv') send(`229 Entering Extended Passive Mode (|||${port}|)`)
        else send(`227 Entering Passive Mode (127,0,0,1,${Math.floor(port / 256)},${port % 256})`)
      })
    }

    const activeTargets = (argument, extended) => {
      if (extended) {
        const parts = String(argument).split('|')
        const family = Number(parts[1])
        const host = parts[2]
        const port = Number(parts[3])
        if ((family !== 1 && family !== 2) || !host || !Number.isSafeInteger(port)) return null
        return { host, port }
      }
      const parts = String(argument).split(',').map(Number)
      if (parts.length !== 6 || parts.some((value) => !Number.isSafeInteger(value))) return null
      return {
        host: parts.slice(0, 4).join('.'),
        port: parts[4] * 256 + parts[5]
      }
    }

    const openActive = (argument, extended) => {
      const target = activeTargets(argument, extended)
      if (!target) {
        send('501 Invalid address')
        return
      }
      const raw = net.connect({ host: target.host, port: target.port })
      raw.once('error', () => send('425 Cannot open data connection'))
      raw.once('connect', () => {
        raw.removeAllListeners('error')
        if (!protP) {
          onData(raw)
          send('200 Active mode set')
          return
        }
        /* 200 yanıtı TLS el sıkışmasından önce gönderilir; istemci yanıtı
           almadan veri soketinde ClientHello başlatmaz. */
        const secureSocket = new tls.TLSSocket(raw, {
          isServer: true,
          key,
          cert
        })
        activeSocket = secureSocket
        secureSocket.once('error', () => send('425 TLS handshake failed'))
        secureSocket.once('secure', () => onData(secureSocket))
        send('200 Active mode set')
      })
    }

    const upgradeControl = () => {
      const plain = socket
      plain.removeAllListeners('data')
      plain.removeAllListeners('close')
      const secureSocket = new tls.TLSSocket(plain, {
        isServer: true,
        key,
        cert
      })
      socket = secureSocket
      secure = true
      sockets.add(secureSocket)
      secureSocket.on('error', () => {})
      secureSocket.on('close', () => {
        closed = true
        destroyData()
        sockets.delete(secureSocket)
      })
      secureSocket.on('data', onControlData)
    }

    const handle = (line) => {
      if (!line) return
      const space = line.indexOf(' ')
      const command = (space < 0 ? line : line.slice(0, space)).toUpperCase()
      const argument = space < 0 ? '' : line.slice(space + 1)
      commands.push(command)

      if (command === 'AUTH') {
        if (tlsMode === 'explicit' && !secure && /^TLS$/i.test(argument.trim())) {
          /* 234 düz metin olarak gider; istemcinin hemen ardından gönderdiği
             TLS ClientHello kaybolmasın diye soket önce duraklatılır. */
          socket.pause()
          socket.write('234 AUTH TLS successful\r\n', () => upgradeControl())
        } else {
          send('534 TLS not available')
        }
        return
      }
      if (command === 'USER') {
        anonymousUser = options.anonymous !== false && argument === 'anonymous'
        userOk = argument === user || anonymousUser
        if (userOk) send('331 Password required')
        else send('530 Invalid user')
        return
      }
      if (command === 'PASS') {
        if (userOk && (anonymousUser || argument === password)) {
          loggedIn = true
          send('230 Logged in')
        } else {
          send('530 Login incorrect')
        }
        return
      }
      if (command === 'QUIT') {
        send('221 Bye')
        closed = true
        destroyData()
        try { socket.end() } catch { /* yoksay */ }
        return
      }
      if (command === 'NOOP') {
        send('200 OK')
        return
      }
      if (!loggedIn) {
        send('530 Not logged in')
        return
      }
      if (command === 'TYPE') {
        send('200 Type set to I')
        return
      }
      if (command === 'OPTS') {
        send('200 UTF8 enabled')
        return
      }
      if (command === 'PWD') {
        send('257 "/"')
        return
      }
      if (command === 'CWD') {
        send('250 Directory changed')
        return
      }
      if (command === 'PBSZ') {
        send('200 PBSZ set')
        return
      }
      if (command === 'PROT') {
        if (!secure) {
          send('503 AUTH TLS first')
        } else if (/^P$/i.test(argument.trim())) {
          protP = true
          send('200 Protection set to Private')
        } else if (/^C$/i.test(argument.trim())) {
          protP = false
          send('200 Protection set to Clear')
        } else {
          send('536 Unsupported protection level')
        }
        return
      }
      if (command === 'SIZE') {
        if (!supportsSize) send('502 SIZE not implemented')
        else if (argument === filePath) send(`213 ${payload.length}`)
        else send('550 File not found')
        return
      }
      if (command === 'MDTM') {
        send(argument === filePath ? '213 20261202100000' : '550 File not found')
        return
      }
      if (command === 'EPSV') {
        if (!epsv) send('500 EPSV not understood')
        else prepareData('epsv')
        return
      }
      if (command === 'PASV') {
        if (!pasv) send('500 PASV not understood')
        else prepareData('pasv')
        return
      }
      if (command === 'EPRT') {
        openActive(argument, true)
        return
      }
      if (command === 'PORT') {
        openActive(argument, false)
        return
      }
      if (command === 'REST') {
        if (!supportsRest) {
          send('502 REST not implemented')
          return
        }
        const value = Number(argument)
        if (!Number.isSafeInteger(value) || value < 0 || value > payload.length) {
          send('501 Invalid REST offset')
          return
        }
        rest = value
        send(`350 Restarting at ${rest}`)
        return
      }
      if (command === 'RETR') {
        if (argument !== filePath) {
          send('550 File not found')
          return
        }
        if (!dataServer && !dataSocket && !activeSocket) {
          send('425 Use PASV, EPSV, PORT or EPRT first')
          return
        }
        transfer = { offset: rest }
        rest = 0
        send('150 Opening BINARY mode data connection')
        if (dataSocket) sendTransfer()
        return
      }
      if (command === 'ABOR') {
        destroyData()
        send('226 Abort successful')
        return
      }
      send('502 Command not implemented')
    }

    const onControlData = (chunk) => {
      buffer += chunk.toString('latin1')
      let index
      while ((index = buffer.indexOf('\n')) >= 0) {
        let line = buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        handle(line)
      }
    }

    socket.write('220 Nexora FTP fixture ready\r\n')
    socket.on('data', onControlData)
    socket.on('close', () => {
      closed = true
      destroyData()
    })
  }

  return new Promise((resolve, reject) => {
    controlServer = tlsMode === 'implicit'
      ? tls.createServer({ key, cert }, (socket) => handleControl(socket, true))
      : net.createServer((socket) => handleControl(socket, false))
    controlServer.once('error', reject)
    controlServer.listen(0, '127.0.0.1', () => {
      controlServer.removeListener('error', reject)
      const port = controlServer.address().port
      const scheme = tlsMode === 'implicit' ? 'ftps' : tlsMode === 'explicit' ? 'ftpes' : 'ftp'
      resolve({
        port,
        payload,
        commands,
        user,
        password,
        tls: tlsMode,
        url(extraPath = filePath, auth = `${user}:${password}`) {
          const host = auth ? `${auth}@127.0.0.1` : '127.0.0.1'
          return `${scheme}://${host}:${port}${extraPath}`
        },
        close() {
          for (const socket of sockets) {
            try { socket.destroy() } catch { /* yoksay */ }
          }
          sockets.clear()
          return new Promise((done) => {
            if (!controlServer) return done()
            try { controlServer.close(() => done()) } catch { done() }
          })
        }
      })
    })
  })
}

module.exports = { startFtpServer }
