'use strict'

/* Yerel güncelleme akışı testi için basit statik dosya sunucusu.
   Üretimde bu sunucu yerine herhangi bir statik barındırma (S3, nginx,
   GitHub Releases, Cloudflare R2 ...) kullanılabilir.

   Kullanım:
     npm run feed:serve                 # http://127.0.0.1:8787
     npm run feed:serve -- --port=9000 --dir=feed
*/

const http = require('http')
const fs = require('fs')
const path = require('path')

const argv = process.argv.slice(2)
const getArg = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='))
  return hit ? hit.split('=').slice(1).join('=') : fallback
}

const root = path.resolve(process.cwd(), getArg('dir', 'feed'))
const port = Number(getArg('port', process.env.PORT || 8787))
const host = getArg('host', '127.0.0.1')
const allowUpload = argv.includes('--upload') || getArg('upload', '') === 'true'
const token = getArg('token', process.env.NEXORA_PUBLISH_TOKEN || '')

const MIME = {
  '.yml': 'text/yaml; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.exe': 'application/octet-stream',
  '.blockmap': 'application/octet-stream',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8'
}

function send(res, code, body, headers = {}) {
  res.writeHead(code, { 'Cache-Control': 'no-store', ...headers })
  res.end(body)
}

const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0])
  const rel = url === '/' ? 'index.html' : url.replace(/^\/+/, '')
  const file = path.resolve(root, rel)
  const stamp = new Date().toISOString().slice(11, 19)
  console.log(`[feed ${stamp}] ${req.method} ${url}`)

  if (req.method === 'PUT' || req.method === 'POST') {
    if (!allowUpload) {
      return send(res, 405, 'yükleme kapalı (--upload ile açın)', { Allow: 'GET, HEAD' })
    }
    if (token && req.headers.authorization !== 'Bearer ' + token) {
      req.resume()
      return send(res, 401, 'yetkisiz')
    }
    const name = path.basename(rel)
    if (!rel || name !== rel || name.includes('..') || name.startsWith('.')) {
      req.resume()
      return send(res, 400, 'geçersiz dosya adı')
    }
    fs.mkdirSync(root, { recursive: true })
    const target = path.join(root, name)
    const tmp = target + '.upload'
    const out = fs.createWriteStream(tmp)
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
    })
    req.pipe(out)
    out.on('finish', () => {
      try {
        fs.renameSync(tmp, target)
        console.log(`[feed] yüklendi: ${name} (${(size / 1048576).toFixed(1)} MB)`)
        send(res, 201, JSON.stringify({ ok: true, name, size }), {
          'Content-Type': 'application/json; charset=utf-8'
        })
      } catch (err) {
        send(res, 500, 'yazılamadı: ' + err.message)
      }
    })
    out.on('error', (err) => send(res, 500, 'yazılamadı: ' + err.message))
    return
  }

  if (!file.startsWith(root)) return send(res, 403, 'yasak')

  let stat
  try {
    stat = fs.statSync(file)
  } catch {
    return send(res, 404, 'bulunamadı')
  }
  if (stat.isDirectory()) return send(res, 404, 'bulunamadı')

  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream'
  const range = req.headers.range

  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (m) {
      const start = m[1] ? Number(m[1]) : 0
      const end = m[2] ? Number(m[2]) : stat.size - 1
      if (start >= stat.size || end >= stat.size || start > end) {
        return send(res, 416, 'aralık geçersiz', { 'Content-Range': `bytes */${stat.size}` })
      }
      res.writeHead(206, {
        'Content-Type': type,
        'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store'
      })
      return fs.createReadStream(file, { start, end }).pipe(res)
    }
  }

  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store'
  })
  fs.createReadStream(file).pipe(res)
})

if (!fs.existsSync(root)) {
  console.error('Yayın klasörü yok:', root)
  console.error('Önce `npm run feed:prepare` çalıştırın.')
  process.exit(1)
}

server.listen(port, host, () => {
  console.log(`Güncelleme akışı: http://${host}:${port}/  →  ${root}`)
  console.log('Durdurmak için Ctrl+C')
})

server.on('error', (err) => {
  console.error('Sunucu başlatılamadı:', err.message)
  process.exit(1)
})
