'use strict'

/* Tek adımlı ilk kurulum akışı için harici bağımlılıksız birim testleri.
 *   node scripts/test-setup.js
 *
 * Gerçek bir tarayıcı gerektirmez: geçici bir Chrome kullanıcı dizini oluşturur,
 * profil algılama/önizleme/içe aktarmanın diyalog açmadan çalıştığını doğrular.
 */

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const root = path.join(__dirname, '..')
const { Importer, parseProfilePermissions, parseProfilePWAs } = require(path.join(root, 'src', 'main', 'importer'))
const { INTERNAL_HOSTS, internalPageName } = require(path.join(root, 'src', 'main', 'util'))
const { DEFAULT_STATE } = require(path.join(root, 'src', 'main', 'store'))
const syncSource = fs.readFileSync(path.join(root, 'src', 'main', 'sync.js'), 'utf8')
const ipcSource = fs.readFileSync(path.join(root, 'src', 'main', 'ipc.js'), 'utf8')
const preloadSource = fs.readFileSync(path.join(root, 'src', 'preload', 'internal.js'), 'utf8')
const setupPage = fs.readFileSync(path.join(root, 'src', 'pages', 'setup.js'), 'utf8')
const setupHTML = fs.readFileSync(path.join(root, 'src', 'pages', 'setup.html'), 'utf8')

let count = 0
function check(name, fn) {
  fn()
  count += 1
  console.log('  ok  ', name)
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

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}

function fixture() {
  const base = path.join(os.tmpdir(), 'opencode', `nexora-setup-${process.pid}`)
  fs.rmSync(base, { recursive: true, force: true })
  const userData = path.join(base, 'User Data')
  const profile = path.join(userData, 'Default')
  const nested = path.join(profile, 'Nested')
  write(path.join(profile, 'Bookmarks'), {
    roots: {
      bookmark_bar: {
        type: 'folder',
        children: [
          { type: 'url', name: 'Bir', url: 'https://bir.example/', date_added: '13300000000000000' },
          { type: 'folder', name: 'Klasör', children: [
            { type: 'url', name: 'İki', url: 'https://iki.example/' },
            { type: 'url', name: 'kötü', url: 'javascript:alert(1)' }
          ] }
        ]
      }
    }
  })
  write(path.join(profile, 'Preferences'), {
    profile: {
      content_settings: {
        exceptions: {
          camera: { 'https://cam.example:443,*': { setting: 1 } },
          microphone_stream: { 'https://mic.example': { setting: 2 } },
          notifications: { '[*.]wild.example': { setting: 1 } },
          geolocation: { 'https://geo.example': { setting: 1 } },
          media: { 'https://media.example': { camera: 1, microphone: 2 } }
        }
      }
    }
  })
  write(path.join(profile, 'Sessions', 'Current Session'), {
    windows: [{
      activeIndex: 1,
      tabs: [
        { url: 'https://bir.example/', title: 'Bir', pinned: true, groupId: 'g1' },
        { url: 'https://iki.example/', title: 'İki' }
      ],
      groups: [{ id: 'g1', name: 'İş', color: 'blue' }]
    }]
  })
  write(path.join(profile, 'Web Applications', '_metadata', 'app.json'), {
    app_url: 'https://app.example/',
    manifest: {
      name: 'Örnek Uygulama',
      start_url: './start.html',
      scope: './',
      theme_color: '#123456',
      icons: [{ src: 'icon-192.png', sizes: '192x192' }]
    }
  })
  write(path.join(nested, 'Preferences'), {})
  return { base, userData, profile }
}

console.log('İlk kurulum denetimi')

check('dahili sayfa ve cihaza özel durum tanımlı', () => {
  assert.equal(INTERNAL_HOSTS.has('baslangic'), true)
  assert.equal(DEFAULT_STATE.setupCompleted, false)
  assert.equal(syncSource.includes('setupCompleted'), false)
})

check('baslangic hostu setup.html sayfasına çözülüyor', () => {
  assert.equal(internalPageName('baslangic'), 'setup')
  assert.equal(internalPageName('newtab'), 'newtab')
  assert.equal(internalPageName('bilinmeyen'), 'newtab')
})

check('dört IPC kanalı preload ve ana süreçte eşleşiyor', () => {
  for (const name of ['status', 'plan', 'apply', 'skip']) {
    assert.equal(preloadSource.includes(`internal:setup:${name}`), true, name)
    assert.equal(ipcSource.includes(`'internal:setup:${name}'`), true, name)
  }
  for (const name of ['status', 'plan', 'apply', 'skip']) {
    assert.equal(setupPage.includes(`setupCall('${name}'`), true, name)
  }
})

check('profil geçişi dosya diyaloğu kullanmıyor', () => {
  const importerSource = fs.readFileSync(path.join(root, 'src', 'main', 'importer.js'), 'utf8')
  for (const method of ['inspectProfile(', 'importFromProfile(']) {
    const start = importerSource.indexOf(method)
    assert.equal(start > -1, true, method)
  }
  assert.equal(setupPage.includes('showOpenDialog'), false)
  assert.equal(setupHTML.includes('internal:pick'), false)
})

