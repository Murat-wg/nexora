'use strict'

/* Profil senkronizasyonunun birim/kaynak denetimleri (harici bağımlılık yok).
 *   node scripts/test-sync.js
 */

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const syncModule = require(path.join(root, 'src', 'main', 'sync'))
const {
  SyncManager,
  KEYS,
  SECRET_SETTINGS,
  retryDelay,
  sanitizeItem,
  sanitizeSnapshot,
  validSnapshot
} = syncModule

let count = 0
function check(name, fn) {
  fn()
  count += 1
  console.log('  ok  ', name)
}

function memoryStore(initial = {}) {
  const data = {
    settings: { theme: 'system', language: 'tr', aiKey: 'gizli-anahtar', syncEnabled: false },
    ...initial
  }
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

function managerFor(store) {
  return new SyncManager(store, { profile: { id: 'profil-1', name: 'İş profili' } })
}

console.log('Profil senkronizasyonu denetimi')

check('senkron kapsamı oturum, izin ve PWA verilerini içeriyor', () => {
  for (const key of ['savedSessions', 'sitePermissions', 'pwaApps']) {
    assert.ok(KEYS.includes(key), key)
  }
  assert.equal(KEYS.includes('passwords'), false)
})

check('gizli ve cihaza özel ayarlar pakete yazılmıyor', () => {
  const store = memoryStore()
  const manager = managerFor(store)
  const snapshot = manager.snapshot()
  assert.equal(snapshot.settings.aiKey, undefined)
  assert.equal(snapshot.settings.syncPass, undefined)
  for (const key of SECRET_SETTINGS) assert.equal(snapshot.settings[key], undefined)
  assert.equal(snapshot.version, 2)
  assert.equal(snapshot.profile.name, 'İş profili')
  assert.ok(snapshot.deviceId)
  assert.ok(snapshot.revision >= 1)
})

check('uzak paket boyut, biçim ve URL açısından doğrulanıyor', () => {
  assert.equal(validSnapshot({ version: 2, bookmarks: [] }), true)
  assert.equal(validSnapshot({ version: 3, bookmarks: [] }), false)
  assert.equal(validSnapshot({ version: 2, bookmarks: {} }), false)
  // En az bir veri anahtarı bulunmalı.
  assert.equal(validSnapshot({ version: 2 }), false)
  assert.equal(sanitizeSnapshot({ version: 2, bookmarks: [] }).version, 2)
})

check('uzak öğelerde güvensiz URL ve yerel dosya yolu ayıklanıyor', () => {
  const clean = sanitizeSnapshot({
    version: 2,
    deviceId: 'cihaz-2',
    bookmarks: [
      { id: 'a', url: 'https://guvenli.example/', title: 'A' },
      { id: 'b', url: 'javascript:alert(1)' }
    ],
    extensions: [{ id: 'ext', path: 'C:\\kötü\\klasör', name: 'Eklenti' }],
    pwaApps: [{ id: 'https://uyg.example/', url: 'https://uyg.example/', path: 'C:\\kötü' }],
    savedSessions: [{ id: 's', tabs: [
      { url: 'https://sekme.example/' },
      { url: 'file:///C:/exe/cift-tikla.exe' }
    ] }],
    sitePermissions: { 'https://izin.example/': { camera: 'allow' }, 'javascript:alert(1)': { camera: 'allow' } },
    settings: { theme: 'light', aiKey: 'sızdırmaz' }
  })
  assert.equal(clean.bookmarks.length, 1)
  assert.equal(clean.extensions[0].path, undefined)
  assert.equal(clean.pwaApps[0].path, undefined)
  assert.deepEqual(Object.keys(clean.sitePermissions), ['https://izin.example/'])
  assert.equal(clean.savedSessions[0].tabs.length, 1)
  assert.equal(clean.settings.aiKey, undefined)
  assert.equal(clean.deviceId, 'cihaz-2')
  assert.equal(sanitizeItem('extensions', { id: 'e', path: 'C:\\x' }).path, undefined)
})

check('artımlı birleştirmede daha yeni öğe kazanıyor', () => {
  const store = memoryStore({
    bookmarks: [
      { id: 'a', url: 'https://eski.example/', time: 100 },
      { id: 'b', url: 'https://sabit.example/', time: 100 }
    ]
  })
  const manager = managerFor(store)
  const remote = sanitizeSnapshot({
    version: 2,
    bookmarks: [
      { id: 'a', url: 'https://yeni.example/', time: 200 },
      { id: 'c', url: 'https://eklenen.example/', time: 200 }
    ]
  })
  const merged = manager.merge(remote)
  const byId = new Map(merged.bookmarks.map((item) => [item.id, item]))
  assert.equal(byId.get('a').url, 'https://yeni.example/')
  assert.equal(byId.get('b').url, 'https://sabit.example/')
  assert.equal(byId.get('c').url, 'https://eklenen.example/')
})

check('ayar çakışması taban çizgisine göre bulunup çözülebiliyor', () => {
  const store = memoryStore()
  const manager = managerFor(store)
  manager.updateBaseline({
    version: 2,
    settings: { theme: 'system', language: 'tr' },
    bookmarks: []
  })
  store.set('settings', { ...store.get('settings'), theme: 'dark' })
  const remote = sanitizeSnapshot({ version: 2, settings: { theme: 'light', language: 'tr' }, bookmarks: [] })
  manager.merge(remote)
  const conflicts = manager.conflicts(remote)
  assert.ok(conflicts.some((item) => item.id === 'settings:theme'), JSON.stringify(conflicts))
  const resolved = manager.resolve('settings:theme', 'remote')
  assert.equal(resolved.ok, true)
  assert.equal(store.get('settings').theme, 'light')
  assert.equal(store.get('settings').aiKey, 'gizli-anahtar')
})

check('site izinleri çakışması origin bazında raporlanıyor', () => {
  const store = memoryStore({
    sitePermissions: { 'https://izin.example/': { camera: 'allow' } }
  })
  const manager = managerFor(store)
  manager.updateBaseline({
    version: 2,
    bookmarks: [],
    sitePermissions: { 'https://izin.example/': { camera: 'allow' } }
  })
  store.set('sitePermissions', { 'https://izin.example/': { camera: 'deny' } })
  const remote = sanitizeSnapshot({
    version: 2,
    bookmarks: [],
    sitePermissions: { 'https://izin.example/': { camera: 'prompt' } },
    deviceId: 'cihaz-2'
  })
  const conflict = manager.conflicts(remote).find((item) => item.id === 'sitePermissions:https://izin.example/')
  assert.ok(conflict, 'site izni çakışması bulunamadı')
  assert.equal(conflict.remoteDevice, 'cihaz-2')
  assert.equal(manager.resolve(conflict.id, 'local').ok, true)
  assert.equal(store.get('sitePermissions')['https://izin.example/'].camera, 'deny')
})

check('yeniden deneme gecikmeleri katlanarak artıyor ve sınırlanıyor', () => {
  assert.equal(retryDelay(0), 30000)
  assert.equal(retryDelay(1), 60000)
  assert.equal(retryDelay(2), 300000)
  assert.equal(retryDelay(99), 900000)
})

check('kaynakta retry, profile ve gizli alan koruması korunuyor', () => {
  const source = fs.readFileSync(path.join(root, 'src', 'main', 'sync.js'), 'utf8')
  assert.match(source, /scheduleRetry\(\)/)
  assert.match(source, /resetRetry\(\)/)
  assert.match(source, /this\.profile/)
  assert.match(source, /isSecretSetting\(key, value\)/)
  assert.match(source, /safeWebDAVURL\(raw\)/)
  const ipc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc.js'), 'utf8')
  assert.match(ipc, /internal:import:apply-session/)
})

console.log('')
console.log(`PASS — ${count} profil senkronizasyonu testi geçti.`)
