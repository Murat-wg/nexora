'use strict'

/* Kritik güvenlik savunmaları için hızlı birim/kaynak testleri.
 *   npm run test:security
 */

const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const util = require(path.join(root, 'src', 'main', 'util'))
const { redact } = require(path.join(root, 'src', 'main', 'telemetry'))
const { safeFeedURL } = require(path.join(root, 'src', 'main', 'updater'))
const { validateFeedURL } = require(path.join(root, 'scripts', 'feed-config'))

let count = 0
function check(name, fn) {
  fn()
  count += 1
  console.log('  ok  ', name)
}

console.log('Güvenlik denetimi')

check('yürütülebilir uzantılar engelleniyor', () => {
  for (const ext of ['exe', 'bat', 'cmd', 'com', 'scr', 'msi', 'hta', 'ps1', 'vbs', 'js']) {
    assert.equal(util.isExecutableFile(`C:\\tmp\\dosya.${ext}`), true, ext)
  }
  for (const ext of ['pdf', 'png', 'docx', 'xlsx', 'zip', 'txt']) {
    assert.equal(util.isExecutableFile(`C:\\tmp\\dosya.${ext}`), false, ext)
  }
})

check('WebDAV yalnızca https veya yerel adres', () => {
  assert.ok(util.safeWebDAVURL('https://dav.example.com/nexora-sync.json'))
  assert.ok(util.safeWebDAVURL('http://127.0.0.1:8080/nexora-sync.json'))
  assert.ok(util.safeWebDAVURL('http://localhost:8080/dav'))
  assert.equal(util.safeWebDAVURL('http://dav.example.com/nexora-sync.json'), null)
  assert.equal(util.safeWebDAVURL('ftp://localhost/dav'), null)
  assert.equal(util.safeWebDAVURL(''), null)
})

check('kısa sır metinleri loglarda kırmızılanıyor', () => {
  const text = redact('şifre: hunter2 ve token=abc123, Bearer zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz')
  assert.equal(text.includes('hunter2'), false, text)
  assert.equal(text.includes('abc123'), false, text)
  assert.equal(text.includes('zzzz'), false, text)
  assert.ok(text.includes('[redacted]'), text)
})

check('URL kimlik bilgileri kırmızılanıyor', () => {
  const text = redact('https://kullanici:sifre@site.example/a?token=gizli')
  assert.equal(text.includes('sifre@'), false, text)
  assert.equal(text.includes('gizli'), false, text)
})

check('varsayılan arayüz uzak favicon isteği yapmıyor', () => {
  for (const file of ['src/pages/shared/pages.js', 'src/renderer/app.js', 'src/main/util.js']) {
    assert.doesNotMatch(source(file), /\/favicon\.ico/, file)
  }
  assert.match(source('src/pages/shared/pages.js'), /data:image\/svg\+xml/)
  assert.match(source('src/renderer/app.js'), /data:image\/svg\+xml/)
})

function source(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8')
}

check('indirme açma ve dosya IPC yolları korunuyor', () => {
  assert.match(source('src/main/downloads.js'), /isExecutableFile\(rec\.path\)/)
  const ipc = source('src/main/ipc.js')
  assert.match(ipc, /case 'open':[\s\S]{0,240}isExecutableFile\(rec\.path\)/)
  assert.match(ipc, /internal:file:system[\s\S]{0,240}isExecutableFile\(resolved\)/)
  assert.match(source('src/main/sync.js'), /safeWebDAVURL\(raw\)/)
})

check('güvenli dosya sayfası ofis belgelerini sistem uygulamasına vermiyor', () => {
  const page = source('src/pages/file.js')
  assert.match(page, /OFFICE_RE = /)
  assert.match(page, /executable \|\| office \? ''/)
})

check('çalışma zamanı güncelleme adresi placeholder reddediliyor', () => {
  assert.equal(safeFeedURL('https://updates.nexora.example/win'), null)
  assert.equal(safeFeedURL('https://guncelleme.ornek.com/win'), null)
  assert.equal(safeFeedURL('https://example.com/win'), null)
  assert.equal(safeFeedURL('http://guncelleme.sirket.com/win'), null)
  assert.equal(safeFeedURL('https://kullanici:sifre@guncelleme.sirket.com/win'), null)
  assert.ok(safeFeedURL('https://guncelleme.sirket.com/win'))
  assert.ok(safeFeedURL('http://127.0.0.1:8787'))
})

check('derleme sırasında yalnızca gerçek HTTPS feed kabul ediliyor', () => {
  assert.match(validateFeedURL('https://updates.nexora.example/win').error, /placeholder/)
  assert.match(validateFeedURL('https://guncelleme.ornek.com/win').error, /placeholder/)
  assert.match(validateFeedURL('http://127.0.0.1:8787').error, /https/)
  assert.match(validateFeedURL('https://k:s@guncelleme.sirket.com/win').error, /kullanıcı/)
  assert.ok(validateFeedURL('https://guncelleme.sirket.com/win/').url.endsWith('/win'))
})

check('paketlenmiş feed doğrulanıp arka plan denetimi durduruluyor', () => {
  const updaterSource = source('src/main/updater.js')
  assert.match(updaterSource, /configuredFeedURL\(\)/)
  assert.match(updaterSource, /app-update\.yml/)
  assert.match(updaterSource, /!feedError && !status\.feed && app\.isPackaged/)
  assert.match(updaterSource, /app\.isPackaged && !feedErrorState/)
  assert.match(updaterSource, /if \(feedErrorState\)/)
  const pkg = JSON.parse(source('package.json'))
  assert.equal(pkg.scripts.dist, 'node scripts/build.js --win --publish never')
  assert.equal(pkg.scripts['dist:dir'], 'node scripts/build.js --win --dir')
})

check('imzalı dağıtım hattı sözleşmesi korunuyor', () => {
  const pkg = JSON.parse(source('package.json'))
  assert.equal(pkg.scripts['dist:signed'], 'node scripts/signed-build.js')
  assert.equal(pkg.scripts['sign:verify'], 'node scripts/verify-signature.js')

  /* dist:signed, derlemeyi build.js'e devreder ve çıktıyı doğrular. */
  const signed = source('scripts/signed-build.js')
  assert.match(signed, /build\.js/)
  assert.match(signed, /verify-signature\.js/)
  assert.match(signed, /publisherName/)

  const verify = source('scripts/verify-signature.js')
  assert.match(verify, /--require-valid/)
  assert.match(verify, /NotSigned/)
  assert.match(verify, /HashMismatch/)

  const releaseCheck = source('scripts/check-release.js')
  assert.match(releaseCheck, /CSC_LINK/)
  assert.match(releaseCheck, /NEXORA_UPDATE_URL/)

  /* CI her push'ta imzalı derleme + doğrulama yapar. */
  const ci = source('.github/workflows/ci.yml')
  assert.match(ci, /npm run dist:signed/)
  assert.match(ci, /verify-signature\.js/)

  /* Yayın akışı secret'ları ve imza zincirini zorunlu tutar. */
  const release = source('.github/workflows/release.yml')
  assert.match(release, /check-release\.js/)
  assert.match(release, /--require-valid/)
})

console.log('')
console.log(`PASS — ${count} güvenlik kontrolü geçti.`)