check('site izinleri joker originleri atlayıp güvenli kayda çeviriyor', () => {
  const parsed = parseProfilePermissions({
    profile: { content_settings: { exceptions: {
      camera: { 'https://cam.example:443,*': { setting: 1 }, '[*.]wild.example': { setting: 2 } },
      microphone_stream: { 'https://mic.example': { setting: 2 } },
      media: { 'https://media.example': { camera: 1, microphone: 2 } }
    } } }
  })
  assert.equal(parsed.skipped, 1)
  const key = (entry) => `${entry.origin}|${entry.type}|${entry.value}`
  const keys = parsed.entries.map(key)
  assert.equal(keys.includes('https://cam.example|camera|allow'), true)
  assert.equal(keys.includes('https://mic.example|microphone|block'), true)
  assert.equal(keys.includes('https://media.example|camera|allow'), true)
  assert.equal(keys.includes('https://media.example|microphone|block'), true)
  assert.equal(keys.some((value) => value.includes('wild')), false)
})

check('PWA meta verisi http(s) adresleriyle normalleştiriliyor', () => {
  const apps = parseProfilePWAs([{ text: JSON.stringify({
    app_url: 'https://app.example/',
    manifest: {
      name: 'Örnek Uygulama',
      start_url: './start.html',
      scope: './',
      icons: [{ src: 'icon-192.png', sizes: '192x192' }]
    }
  }) }])
  assert.equal(apps.length, 1)
  assert.equal(apps[0].startUrl, 'https://app.example/start.html')
  assert.equal(apps[0].name, 'Örnek Uygulama')
  assert.equal(apps[0].iconUrl, 'https://app.example/icon-192.png')
  assert.equal(apps[0].id.length, 16)
})

async function asyncCheck(name, fn) {
  await fn()
  count += 1
  console.log('  ok  ', name)
}

;(async () => {
  const envKey = 'NEXORA_CHROME_USER_DATA'
  const previous = process.env[envKey]
  const fx = fixture()
  process.env[envKey] = fx.userData
  const importer = new Importer(memoryStore({ bookmarks: [], history: [] }))
  let dialogCalls = 0
  importer._pick = async () => { dialogCalls += 1; throw new Error('diyalog açıldı') }

  try {
    await asyncCheck('profiller yalnızca kökün doğrudan alt dizinlerinden alınıyor', async () => {
      const list = importer.listProfiles('chrome')
      assert.equal(list.length, 1)
      assert.equal(list[0].name, 'Default')
      assert.equal(importer.resolveProfile('chrome', fx.profile).path, fx.profile)
      assert.equal(importer.resolveProfile('chrome', path.join(fx.profile, 'Nested')), null)
      assert.equal(importer.resolveProfile('chrome', path.join(fx.base, 'baska')), null)
      assert.equal(importer.resolveProfile('chrome').path, fx.profile)
    })

    await asyncCheck('önizleme yalnızca okur ve içerikleri sayar', async () => {
      const plan = await importer.inspectProfile('chrome', fx.profile)
      assert.equal(plan.ok, true)
      assert.equal(plan.items.bookmarks.count, 2)
      assert.equal(plan.items.permissions.count, 5)
      assert.equal(plan.items.permissions.skipped, 1)
      assert.equal(plan.items.pwa.count, 1)
      assert.equal(plan.items.sessions.tabs, 2)
      assert.equal(plan.items.sessions.windows, 1)
      assert.equal(plan.session.tabs[0].pinned, true)
      assert.equal(dialogCalls, 0)
    })

    await asyncCheck('tek onaylı geçiş diyalog açmadan veriyi kopyalıyor', async () => {
      const result = await importer.importFromProfile('chrome', fx.profile, {
        bookmarks: true, history: true, sessions: true, permissions: true, pwa: true
      })
      assert.equal(result.ok, true)
      assert.equal(result.error, null)
      assert.equal(result.bookmarks.added, 2)
      assert.equal(result.session.tabs.length, 2)
      assert.equal(result.session.windows[0].tabs[1].title, 'İki')
      assert.equal(result.permissions.length, 5)
      assert.equal(result.pwa.length, 1)
      assert.equal(importer.store.get('bookmarks').length, 2)
      assert.equal(dialogCalls, 0)
    })

    await asyncCheck('izinsiz profil yolu reddediliyor', async () => {
      const result = await importer.importFromProfile('chrome', path.join(fx.base, 'baska'), {})
      assert.equal(result.ok, false)
      assert.equal(result.permissions.length, 0)
      assert.equal(dialogCalls, 0)
    })

    await asyncCheck('seçilmeyen veriler kopyalanmıyor', async () => {
      const store = memoryStore({ bookmarks: [], history: [] })
      const other = new Importer(store)
      other._pick = async () => { throw new Error('diyalog açıldı') }
      const result = await other.importFromProfile('chrome', fx.profile, {
        bookmarks: false, history: false, sessions: false, permissions: false, pwa: false
      })
      assert.equal(result.bookmarks, null)
      assert.equal(result.session, null)
      assert.equal(result.permissions.length, 0)
      assert.equal(result.pwa.length, 0)
      assert.equal(store.get('bookmarks').length, 0)
    })
  } finally {
    if (previous === undefined) delete process.env[envKey]
    else process.env[envKey] = previous
    fs.rmSync(fx.base, { recursive: true, force: true })
  }

  console.log(`\nPASS — ${count} ilk kurulum testi geçti.`)
})().catch((err) => {
  console.error('FAIL — ilk kurulum testi:', err)
  process.exitCode = 1
})
