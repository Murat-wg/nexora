'use strict'

/* dist/ içindeki yayın dosyalarını feed/ klasörüne kopyalar.
   electron-updater'ın beklediği yapı:

     feed/
       latest.yml
       Nexora Setup <sürüm>.exe
       Nexora Setup <sürüm>.exe.blockmap
       (isteğe bağlı) Nexora <sürüm>.exe

   Kullanım:
     npm run feed:prepare
     npm run feed:prepare -- --from=dist --to=feed
*/

const fs = require('fs')
const path = require('path')

const argv = process.argv.slice(2)
const getArg = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='))
  return hit ? hit.split('=').slice(1).join('=') : fallback
}

const root = path.join(__dirname, '..')
const from = path.resolve(root, getArg('from', 'dist'))
const to = path.resolve(root, getArg('to', 'feed'))

if (!fs.existsSync(from)) {
  console.error('Derleme klasörü yok:', from)
  process.exit(1)
}

if (!fs.existsSync(path.join(from, 'latest.yml'))) {
  console.error('latest.yml bulunamadı. Önce `npm run dist` çalıştırın.')
  process.exit(1)
}

const entries = (() => {
  const yml = fs.readFileSync(path.join(from, 'latest.yml'), 'utf8')
  const listed = new Set(['latest.yml'])
  for (const line of yml.split(/\r?\n/)) {
    const m = /^\s*(?:-\s*url|path):\s*(.+?)\s*$/.exec(line)
    if (!m) continue
    const name = m[1].replace(/^['"]|['"]$/g, '')
    listed.add(name)
    if (name.endsWith('.exe')) listed.add(name + '.blockmap')
  }
  return fs.readdirSync(from).filter((name) => {
    if (!listed.has(name)) return false
    return fs.statSync(path.join(from, name)).isFile()
  })
})()

fs.mkdirSync(to, { recursive: true })
for (const name of fs.readdirSync(to)) {
  const full = path.join(to, name)
  if (fs.statSync(full).isFile()) fs.unlinkSync(full)
}

let total = 0
const rows = []
for (const name of entries) {
  const src = path.join(from, name)
  const dst = path.join(to, name)
  fs.copyFileSync(src, dst)
  const size = fs.statSync(dst).size
  total += size
  rows.push({ name, size })
  console.log('  +', name, (size / 1048576).toFixed(1) + ' MB')
}

const version = (() => {
  const yml = fs.readFileSync(path.join(to, 'latest.yml'), 'utf8').replace(/^\uFEFF/, '')
  const m = /^version:\s*(.+)$/m.exec(yml)
  return m ? m[1].trim() : 'bilinmiyor'
})()

const html = `<!doctype html>
<meta charset="utf-8">
<title>Nexora güncelleme akışı</title>
<style>
  body { font: 14px/1.5 system-ui, sans-serif; background: #12141a; color: #e7eaf0; padding: 28px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  p { color: #9aa4b5; margin: 0 0 18px; }
  table { border-collapse: collapse; min-width: 460px; }
  th, td { text-align: left; padding: 6px 14px 6px 0; border-bottom: 1px solid #262b36; }
  th { color: #9aa4b5; font-weight: 500; }
  a { color: #7cc0ff; text-decoration: none; }
  code { background: #1c2029; padding: 2px 6px; border-radius: 4px; }
</style>
<h1>Nexora güncelleme akışı</h1>
<p>Sürüm <code>${version}</code> · ${rows.length} dosya · ${(total / 1048576).toFixed(1)} MB</p>
<table>
  <tr><th>Dosya</th><th>Boyut</th></tr>
  ${rows
    .map(
      (r) =>
        `<tr><td><a href="${encodeURIComponent(r.name)}">${r.name}</a></td><td>${(
          r.size / 1048576
        ).toFixed(1)} MB</td></tr>`
    )
    .join('\n  ')}
</table>
`

fs.writeFileSync(path.join(to, 'index.html'), html, 'utf8')

console.log('')
console.log('Yayın klasörü hazır:', to)
console.log('Sürüm:', version, '· toplam', (total / 1048576).toFixed(1), 'MB')
console.log('Sunucu : npm run feed:serve')
