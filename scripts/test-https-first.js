'use strict'

/* HTTPS-First sözleşmesi: kalıcı alan adı istisnaları, süre dolumu, sıkı mod
 * uyarı sayfası, ayar/menü/IPC/preload bağları. Ağ isteği yapılmaz.
 *      npm run test:https-first
 */

const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')
const exists = (...parts) => fs.existsSync(path.join(root, ...parts))

const httpsFirst = require(path.join(root, 'src', 'main', 'https-first'))
const security = require(path.join(root, 'src', 'main', 'safe-browsing'))

const storeText = read('src', 'main', 'store.js')
const main = read('src', 'main', 'browser-window.js')
const ipc = read('src', 'main', 'ipc.js')
const util = read('src', 'main', 'util.js')
const preload = read('src', 'preload', 'internal.js')
const settingsUi = read('src', 'pages', 'settings.js')
const warningPage = read('src', 'pages', 'httpwarning.html')
const warningJs = read('src', 'pages', 'httpwarning.js')
const pkg = read('package.json')
const ci = read('.github', 'workflows', 'ci.yml')
const readme = read('README.md')

const checks = []
function check(name, fn) {
  checks.push([name, fn])
}
function has(text, re, label) {
  assert.ok(re.test(text), `eşleşmedi: ${label || String(re)}`)
}

const DAY = 24 * 60 * 60 * 1000

check('alan adı normalizasyonu URL, port ve büyük harfi temizliyor', () => {
  assert.equal(httpsFirst.normalizeHost('HTTPS://Example.COM:8443/yol'), 'example.com')
  assert.equal(httpsFirst.normalizeHost('http://www.example.com/'), 'www.example.com')
  assert.equal(httpsFirst.normalizeHost('  Example.com.  '), 'example.com')
  assert.equal(httpsFirst.normalizeHost('example.com:8080'), 'example.com')
  for (const bad of ['', '   ', 'http://', 'bozuk adres', '127.0.0.1', 'https://192.168.1.5/x', '[::1]', 'http://[::1]/', 'a..b', '-bad.com']) {
    assert.equal(httpsFirst.normalizeHost(bad), '', `reddedilmeli: ${bad}`)
  }
})

check('süresi dolmuş, bozuk ve yinelenen istisnalar temizleniyor', () => {
  const now = 1_700_000_000_000
  const cleaned = httpsFirst.pruneExceptions([
    { host: 'expired.example', expiresAt: now - 1 },
    { host: 'alive.example', expiresAt: now + 1000 },
    { host: 'alive.example', expiresAt: now + 5000 },
    { host: 'permanent.example', expiresAt: 0 },
    { host: 'bad host', expiresAt: now + 1000 },
    { host: 'negative.example', expiresAt: -5 },
    null,
    { host: 'noexpiry.example' }
  ], now)
  assert.deepEqual(cleaned, [
    { host: 'permanent.example', expiresAt: 0 },
    { host: 'alive.example', expiresAt: now + 5000 }
  ])

  const many = Array.from({ length: httpsFirst.MAX_EXCEPTIONS + 20 }, (_, i) => ({
    host: `h${i}.example`,
    expiresAt: now + 1000 + i
  }))
  assert.equal(httpsFirst.pruneExceptions(many, now).length, httpsFirst.MAX_EXCEPTIONS)
})

check('istisna tam alan adı ve alt alan adlarını kapsıyor, benzer adı kapsamıyor', () => {
  const now = Date.now()
  const list = [{ host: 'example.com', expiresAt: now + DAY }]
  assert.equal(httpsFirst.isExcepted('example.com', list, now), true)
  assert.equal(httpsFirst.isExcepted('www.example.com', list, now), true)
  assert.equal(httpsFirst.isExcepted('notexample.com', list, now), false)
  assert.equal(httpsFirst.isExcepted('example.com.tr', list, now), false)
  assert.equal(httpsFirst.isExcepted('example.com', list, now + 2 * DAY), false, 'süre dolunca düşer')
  assert.equal(httpsFirst.isExcepted('', list, now), false)
})

check('istisna ekleme varsayılan 7 gün, kalıcı 0 ve üst sınır 365 gün', () => {
  const now = 1_700_000_000_000
  const added = httpsFirst.addException([{ host: 'old.example', expiresAt: now + DAY }], 'HTTP://Site.Example/path', { now })
  assert.equal(added.ok, true)
  assert.equal(added.entry.host, 'site.example')
  assert.equal(added.entry.expiresAt, now + 7 * DAY)
  assert.equal(added.list[0].host, 'site.example')

  const replaced = httpsFirst.addException(added.list, 'site.example', { now, ttlDays: 0 })
  assert.equal(replaced.entry.expiresAt, 0, '0 kalıcı istisna')
  assert.equal(replaced.list.filter((e) => e.host === 'site.example').length, 1)

  const clamped = httpsFirst.addException([], 'uzun.example', { now, ttlDays: 9999 })
  assert.equal(clamped.entry.expiresAt, now + httpsFirst.MAX_TTL_DAYS * DAY)

  const invalid = httpsFirst.addException([], '127.0.0.1', { now })
  assert.equal(invalid.ok, false)
  assert.match(invalid.error, /Geçersiz/)

  const removed = httpsFirst.removeException(replaced.list, 'SITE.example', { now })
  assert.equal(removed.some((e) => e.host === 'site.example'), false)

  const described = httpsFirst.describeExceptions([{ host: 'a.example', expiresAt: 0 }], now)
  assert.deepEqual(described, [{ host: 'a.example', expiresAt: 0, permanent: true }])
})

