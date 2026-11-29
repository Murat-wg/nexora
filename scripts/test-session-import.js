'use strict'

/* Tam oturum içe aktarma ayrıştırıcısı için harici bağımlılıksız birim testleri.
 *   node scripts/test-session-import.js
 */

const assert = require('node:assert/strict')
const path = require('node:path')
const {
  parseSNSS,
  parseJSONSession,
  parseSessionFile,
  toSessionRecord
} = require(path.join(__dirname, '..', 'src', 'main', 'session-import'))
const { SessionManager } = require(path.join(__dirname, '..', 'src', 'main', 'sessions'))

let count = 0
function check(name, fn) {
  fn()
  count += 1
  console.log('  ok  ', name)
}

function pickleWide(text) {
  const body = Buffer.from(text, 'utf16le')
  const header = Buffer.alloc(4)
  header.writeUInt32LE(text.length + 1, 0)
  return Buffer.concat([header, body, Buffer.alloc(2)])
}

function navPayload(url, title) {
  const strings = Buffer.concat([pickleWide(url), pickleWide(title)])
  const header = Buffer.alloc(4)
  header.writeUInt32LE(strings.length + 4, 0)
  return Buffer.concat([header, strings])
}

function tabPayload(id) {
  const body = Buffer.alloc(16)
  body.writeUInt32LE(id, 0)
  body.writeUInt32LE(1, 4)
  const header = Buffer.alloc(4)
  header.writeUInt32LE(body.length + 4, 0)
  return Buffer.concat([header, body])
}

function command(id, payload) {
  const head = Buffer.alloc(8)
  head.writeUInt32LE(id, 0)
  head.writeInt32LE(payload.length, 4)
  return Buffer.concat([head, payload])
}

function memoryStore(initial = {}) {
  const data = { ...initial }
  return {
    data,
    get(key, fallback) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : fallback
    },
    set(key, value) { data[key] = value },
    save() {},
    flush() {}
  }
}

console.log('Oturum içe aktarma denetimi')

check('SNSS komut akışından sekme sırası ve başlıklar çıkarılıyor', () => {
  const buffer = Buffer.concat([
    command(1, navPayload('https://haber.example/gundem', 'Gündem')),
    command(2, tabPayload(7)),
    command(1, navPayload('https://posta.example/gelen', 'Gelen kutusu')),
    command(2, tabPayload(8))
  ])
  const parsed = parseSNSS(buffer)
  assert.equal(parsed.tabs.length, 2)
  assert.equal(parsed.tabs[0].url, 'https://haber.example/gundem')
  assert.equal(parsed.tabs[0].title, 'Gündem')
  assert.equal(parsed.tabs[1].title, 'Gelen kutusu')
  assert.equal(parsed.stats.structured, true)
  assert.equal(parsed.windows.length, 1)
})

check('yapılandırılamayan ikili dosyada URL taraması yedek olarak çalışıyor', () => {
  const text = 'rastgele ikili veri https://eski.example/aciksekme?x=1 son'
  const buffer = Buffer.from(text, 'utf16le')
  const parsed = parseSNSS(buffer)
  assert.equal(parsed.tabs.length >= 1, true)
  assert.ok(parsed.tabs.some((tab) => tab.url === 'https://eski.example/aciksekme?x=1'))
  assert.equal(parsed.stats.fallback, true)
})

check('JSON oturumunda pencereler, sıra, grup ve sabitli sekme korunuyor', () => {
  const parsed = parseJSONSession({
    windows: [
      {
        tabs: [
          { url: 'https://a.example/', title: 'A', pinned: true, groupId: 'g1' },
          { url: 'javascript:alert(1)', title: 'kötü' },
          { url: 'https://b.example/', title: 'B' }
        ],
        activeIndex: 1
      },
      { tabs: [{ url: 'nexora://newtab' }] }
    ],
    groups: [{ id: 'g1', name: 'Çalışma', color: 'blue' }]
  }, 'session.json')
  assert.equal(parsed.windows.length, 2)
  assert.equal(parsed.tabs.length, 3)
  assert.equal(parsed.tabs[0].pinned, true)
  assert.equal(parsed.tabs[0].groupId, 'g1')
  assert.equal(parsed.groups[0].name, 'Çalışma')
  assert.equal(parsed.windows[0].activeIndex, 1)
})

check('güvenli olmayan adresler kayda girmeden önce atılıyor', () => {
  const record = toSessionRecord({
    source: 'json',
    windows: [{ tabs: [
      { url: 'https:// guvenli.example/', title: 'boşluklu' },
      { url: 'data:text/html,<script>alert(1)</script>' },
      { url: 'file:///C:/rapor.pdf' },
      { url: 'http://yerel.example/' }
    ] }],
    groups: []
  }, 'disa-aktarim.json')
  assert.equal(record.tabs.length, 2)
  assert.deepEqual(record.tabs.map((tab) => tab.url), ['file:///C:/rapor.pdf', 'http://yerel.example/'])
  assert.equal(record.name, 'disa-aktarim.json')
})

check('SessionManager içe aktarılan pencereleri normalleştirip sınırlıyor', () => {
  const manager = new SessionManager(memoryStore())
  const manyTabs = Array.from({ length: 250 }, (_unused, index) => ({ url: `https://site${index}.example/` }))
  const result = manager.import(JSON.stringify({
    name: 'İçe aktarılan',
    tabs: manyTabs,
    windows: [
      { tabs: manyTabs.slice(0, 120), activeIndex: 119 },
      { tabs: manyTabs.slice(120), activeIndex: 0 }
    ],
    source: 'snss'
  }))
  assert.equal(result.ok, true)
  const saved = manager.open(result.id)
  assert.equal(saved.tabs.length, 200)
  assert.equal(saved.windows.length, 2)
  assert.equal(saved.windows[0].tabs.length, 120)
  assert.equal(saved.windows[0].activeIndex, 119)
  assert.equal(saved.source, 'snss')
})

check('dosya uzantısı ve içerik türü doğru ayrıştırıcıya yönlendiriliyor', () => {
  const json = Buffer.from(JSON.stringify({ tabs: [{ url: 'https://example.org/' }] }), 'utf8')
  assert.equal(parseSessionFile('oturum.json', json).source, 'json')
  const html = Buffer.from('<a href="https://example.org/yol">Başlık</a>', 'utf8')
  const parsed = parseSessionFile('oturum.html', html)
  assert.equal(parsed.tabs[0].title, 'Başlık')
  assert.equal(parsed.tabs[0].url, 'https://example.org/yol')
})

console.log('')
console.log(`PASS — ${count} oturum içe aktarma testi geçti.`)
