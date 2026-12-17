'use strict'

/* Reklam filtresi abonelikleri sözleşmesi.
 * HTTPS/SSRF kurallarını, liste ayrıştırma ve CSS korumalarını, yalnızca
 * kullanıcı isteğiyle indirmeyi, önbellek davranışını ve arayüz bağlarını
 * denetler.
 *      npm run test:adblock-subscriptions
 */

const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const subs = require(path.join(root, 'src', 'main', 'adblock-subscriptions'))
const { AdBlockManager } = require(path.join(root, 'src', 'main', 'adblock'))

const ipc = read('src', 'main', 'ipc.js')
const preload = read('src', 'preload', 'internal.js')
const page = read('src', 'pages', 'adblock.js')
const pageHtml = read('src', 'pages', 'adblock.html')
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

function makeStore(initial = {}) {
  const data = JSON.parse(JSON.stringify(initial))
  return {
    data,
    get(key, fallback) {
      return Object.prototype.hasOwnProperty.call(data, key)
        ? JSON.parse(JSON.stringify(data[key]))
        : fallback
    },
    set(key, value) {
      data[key] = JSON.parse(JSON.stringify(value))
    }
  }
}

function makeManager(initial = {}) {
  const store = makeStore({
    settings: { adBlock: true },
    adblock: {},
    ...initial
  })
  return new AdBlockManager(store)
}

function fakeResponse(body, options = {}) {
  return {
    ok: options.ok !== false,
    headers: { get: (name) => (name.toLowerCase() === 'content-length' ? String(options.length || 0) : null) },
    text: async () => body
  }
}

check('abonelik adresi yalnızca HTTPS ve genel ağ kabul ediyor', () => {
  const good = subs.normalizeSubscriptionUrl('  https://filters.example/list.txt#bolum  ')
  assert.equal(good.ok, true)
  assert.equal(good.url, 'https://filters.example/list.txt')
  assert.equal(good.host, 'filters.example')

  for (const value of [
    'http://filters.example/list.txt',
    'ftp://filters.example/list.txt',
    'https://localhost/list.txt',
    'https://127.0.0.1/list.txt',
    'https://10.1.2.3/list.txt',
    'https://192.168.1.5/list.txt',
    'https://filters.local/list.txt',
    'https://kullanici:sifre@filters.example/list.txt',
    'bozuk adres',
    ''
  ]) {
    const result = subs.normalizeSubscriptionUrl(value)
    assert.equal(result.ok, false, `kabul edilmemeli: ${value}`)
  }
  assert.match(subs.normalizeSubscriptionUrl('http://x.test/a').error, /HTTPS/)
  assert.match(subs.normalizeSubscriptionUrl('https://127.0.0.1/a').error, /özel ağ/i)
  assert.equal(subs.normalizeSubscriptionUrl('https://x.test/' + 'a'.repeat(3000)).ok, false)
})

check('liste ayrıştırma yorumları atlıyor ve güvenli kuralları alıyor', () => {
  const body = [
    '[Adblock Plus 2.0]',
    '! yorum',
    '# yorum',
    '||ads.example^',
    '@@||iyi.example^',
    'example.com##.reklam',
    '##.genel-reklam',
    'example.com##.reklam',
    'example.com#@#.izinli',
    'example.com#?#.gizli',
    '||kotu.example^##} body { background: red }',
    '||uzun.example^' + 'x'.repeat(2100)
  ].join('\r\n')
  const parsed = subs.parseFilterList(body)
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.rules, ['||ads.example^', '@@||iyi.example^', 'example.com##.reklam', '##.genel-reklam'])
  assert.ok(parsed.ignored >= 4, String(parsed.ignored))
  assert.equal(parsed.bytes, Buffer.byteLength(body, 'utf8'))
})

check('boş, aşırı büyük ve denetim karakterli listeler reddediliyor', () => {
  assert.equal(subs.parseFilterList('').ok, false)
  assert.equal(subs.parseFilterList('! yalnızca yorum\n[Adblock Plus 2.0]').ok, false)
  const huge = subs.parseFilterList('||a.example^\n', { maxBytes: 4 })
  assert.equal(huge.ok, false)
  assert.match(huge.error, /büyük/)
  const nul = subs.parseFilterList('||a.example^\u0000')
  assert.equal(nul.ok, false)
  assert.match(nul.error, /geçersiz/)
})

check('kural sınırı aşıldığında liste kesiliyor ve işaretleniyor', () => {
  const body = Array.from({ length: 30 }, (_, index) => `||reklam${index}.example^`).join('\n')
  const parsed = subs.parseFilterList(body, { maxRules: 10 })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.rules.length, 10)
  assert.equal(parsed.truncated, true)
})

