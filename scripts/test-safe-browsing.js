'use strict'

/* Güvenli gezinme ve HTTPS önceliği için birim/kaynak testleri.
 *   npm run test:safe-browsing
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const safe = require(path.join(root, 'src', 'main', 'safe-browsing'))
const { isPrivateHost } = require(path.join(root, 'src', 'main', 'http-safety'))

let count = 0
function check(name, fn) {
  fn()
  count += 1
  console.log('  ok  ', name)
}

function source(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8')
}

console.log('Güvenli gezinme denetimi')

check('satır tabanlı liste biçimleri ayrıştırılıyor', () => {
  const text = [
    '# yorum',
    '! adblock yorumu',
    '||kotu.example^',
    '0.0.0.0 reklam.example',
    '127.0.0.1 izleme.example',
    'https://kimlik.example/giris',
    'duz.example',
    'localhost',
    '127.0.0.1',
    'tek-etiket'
  ].join('\n')
  const domains = safe.parseBlocklist(text)
  assert.deepEqual(domains.sort(), [
    'duz.example',
    'izleme.example',
    'kimlik.example',
    'kotu.example',
    'reklam.example'
  ].sort())
})

check('JSON liste biçimi ayrıştırılıyor', () => {
  const json = JSON.stringify({
    version: 1,
    domains: ['bir.example', 'iki.example', 'bir.example'],
    nested: { ignore: true }
  })
  assert.deepEqual(safe.parseBlocklist(json).sort(), ['bir.example', 'iki.example'])
  const array = JSON.stringify([{ hosts: ['uc.example'] }, 'dort.example'])
  assert.deepEqual(safe.parseBlocklist(array).sort(), ['dort.example', 'uc.example'])
})

check('alan adı ve alt alan adı eşleşiyor, benzeri eşleşmiyor', () => {
  const entries = new Set(['kotu.example'])
  assert.equal(safe.checkSafeBrowsing('https://kotu.example/a', { entries }).blocked, true)
  assert.equal(safe.checkSafeBrowsing('https://alt.kotu.example/a', { entries }).blocked, true)
  assert.equal(safe.checkSafeBrowsing('https://kotu.example.com/a', { entries }).blocked, false)
  assert.equal(safe.checkSafeBrowsing('https://iyi.example/a', { entries }).blocked, false)
})

check('HTTPS olmayan ve geçersiz adresler değerlendirilmiyor', () => {
  const entries = new Set(['kotu.example'])
  assert.equal(safe.checkSafeBrowsing('nexora://newtab', { entries }).blocked, false)
  assert.equal(safe.checkSafeBrowsing('ftp://kotu.example/x', { entries }).blocked, false)
  assert.equal(safe.checkSafeBrowsing('geçersiz adres', { entries }).blocked, false)
})

check('kullanıcı istisnası engeli kaldırıyor', () => {
  const entries = new Set(['kotu.example'])
  const result = safe.checkSafeBrowsing('https://kotu.example/a', {
    entries,
    bypass: new Set(['kotu.example'])
  })
  assert.equal(result.blocked, false)
  assert.equal(result.bypassed, true)
})

check('safeBrowsing kapalıyken engel uygulanmıyor', () => {
  const entries = new Set(['kotu.example'])
  const result = safe.checkSafeBrowsing('https://kotu.example/a', { entries, enabled: false })
  assert.equal(result.blocked, false)
})

check('HTTP adresi HTTPS karşılığına yükseltiliyor', () => {
  assert.equal(
    safe.upgradeToHTTPS('http://example.com/a?b=1#c'),
    'https://example.com/a?b=1#c'
  )
  assert.equal(safe.upgradeToHTTPS('http://example.com:80/'), 'https://example.com/')
  assert.equal(safe.upgradeToHTTPS('https://example.com/'), null)
})

check('yerel, tek etiketli, özel port ve kimlik bilgili adresler yükseltilmiyor', () => {
  for (const url of [
    'http://localhost/',
    'http://makine/',
    'http://127.0.0.1/',
    'http://192.168.1.10/',
    'http://example.com:8080/',
    'http://kullanici:sifre@example.com/',
    'http://site.onion/',
    'http://example.test/'
  ]) {
    assert.equal(safe.upgradeToHTTPS(url), null, url)
  }
})

check('oturum geri dönüş listesi yükseltmeyi atlıyor', () => {
  assert.equal(
    safe.upgradeToHTTPS('http://example.com/a', { skipHosts: new Set(['example.com']) }),
    null
  )
  assert.equal(
    safe.upgradeToHTTPS('http://alt.example.com/a', { skipHosts: new Set(['example.com']) }),
    null
  )
  assert.equal(
    safe.upgradeToHTTPS('http://baska.com/a', { skipHosts: new Set(['example.com']) }),
    'https://baska.com/a'
  )
})

check('yalnızca sertifika/bağlantı hatalarında HTTP geri dönüşü yapılıyor', () => {
  for (const code of [-200, -201, -202, -101, -102, -109, -118, -7, -324, -501]) {
    assert.equal(safe.HTTPS_FALLBACK_CODES.has(code), true, String(code))
  }
  for (const code of [-105, -106, -300, -3, 0]) {
    assert.equal(safe.HTTPS_FALLBACK_CODES.has(code), false, String(code))
  }
})

check('tehdit listesi adresi doğrulanıyor', () => {
  assert.equal(safe.validateListURL('https://liste.example/tehdit.txt').ok, true)
  assert.equal(safe.validateListURL('http://liste.example/tehdit.txt').ok, false)
  assert.equal(safe.validateListURL('https://k:s@liste.example/tehdit.txt').ok, false)
  assert.equal(safe.validateListURL('https://127.0.0.1/tehdit.txt').ok, false)
  assert.equal(safe.validateListURL('https://127.0.0.1/tehdit.txt', { allowLocal: true }).ok, true)
  assert.equal(safe.validateListURL('').ok, false)
})

check('yerleşik liste dosyası yükleniyor ve alan adları sayılıyor', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-sb-'))
  try {
    const fakeStore = {
      file: path.join(dir, 'nexora.json'),
      get: () => ({ safeBrowsing: true, httpsUpgrade: true })
    }
    const manager = new safe.SafeBrowsingManager(fakeStore, { cacheFile: path.join(dir, 'cache.json') })
    assert.ok(manager.count() >= 3)
    assert.equal(manager.isBlocked('https://malware.testing.google.test/'), true)
    assert.equal(manager.isBlocked('https://alt.phishing.testing.google.test/'), true)
    assert.equal(manager.isBlocked('https://ornek.com/'), false)
    manager.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

check('yerleşik tehdit listesi büyük, benzersiz ve kaynakları belgelenmiş', () => {
  const data = JSON.parse(source('src/store/safe-browsing.json'))
  assert.equal(data.version, 2)
  assert.ok(Array.isArray(data.domains))
  assert.ok(data.domains.length >= 10000, 'listede en az 10.000 alan adı olmalı')
  assert.equal(new Set(data.domains).size, data.domains.length, 'alan adları benzersiz')
  /* Test alan adları korunuyor (test-safe-browsing ve smoke-cdp). */
  assert.ok(data.domains.includes('malware.testing.google.test'))
  assert.ok(data.domains.includes('phishing.testing.google.test'))
  /* Özel/yerel IPv4 kayıtları listeye girmez. */
  assert.equal(
    data.domains.some((d) => /^\d{1,3}(\.\d{1,3}){3}$/.test(d) && isPrivateHost(d)),
    false
  )
  /* Kaynak adı/lisansı belgelenmiş; metadata blok listesine karışmıyor. */
  assert.ok(Array.isArray(data.sources) && data.sources.length >= 3)
  for (const entry of data.sources) {
    assert.ok(entry.name && entry.url && entry.license, 'kaynak metadatası eksik')
    assert.ok(Number.isFinite(entry.added) && entry.added >= 1, entry.id || entry.name)
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-sb-'))
  try {
    const fakeStore = {
      file: path.join(dir, 'nexora.json'),
      get: () => ({ safeBrowsing: true, httpsUpgrade: true })
    }
    const manager = new safe.SafeBrowsingManager(fakeStore, { cacheFile: path.join(dir, 'cache.json') })
    assert.ok(manager.count() >= 10000)
    /* Kaynak URL'lerinin alan adları engellenmiyor. */
    assert.equal(manager.isBlocked('https://openphish.com/'), false)
    assert.equal(manager.isBlocked('https://hole.cert.pl/'), false)
    assert.equal(manager.isBlocked('https://raw.githubusercontent.com/'), false)
    /* Uzak liste yokken varsayılan dış ağ çağrısı yok. */
    assert.equal(manager.status().listUrl, '')
    manager.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

check('güvenli gezinme gezinme, yönlendirme ve indirme katmanlarına bağlı', () => {
  const browser = source('src/main/browser-window.js')
  assert.match(browser, /checkSafeBrowsing\(/)
  assert.match(browser, /showBlocked\(/)
  assert.match(browser, /will-navigate[\s\S]{0,400}checkSafeBrowsing/)
  assert.match(browser, /will-redirect[\s\S]{0,400}checkSafeBrowsing/)
  assert.match(browser, /tryHttpsFallback\(/)
  assert.match(browser, /safeBrowsing\.upgrade\(/)
  assert.match(browser, /pendingHttps/)

  const downloads = source('src/main/downloads.js')
  assert.match(downloads, /attach\(session, isPrivate = false, blocked = null\)/)
  assert.match(downloads, /event\.preventDefault\(\)[\s\S]{0,200}item\.cancel\(\)/)
  assert.match(source('src/main/index.js'), /safeBrowsing\.isBlocked\(url\)/)
})

check('engel sayfası ve ayarlar arayüzü mevcut', () => {
  assert.ok(fs.existsSync(path.join(root, 'src/pages/blocked.html')))
  assert.ok(fs.existsSync(path.join(root, 'src/pages/blocked.js')))
  assert.match(source('src/main/util.js'), /'blocked'/)
  assert.match(source('src/main/store.js'), /safeBrowsing: true/)
  assert.match(source('src/main/store.js'), /httpsUpgrade: true/)
  assert.match(source('src/pages/settings.js'), /safeBrowsingListUrl/)
  assert.match(source('src/pages/settings.js'), /refreshSafeBrowsingBtn/)
  assert.match(source('src/preload/internal.js'), /internal:safe-browsing:refresh/)
  assert.match(source('src/main/ipc.js'), /internal:safe-browsing:refresh/)
})

console.log('')
console.log(`PASS — ${count} güvenli gezinme kontrolü geçti.`)
