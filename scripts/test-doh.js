'use strict'

/* DNS-over-HTTPS sözleşmesi: adres doğrulama, sağlayıcı çözümleme, Electron
 * `configureHostResolver` çağrısı, varsayılan kapalılık ve arayüz bağları.
 *      npm run test:doh
 */

const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const doh = require(path.join(root, 'src', 'main', 'doh'))
const storeText = read('src', 'main', 'store.js')
const indexText = read('src', 'main', 'index.js')
const main = read('src', 'main', 'browser-window.js')
const settings = read('src', 'pages', 'settings.js')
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

check('DoH adresleri yalnızca HTTPS ve kimlik bilgisiz kabul ediliyor', () => {
  const ok = doh.normalizeDohServers('https://dns.example/dns-query, https://dns2.example/q')
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.servers, ['https://dns.example/dns-query', 'https://dns2.example/q'])

  for (const value of [
    'http://dns.example/dns-query',
    'ftp://dns.example/dns-query',
    'https://kullanici:sifre@dns.example/dns-query',
    'bozuk',
    'https://' + 'a'.repeat(3000)
  ]) {
    assert.equal(doh.normalizeDohServers(value).ok, false, `kabul edilmemeli: ${value}`)
  }
  assert.match(doh.normalizeDohServers('http://x.test/').error, /https/i)
  assert.equal(doh.normalizeDohServers(Array.from({ length: 6 }, (_, i) => `https://d${i}.example/q`)).ok, false)
})

check('sağlayıcı seçimi güvenli mod ve sunucu listesi üretiyor', () => {
  assert.deepEqual(doh.resolveDohSettings({}), { ok: true, mode: 'off', servers: [], provider: 'off' })
  const automatic = doh.resolveDohSettings({ dohProvider: 'automatic' })
  assert.equal(automatic.mode, 'automatic')
  assert.deepEqual(automatic.servers, [])

  const cloudflare = doh.resolveDohSettings({ dohProvider: 'cloudflare' })
  assert.equal(cloudflare.mode, 'secure')
  assert.deepEqual(cloudflare.servers, ['https://cloudflare-dns.com/dns-query'])

  const custom = doh.resolveDohSettings({
    dohProvider: 'custom',
    dohServers: 'https://dns.example/dns-query'
  })
  assert.equal(custom.mode, 'secure')
  assert.deepEqual(custom.servers, ['https://dns.example/dns-query'])

  const missing = doh.resolveDohSettings({ dohProvider: 'custom' })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /en az bir sunucu/)

  const bad = doh.resolveDohSettings({ dohProvider: 'custom', dohServers: 'http://x.test/q' })
  assert.equal(bad.ok, false)
  assert.match(bad.error, /https/i)
})

check('configureHostResolver yalnızca geçerli ayarda çağrılıyor', () => {
  const calls = []
  const fakeApp = { configureHostResolver: (options) => calls.push(options) }
  const applied = doh.applyDoh(fakeApp, { dohProvider: 'quad9' })
  assert.equal(applied.ok, true)
  assert.deepEqual(calls, [{ secureDnsMode: 'secure', secureDnsServers: ['https://dns.quad9.net/dns-query'] }])

  const off = doh.applyDoh(fakeApp, { dohProvider: 'off' })
  assert.equal(off.ok, true)
  assert.deepEqual(calls[1], { secureDnsMode: 'off' })

  const invalid = doh.applyDoh(fakeApp, { dohProvider: 'custom', dohServers: 'http://x.test/q' })
  assert.equal(invalid.ok, false)
  assert.equal(calls.length, 2, 'geçersiz ayarda çağrı yapılmamalı')

  const unsupported = doh.applyDoh({}, { dohProvider: 'google' })
  assert.equal(unsupported.ok, false)
  assert.match(unsupported.error, /desteklenmiyor/)
})

check('varsayılan kapalı ve yalnızca ayar değişiminde uygulanıyor', () => {
  has(storeText, /dohProvider:\s*'off'/, 'varsayılan kapalı')
  has(storeText, /dohServers:\s*''/, 'varsayılan boş')
  has(indexText, /require\('\.\/doh'\)\.applyDoh\(app, store\.data\.settings\)/, 'açılışta uygulama')
  has(main, /key === 'dohProvider' \|\| key === 'dohServers'/, 'ayar değişimi')
  has(main, /require\('\.\/doh'\)\.applyDoh\(app, settings\)/, 'yeniden uygulama')
  assert.ok(!/fetch|XMLHttpRequest/.test(fs.readFileSync(path.join(root, 'src', 'main', 'doh.js'), 'utf8')), 'ağ isteği yok')
})

check('ayarlar arayüzü sağlayıcı ve özel sunucu alanı sunuyor', () => {
  has(settings, /DNS-over-HTTPS \(DoH\)/, 'kart başlığı')
  has(settings, /selectControl\('dohProvider'/, 'sağlayıcı seçimi')
  for (const key of ['off', 'automatic', 'cloudflare', 'google', 'quad9', 'custom']) {
    has(settings, new RegExp(`\\['${key}',`), `seçenek: ${key}`)
  }
  has(settings, /id="dohServersInput"/, 'özel sunucu alanı')
  has(settings, /save\('dohServers'/, 'özel sunucu kaydı')
  has(settings, /dohNotice/, 'doğrulama bildirimi')
})

check('belgeler ve test hattı güncel', () => {
  has(readme, /DNS-over-HTTPS/, 'README DoH bölümü')
  has(readme, /test:doh/, 'README test satırı')
  has(readme, /doh\.js/, 'README dosya düzeni')
  has(pkg, /"test:doh":\s*"node scripts\/test-doh\.js"/, 'package script')
  has(ci, /test-doh\.js/, 'CI adımı')
})

;(async () => {
  console.log('DNS-over-HTTPS')
  for (const [name, fn] of checks) {
    await fn()
    console.log('  ok  ', name)
  }
  console.log('')
  console.log(`PASS — ${checks.length} DoH kontrolü geçti.`)
})().catch((err) => {
  console.error(err)
  process.exit(1)
})