check('indirme yalnızca HTTPS adrese gidiyor, yönlendirmeyi reddediyor', async () => {
  let captured = null
  const result = await subs.fetchFilterList('https://filters.example/list.txt', {
    fetchImpl: async (url, init) => {
      captured = { url, init }
      return fakeResponse('||ads.example^\n')
    }
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.rules, ['||ads.example^'])
  assert.equal(captured.url, 'https://filters.example/list.txt')
  assert.equal(captured.init.redirect, 'error')
  assert.equal(captured.init.method, 'GET')
  assert.match(captured.init.headers['User-Agent'], /Nexora/)
  assert.ok(captured.init.signal, 'zaman aşımı sinyali olmalı')

  let fetched = false
  const insecure = await subs.fetchFilterList('http://filters.example/list.txt', {
    fetchImpl: async () => {
      fetched = true
      return fakeResponse('')
    }
  })
  assert.equal(insecure.ok, false)
  assert.equal(fetched, false, 'HTTP için ağ çağrısı yapılmamalı')
})

check('indirme hataları ve büyük yanıtlar güvenli biçimde raporlanıyor', async () => {
  const notOk = await subs.fetchFilterList('https://filters.example/list.txt', {
    fetchImpl: async () => fakeResponse('', { ok: false })
  })
  assert.equal(notOk.ok, false)
  assert.match(notOk.error, /yanıt vermedi/)

  const huge = await subs.fetchFilterList('https://filters.example/list.txt', {
    fetchImpl: async () => fakeResponse('||a.example^', { length: 20 * 1024 * 1024 })
  })
  assert.equal(huge.ok, false)
  assert.match(huge.error, /büyük/)

  const network = await subs.fetchFilterList('https://filters.example/list.txt', {
    fetchImpl: async () => {
      throw new Error('ağ hatası')
    }
  })
  assert.equal(network.ok, false)
  assert.match(network.error, /indirilemedi/)

  const empty = await subs.fetchFilterList('https://filters.example/list.txt', {
    fetchImpl: async () => fakeResponse('! yalnızca yorum\n')
  })
  assert.equal(empty.ok, false)
  assert.match(empty.error, /kural içermiyor/)
})

check('abonelik ekleme, listeleme ve yinelenen adres denetimi', () => {
  const manager = makeManager()
  const added = manager.addSubscription('https://filters.example/list.txt', 'Örnek liste')
  assert.equal(added.ok, true)
  assert.match(added.id, /^sub_[a-f0-9]{16}$/)
  assert.equal(added.status.subscriptions.length, 1)
  assert.equal(added.status.subscriptions[0].title, 'Örnek liste')
  assert.equal(added.status.subscriptions[0].enabled, true)
  assert.equal(added.status.subscriptions[0].updated, 0)
  assert.equal(added.status.subscriptionRules, 0)

  const duplicate = manager.addSubscription('https://filters.example/list.txt')
  assert.equal(duplicate.ok, false)
  assert.match(duplicate.error, /zaten ekli/)

  const bad = manager.addSubscription('http://filters.example/list.txt')
  assert.equal(bad.ok, false)
  assert.match(bad.error, /HTTPS/)

  const unnamed = manager.addSubscription('https://ikinci.example/filters.txt')
  assert.equal(unnamed.ok, true)
  const entry = unnamed.status.subscriptions.find((item) => item.id === unnamed.id)
  assert.equal(entry.title, 'ikinci.example')
})

check('abonelik eklemek ağ isteği yapmıyor; yükleme de indirme tetiklemiyor', () => {
  const originalFetch = global.fetch
  let calls = 0
  global.fetch = async () => {
    calls += 1
    throw new Error('beklenmeyen ağ isteği')
  }
  try {
    const manager = makeManager({
      adblock: {
        subscriptions: [{ url: 'https://filters.example/list.txt', rules: ['||ads.example^'] }]
      }
    })
    manager.addSubscription('https://yeni.example/filters.txt')
    assert.equal(calls, 0, 'ekleme veya yükleme ağ isteği yapmamalı')
    assert.equal(manager.status().subscriptions.length, 2)
  } finally {
    global.fetch = originalFetch
  }
})

check('yenileme kuralları uyguluyor ve önbelleği kalıcılaştırıyor', async () => {
  const store = makeStore({ settings: { adBlock: true }, adblock: {} })
  const manager = new AdBlockManager(store)
  const added = manager.addSubscription('https://filters.example/list.txt', 'Liste')
  assert.equal(added.ok, true)
  assert.equal(manager.check('https://ads.example/banner.js', 'script').blocked, false)

  const refreshed = await manager.refreshSubscription(added.id, {
    fetchImpl: async () => fakeResponse('! başlık\n||ads.example^\nexample.com##.reklam\n')
  })
  assert.equal(refreshed.ok, true)
  assert.equal(refreshed.status.subscriptionRules, 2)
  assert.ok(refreshed.status.subscriptions[0].updated > 0)
  assert.equal(manager.check('https://ads.example/banner.js', 'script').blocked, true)
  assert.match(manager.cssFor('https://example.com/'), /\.reklam/)

  const reloaded = new AdBlockManager(store)
  assert.equal(reloaded.status().subscriptionRules, 2)
  assert.equal(reloaded.check('https://ads.example/banner.js', 'script').blocked, true)
  assert.ok(reloaded.status().subscriptions[0].updated > 0)
})

check('yenileme hatası önceki önbelleği koruyor, kapatma kuralları devre dışı bırakıyor', async () => {
  const manager = makeManager({
    adblock: {
      subscriptions: [{ url: 'https://filters.example/list.txt', rules: ['||ads.example^'], updated: 1234 }]
    }
  })
  const id = manager.status().subscriptions[0].id
  assert.equal(manager.check('https://ads.example/x.js', 'script').blocked, true)

  const failed = await manager.refreshSubscription(id, {
    fetchImpl: async () => {
      throw new Error('çevrimdışı')
    }
  })
  assert.equal(failed.ok, false)
  assert.equal(failed.status.subscriptionRules, 1, 'eski kural korunmalı')
  assert.equal(manager.check('https://ads.example/x.js', 'script').blocked, true)

  const disabled = manager.setSubscriptionEnabled(id, false)
  assert.equal(disabled.ok, true)
  assert.equal(disabled.status.subscriptionRules, 0)
  assert.equal(manager.check('https://ads.example/x.js', 'script').blocked, false)

  const enabled = manager.setSubscriptionEnabled(id, true)
  assert.equal(enabled.status.subscriptionRules, 1)
  assert.equal(manager.check('https://ads.example/x.js', 'script').blocked, true)

  const removed = manager.removeSubscription(id)
  assert.equal(removed.ok, true)
  assert.equal(removed.status.subscriptions.length, 0)
  assert.equal(manager.removeSubscription(id).ok, false)
})

check('tümünü yenile yalnızca etkin abonelikleri indiriyor', async () => {
  const manager = makeManager()
  const first = manager.addSubscription('https://bir.example/list.txt')
  const second = manager.addSubscription('https://iki.example/list.txt')
  manager.setSubscriptionEnabled(second.id, false)
  const requested = []
  const result = await manager.refreshAllSubscriptions({
    fetchImpl: async (url) => {
      requested.push(url)
      return fakeResponse('||ads.example^\n')
    }
  })
  assert.equal(result.ok, true)
  assert.equal(result.refreshed, 1)
  assert.equal(result.failed, 0)
  assert.deepEqual(requested, ['https://bir.example/list.txt'])
  assert.equal(result.status.subscriptions.find((item) => item.id === first.id).ruleCount, 1)
  assert.equal(result.status.subscriptions.find((item) => item.id === second.id).ruleCount, 0)
})

check('depodaki bozuk abonelik kayıtları temizleniyor', () => {
  const cleaned = subs.sanitizeStoredSubscriptions([
    { url: 'http://kotu.example/list.txt' },
    { url: 'https://iyi.example/list.txt', rules: ['||ads.example^', 'example.com##} x {', 42], enabled: false },
    { url: 'https://iyi.example/list.txt', rules: [] },
    null,
    'metin'
  ])
  assert.equal(cleaned.length, 1)
  assert.equal(cleaned[0].url, 'https://iyi.example/list.txt')
  assert.deepEqual(cleaned[0].rules, ['||ads.example^'])
  assert.equal(cleaned[0].enabled, false)
})

check('IPC, preload, arayüz ve belgeler abonelik akışını sunuyor', () => {
  for (const channel of [
    'internal:adblock:add-subscription',
    'internal:adblock:remove-subscription',
    'internal:adblock:toggle-subscription',
    'internal:adblock:refresh-subscription',
    'internal:adblock:refresh-subscriptions'
  ]) {
    assert.ok(ipc.includes(channel), `ipc kanalı yok: ${channel}`)
    assert.ok(preload.includes(channel), `preload kanalı yok: ${channel}`)
  }
  has(preload, /refreshSubscriptions:\s*\(\)/, 'preload refreshSubscriptions')
  has(preload, /setSubscriptionEnabled:/, 'preload setSubscriptionEnabled')
  for (const id of ['subscriptionForm', 'subscriptionInput', 'subscriptionTitle', 'subscriptionList', 'refreshAllBtn']) {
    assert.ok(pageHtml.includes(`id="${id}"`), `eksik öğe: ${id}`)
  }
  has(page, /call\('refreshSubscription'/, 'arayüz yenileme çağrısı')
  has(page, /call\('refreshSubscriptions'\)/, 'arayüz tümünü yenileme çağrısı')
  has(page, /call\('setSubscriptionEnabled'/, 'arayüz aç/kapat çağrısı')
  has(pageHtml, /yalnızca siz yenilediğinizde/i, 'elle yenileme notu')
  has(pkg, /"test:adblock-subscriptions":\s*"node scripts\/test-adblock-subscriptions\.js"/, 'package script')
  has(ci, /test-adblock-subscriptions\.js/, 'CI adımı')
  has(readme, /Filtre abonelikleri/i, 'README abonelik bölümü')
  has(readme, /test:adblock-subscriptions/, 'README test satırı')
})

;(async () => {
  console.log('Reklam filtresi abonelikleri')
  for (const [name, fn] of checks) {
    await fn()
    console.log('  ok  ', name)
  }
  console.log('')
  console.log(`PASS — ${checks.length} abonelik güvenliği kontrolü geçti.`)
})().catch((err) => {
  console.error(err)
  process.exit(1)
})
