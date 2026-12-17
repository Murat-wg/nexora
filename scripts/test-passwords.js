'use strict'

/* Parola üretici ve sızıntı denetimi sözleşmesi.
 * Üretim karakter kümelerini, entropi etiketlerini, SHA-1 k-anonimlik
 * isteğini, HTTPS zorunluluğunu, kasa sayaçlarını ve arayüz bağlarını denetler.
 *      npm run test:passwords
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const tools = require(path.join(root, 'src', 'main', 'password-tools'))
const { PasswordManager } = require(path.join(root, 'src', 'main', 'passwords'))

const ipc = read('src', 'main', 'ipc.js')
const preload = read('src', 'preload', 'internal.js')
const page = read('src', 'pages', 'passwords.js')
const pageHtml = read('src', 'pages', 'passwords.html')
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

const LOWER = /^[a-z]+$/
const UPPER = /[A-Z]/
const DIGITS = /[0-9]/
const SYMBOLS = /[^A-Za-z0-9]/

check('varsayılan üretim 20 karakter ve dört kümeden oluşuyor', () => {
  const result = tools.generatePassword()
  assert.equal(result.ok, true)
  assert.equal(result.length, 20)
  assert.equal(result.password.length, 20)
  assert.deepEqual(result.classes.slice().sort(), ['digits', 'lower', 'symbols', 'upper'])
})

check('seçilen her kümeden en az bir karakter garanti ediliyor', () => {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const result = tools.generatePassword({ length: 8 })
    assert.equal(result.ok, true)
    assert.match(result.password, /[a-z]/)
    assert.match(result.password, /[A-Z]/)
    assert.match(result.password, /[0-9]/)
    assert.match(result.password, /[^A-Za-z0-9]/)
  }
})

check('karışabilecek karakterler isteğe göre ayıklanıyor', () => {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const safe = tools.generatePassword({ length: 64, avoidAmbiguous: true })
    assert.equal(safe.ok, true)
    assert.doesNotMatch(safe.password, /[Il1O0o]/)
  }
  const raw = tools.generatePassword({
    length: 64,
    lower: true,
    upper: false,
    digits: false,
    symbols: false,
    avoidAmbiguous: false
  })
  assert.equal(raw.ok, true)
  assert.match(raw.password, LOWER)
})

check('tek küme, uzunluk sınırları ve boş seçim doğrulanıyor', () => {
  const lower = tools.generatePassword({
    length: 16,
    lower: true,
    upper: false,
    digits: false,
    symbols: false
  })
  assert.equal(lower.ok, true)
  assert.match(lower.password, LOWER)
  assert.equal(lower.classes.length, 1)

  assert.equal(tools.generatePassword({ length: 7 }).ok, false)
  assert.equal(tools.generatePassword({ length: 129 }).ok, false)
  assert.equal(tools.generatePassword({ length: 'abc' }).ok, false)
  assert.equal(tools.generatePassword({ length: 4 }).ok, false, 'seçili küme sayısından kısa olmamalı')
  const none = tools.generatePassword({ lower: false, upper: false, digits: false, symbols: false })
  assert.equal(none.ok, false)
  assert.match(none.error, /en az bir/i)
})

check('rastgele üretim tekrarlanmıyor ve enjekte edilen kaynak kullanılabiliyor', () => {
  const unique = new Set()
  for (let attempt = 0; attempt < 100; attempt += 1) {
    unique.add(tools.generatePassword({ length: 24 }).password)
  }
  assert.ok(unique.size >= 99, `yinelenen üretim: ${unique.size}/100`)
  const fixed = tools.generatePassword(
    { length: 12, avoidAmbiguous: false },
    { randomInt: (min) => min }
  )
  assert.equal(fixed.ok, true)
  assert.equal(fixed.password.length, 12)
})

check('güç tahmini entropi, etiket ve yaygın parolaları ayırıyor', () => {
  assert.equal(tools.estimateStrength('').label, 'yok')
  const common = tools.estimateStrength('password')
  assert.equal(common.score, 0)
  assert.equal(common.common, true)
  const repeated = tools.estimateStrength('aaaaaaaaaa')
  assert.equal(repeated.score, 0)
  const weak = tools.estimateStrength('abcdefgh')
  assert.equal(weak.score, 1)
  assert.match(weak.label, /zayıf/)
  const strong = tools.estimateStrength('Correct-Horse-Battery-Staple-9!')
  assert.equal(strong.score, 4)
  assert.match(strong.label, /çok güçlü/)
  assert.ok(strong.bits > 100, String(strong.bits))
})

check('SHA-1 ve HIBP yanıtı ayrıştırması doğru', () => {
  assert.equal(tools.sha1Hex('password'), '5baa61e4c9b93f3f0682250b6cf8331b7ee68fd8')
  assert.equal(tools.sha1Hex('123456'), '7c4a8d09ca3762af61e59520943dc26494f8941b')
  const suffix = '1E4C9B93F3F0682250B6CF8331B7EE68FD8'
  const body = [
    '0018A45C4D1DEF81644B54AB7F969B88D65:4',
    `${suffix}:12`,
    `${'0'.repeat(35)}:0`,
    'bozuk satır'
  ].join('\r\n')
  assert.equal(tools.parseBreachResponse(body, suffix), 12)
  assert.equal(tools.parseBreachResponse(body, suffix.toLowerCase()), 12)
  assert.equal(tools.parseBreachResponse(body, 'F'.repeat(35)), 0)
  assert.equal(tools.parseBreachResponse('', suffix), 0)
  assert.equal(tools.parseBreachResponse(body, ''), 0)
})

check('sızıntı isteği yalnızca 5 karakterlik öneki ve anonim başlıkları taşıyor', async () => {
  const suffix = '1E4C9B93F3F0682250B6CF8331B7EE68FD8'
  let captured = null
  const result = await tools.checkPasswordBreach('password', {
    fetchImpl: async (url, init) => {
      captured = { url, init }
      return {
        ok: true,
        headers: { get: () => '256' },
        text: async () => `${suffix}:3\r\n${'F'.repeat(35)}:0\r\n`
      }
    }
  })
  assert.equal(result.ok, true)
  assert.equal(result.count, 3)
  assert.equal(result.prefix, '5BAA6')
  assert.ok(captured, 'istek yakalanmalı')
  assert.equal(captured.url, 'https://api.pwnedpasswords.com/range/5BAA6')
  const requested = new URL(captured.url)
  assert.ok(!requested.pathname.includes('password'))
  assert.equal(requested.search, '')
  assert.ok(!captured.url.includes('5baa61e4c9b93f3f0682250b6cf8331b7ee68fd8'))
  assert.equal(captured.init.headers['Add-Padding'], 'true')
  assert.match(captured.init.headers['User-Agent'], /Nexora/)
  assert.equal(captured.init.redirect, 'error')
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'password'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'suffix'), false)
})

check('boş, aşırı uzun ve HTTPS olmayan istekler reddediliyor', async () => {
  let fetched = false
  const fetchImpl = async () => {
    fetched = true
    return { ok: true, headers: { get: () => '0' }, text: async () => '' }
  }
  const empty = await tools.checkPasswordBreach('', { fetchImpl })
  assert.equal(empty.ok, false)
  assert.match(empty.error, /gerekli/i)

  const long = await tools.checkPasswordBreach('x'.repeat(tools.MAX_PASSWORD_LENGTH + 1), { fetchImpl })
  assert.equal(long.ok, false)
  assert.match(long.error, /uzun/i)

  const insecure = await tools.checkPasswordBreach('password', {
    endpoint: 'http://api.pwnedpasswords.com/range/',
    fetchImpl
  })
  assert.equal(insecure.ok, false)
  assert.match(insecure.error, /HTTPS/)
  assert.equal(fetched, false, 'HTTP uç noktası için ağ çağrısı yapılmamalı')

  const invalid = await tools.checkPasswordBreach('password', { endpoint: 'not a url', fetchImpl })
  assert.equal(invalid.ok, false)
  assert.equal(fetched, false)
})

check('servis hatası, büyük yanıt ve ağ hatası güvenli biçimde raporlanıyor', async () => {
  const failed = await tools.checkPasswordBreach('password', {
    fetchImpl: async () => ({ ok: false, headers: { get: () => '0' }, text: async () => '' })
  })
  assert.equal(failed.ok, false)

  const oversized = await tools.checkPasswordBreach('password', {
    fetchImpl: async () => ({ ok: true, headers: { get: () => String(3 * 1024 * 1024) }, text: async () => '' })
  })
  assert.equal(oversized.ok, false)
  assert.match(oversized.error, /büyük/i)

  const network = await tools.checkPasswordBreach('password', {
    fetchImpl: async () => { throw new Error('ağ hatası') }
  })
  assert.equal(network.ok, false)
  assert.equal(JSON.stringify(network).includes('password'), false)
})

check('özel HTTPS uç noktası ve zaman aşımı sınırı kabul ediliyor', async () => {
  let captured = null
  const result = await tools.checkPasswordBreach('password', {
    endpoint: 'https://ornek.test/pwned',
    timeoutMs: 5000,
    fetchImpl: async (url) => {
      captured = url
      return { ok: true, headers: { get: () => '0' }, text: async () => '' }
    }
  })
  assert.equal(result.ok, true)
  assert.equal(captured, 'https://ornek.test/pwned/5BAA6')
})

check('kasa peek parolayı kullanım sayacını artırmadan döndürüyor', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-passwords-'))
  const manager = new PasswordManager(path.join(dir, 'passwords.json'))
  manager.safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from('ENC:' + value, 'utf8'),
    decryptString: (buffer) => buffer.toString('utf8').slice(4)
  }
  const saved = manager.save({ origin: 'https://ornek.test', username: 'kullanici', password: 'Gizli-Parola-9!' })
  assert.equal(saved.ok, true)
  const before = manager.list()[0]
  assert.equal(before.uses, 0)
  const peeked = manager.peek(saved.id)
  assert.equal(peeked.password, 'Gizli-Parola-9!')
  assert.equal(manager.list()[0].uses, 0, 'peek kullanım sayacını artırmamalı')
  const revealed = manager.reveal(saved.id)
  assert.equal(revealed.password, 'Gizli-Parola-9!')
  assert.equal(manager.list()[0].uses, 1, 'reveal sayacı artırmalı')
  assert.equal(manager.peek('yok'), null)
  assert.equal(manager.peek(null), null)
  fs.rmSync(dir, { recursive: true, force: true })
})

check('IPC ve preload üretim, güç ve sızıntı kanallarını sunuyor', () => {
  for (const channel of [
    'internal:passwords:generate',
    'internal:passwords:strength',
    'internal:passwords:check-breach'
  ]) {
    assert.ok(ipc.includes(channel), `ipc kanalı yok: ${channel}`)
    assert.ok(preload.includes(channel), `preload kanalı yok: ${channel}`)
  }
  has(ipc, /ctx\.passwords\.peek\(source\.id\)/, 'kayıtlı parola için peek')
  has(preload, /checkBreach:\s*\(input\)/, 'preload checkBreach')
  has(preload, /generate:\s*\(options\)/, 'preload generate')
})

check('parola sayfası üretici, güç göstergesi ve sızıntı denetimi içeriyor', () => {
  for (const id of ['genLength', 'genLower', 'genUpper', 'genDigits', 'genSymbols', 'genOutput', 'genUse', 'genStrengthBar', 'formStrengthBar', 'breachBtn', 'breachNotice']) {
    assert.ok(pageHtml.includes(`id="${id}"`), `eksik öğe: ${id}`)
  }
  has(page, /api\.passwords\.generate|passwordCall\('generate'/, 'üretim çağrısı')
  has(page, /passwordCall\('strength'/, 'güç çağrısı')
  has(page, /passwordCall\('checkBreach'/, 'sızıntı çağrısı')
  has(page, /copyText\(genOutput\.value\)/, 'kopyalama')
  has(page, /SHA-1 özetinin ilk 5 karakteri/, 'gizlilik notu')
  has(pageHtml, /Have I Been Pwned/, 'servis bilgisi')
  has(pageHtml, /Sızıntı denetle/, 'denetim düğmesi')
})

check('test betiği, CI adımı ve README belgeleri güncel', () => {
  has(pkg, /"test:passwords":\s*"node scripts\/test-passwords\.js"/, 'package script')
  has(ci, /test-passwords\.js/, 'CI adımı')
  has(readme, /Parola üretici/i, 'README üretici bölümü')
  has(readme, /Sızıntı denetimi/i, 'README sızıntı bölümü')
  has(readme, /test:passwords/, 'README test satırı')
})

;(async () => {
  console.log('Parola üretici ve sızıntı denetimi')
  for (const [name, fn] of checks) {
    await fn()
    console.log('  ok  ', name)
  }
  console.log('')
  console.log(`PASS — ${checks.length} parola güvenliği kontrolü geçti.`)
})().catch((err) => {
  console.error(err)
  process.exit(1)
})