check('mevcut HTTPS yükseltme özel/yerel ağları atlıyor', () => {
  assert.equal(security.upgradeToHTTPS('http://example.com/a'), 'https://example.com/a')
  assert.equal(security.upgradeToHTTPS('http://localhost:3000/'), null)
  assert.equal(security.upgradeToHTTPS('http://192.168.1.10/'), null)
  assert.equal(security.upgradeToHTTPS('http://example.com/a', { skipHosts: new Set(['example.com']) }), null)
})

check('sıkı mod ve kalıcı istisnalar ana sürece bağlı', () => {
  has(storeText, /httpsUpgradeStrict:\s*false/, 'ayar varsayılanı')
  has(main, /const httpsFirst = require\('\.\/https-first'\)/, 'modül bağlantısı')
  has(main, /getHttpsExceptions\(\)\s*\{/, 'istisna okuma')
  has(main, /setHttpsExceptions\(list\)\s*\{/, 'istisna yazma')
  has(main, /this\.store\.set\('httpsExceptions', clean\)/, 'kalıcı depolama')
  has(main, /this\.store\.flush\(\)/, 'diske yazma')
  has(main, /if \(this\.incognito\) return httpsFirst\.pruneExceptions\(this\.httpsFirstMem/, 'gizli pencerede bellek içi')
  has(main, /for \(const entry of this\.getHttpsExceptions\(\)\) skipHosts\.add\(entry\.host\)/, 'yükseltmede istisna atlama')
  has(main, /if \(settings\.httpsUpgradeStrict === true\) \{/, 'sıkı mod denetimi')
  has(main, /this\.showHttpWarning\(tab, pending\.from, host\)/, 'uyarı sayfası')
  has(main, /'nexora:\/\/httpwarning\/\?url=' \+ encodeURIComponent\(target\)/, 'uyarı adresi')
  has(main, /continueHttpWarning\(target, ttlDays\)/, 'devam eylemi')
  has(main, /toggleHttpsExceptionForActive\(\)/, 'menü eylemi')
  has(main, /'Bu site için HTTP kullan \(7 gün\)'/, 'menü HTTP etiketi')
  has(main, /'Bu site için HTTPS kullan'/, 'menü HTTPS etiketi')
})

check('uyarı sayfası, IPC ve preload köprüsü tamam', () => {
  assert.equal(exists('src', 'pages', 'httpwarning.html'), true)
  assert.equal(exists('src', 'pages', 'httpwarning.js'), true)
  has(util, /'httpwarning',/, 'dahili host kaydı')
  has(warningPage, /api\.httpsFirst|httpwarning\.js/, 'sayfa betiği')
  has(warningJs, /api\.httpsFirst\.continue\(targetUrl, ttlDays\)/, 'devam çağrısı')
  has(warningJs, /proceed\(7, 'days'/, '7 gün eylemi')
  has(warningJs, /proceed\(0, 'always'/, 'kalıcı eylem')
  assert.ok(!/fetch\s*\(|https?:\/\//.test(warningJs), 'ağ isteği/uzak adres olmamalı')

  has(preload, /httpsFirst:\s*\{[\s\S]*?invoke\('internal:https-first:list'\)/, 'preload list')
  has(preload, /invoke\('internal:https-first:continue'/, 'preload continue')
  has(preload, /invoke\('internal:https-first:remove', host\)/, 'preload remove')
  has(preload, /invoke\('internal:https-first:clear'\)/, 'preload clear')

  for (const channel of ['list', 'continue', 'remove', 'clear']) {
    has(ipc, new RegExp(`ipcMain\\.handle\\('internal:https-first:${channel}'`), `IPC ${channel}`)
  }
  has(ipc, /const httpsFirst = require\('\.\/https-first'\)/, 'ipc modül bağlantısı')
  has(ipc, /return win\.continueHttpWarning\(String\(target\), ttlDays\)/, 'ipc devam')
})

check('ayarlar arayüzü sıkı mod ve istisna listesini yönetiyor', () => {
  has(settingsUi, /switchControl\('httpsUpgradeStrict'\)/, 'sıkı mod anahtarı')
  has(settingsUi, /id="httpsExceptionsList"/, 'istisna listesi')
  has(settingsUi, /id="clearHttpsExceptionsBtn"/, 'temizle düğmesi')
  has(settingsUi, /renderHttpsExceptions\(/, 'liste çizimi')
  has(settingsUi, /api\.httpsFirst\.list\(\)/, 'liste okuma')
  has(settingsUi, /api\.httpsFirst\.remove\(/, 'tek kayıt kaldırma')
  has(settingsUi, /api\.httpsFirst\.clear\(\)/, 'tümünü kaldırma')
  has(settingsUi, /data-https-exc-remove/, 'kaldır düğmesi')
})

check('belgeler ve test hattı güncel', () => {
  has(readme, /HTTPS-First/, 'README HTTPS-First bölümü')
  has(readme, /test:https-first/, 'README test satırı')
  has(readme, /https-first\.js/, 'README dosya düzeni')
  has(pkg, /"test:https-first":\s*"node scripts\/test-https-first\.js"/, 'package script')
  has(ci, /test-https-first\.js/, 'CI adımı')
})

;(async () => {
  console.log('HTTPS-First')
  for (const [name, fn] of checks) {
    await fn()
    console.log('  ok  ', name)
  }
  console.log('')
  console.log(`PASS — ${checks.length} HTTPS-First kontrolü geçti.`)
})().catch((err) => {
  console.error(err)
  process.exit(1)
})
