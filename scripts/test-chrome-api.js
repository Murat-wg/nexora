'use strict'

/* chrome.* köprüsü testi: 12 API alanının kanal eşleşmesini ve temel
   işlevlerini sahte bir ana süreç bağlamıyla doğrular.

   Kullanım: npm run test:chrome-api
*/

const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createChromeApi } = require('../src/main/chrome-api')

const root = path.join(__dirname, '..')
const AREAS = [
  'tabs', 'storage', 'runtime', 'action', 'contextMenus', 'scripting',
  'webNavigation', 'webRequest', 'permissions', 'sidePanel', 'offscreen',
  'declarativeNetRequest'
]
const CHANNELS = {
  tabs: 'chrome:tabs',
  storage: 'chrome:storage',
  runtime: 'chrome:runtime',
  action: 'chrome:action',
  contextMenus: 'chrome:context-menus',
  scripting: 'chrome:scripting',
  webNavigation: 'chrome:web-navigation',
  webRequest: 'chrome:web-request',
  permissions: 'chrome:permissions',
  sidePanel: 'chrome:side-panel',
  offscreen: 'chrome:offscreen',
  declarativeNetRequest: 'chrome:dnr'
}

let count = 0
const queued = []
function check(name, fn) {
  queued.push({ name, fn })
}

function source(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8')
}

function makeContext() {
  const data = {}
  const store = {
    get: (key, fallback) => (key in data ? data[key] : fallback),
    set: (key, value) => { data[key] = value }
  }
  const rows = []
  const permissions = {
    list: () => rows.map((row) => ({ ...row })),
    set: (origin, type, decision) => {
      const row = rows.find((item) => item.origin === origin) || (rows.push({ origin }), rows[rows.length - 1])
      row[type] = decision
      return true
    },
    remove: (origin, type) => {
      const row = rows.find((item) => item.origin === origin)
      if (row) delete row[type]
      return true
    }
  }

  const win = {
    base: { id: 1 },
    incognito: false,
    destroyed: false,
    activeId: null,
    tabs: new Map(),
    _next: 100,
    chromeWc: { send() {}, isDestroyed: () => false },
    session: { webRequest: {} },
    pushState() {},
    selectTab(id) { this.activeId = id },
    closeTab(id) { this.tabs.delete(id) },
    loadURL(tab, url) { tab.url = url },
    createTab(url, opts = {}) {
      const tab = {
        id: this._next++,
        url: url || '',
        title: 'Sekme',
        favicon: null,
        loading: false,
        muted: false,
        pinned: !!opts.pinned,
        groupId: null,
        wc: {
          executeJavaScript: async () => 42,
          insertCSS: async () => 'css-key',
          removeInsertedCSS: async () => {},
          isDestroyed: () => false,
          reload() {},
          setAudioMuted() {},
          mainFrame: { url: url || '', routingId: 0, framesInSubtree: [] }
        }
      }
      this.tabs.set(tab.id, tab)
      if (this.activeId == null) this.activeId = tab.id
      return tab
    }
  }

  const ctx = {
    store,
    permissions,
    windows: new Set([win]),
    windowForWebContents: () => win,
    adblock: {
      checker: null,
      setDynamicChecker(fn) { this.checker = fn }
    }
  }
  const tab = win.createTab('https://ornek.example/sayfa', {})
  return { ctx, win, tab }
}

const { ctx, win, tab } = makeContext()
const api = createChromeApi(ctx)
const event = { sender: { id: 7 } }
const call = (area, method, args) => api.handle(area, event, { method, args })

console.log('chrome.* köprüsü denetimi')

check('12 API alanı kayıtlı', () => {
  assert.equal(api.areas.length, AREAS.length)
  for (const area of AREAS) assert.ok(api.areas.includes(area), area)
})

check('preload ve ipc.js aynı 12 literal kanalı kullanıyor', () => {
  const chromePreload = source('src/preload/chrome.js')
  const internalPreload = source('src/preload/internal.js')
  const ipc = source('src/main/ipc.js')
  for (const method of Object.values(CHANNELS)) {
    const literal = `invoke('${method}'`
    assert.ok(chromePreload.includes(literal), `chrome.js ${method}`)
    assert.ok(internalPreload.includes(literal), `internal.js ${method}`)
    assert.ok(ipc.includes(`ipcMain.handle('${method}'`), `ipc.js ${method}`)
  }
})

check('chrome.tabs.query/get/create/update/remove çalışıyor', () => {
  const list = call('tabs', 'query', [{}])
  assert.equal(list.length, 1)
  assert.equal(list[0].url, 'https://ornek.example/sayfa')
  assert.equal(call('tabs', 'get', [tab.id]).id, tab.id)

  const created = call('tabs', 'create', [{ url: 'https://yeni.example/', active: false }])
  assert.ok(created.id > tab.id)
  assert.equal(created.active, false)

  const updated = call('tabs', 'update', [tab.id, { pinned: true }])
  assert.equal(updated.pinned, true)

  call('tabs', 'remove', [[created.id]])
  assert.equal(win.tabs.has(created.id), false)
})

check('chrome.storage local/session get/set/remove/clear çalışıyor', () => {
  call('storage', 'set', ['local', { a: 1, b: { c: 2 } }])
  assert.deepEqual(call('storage', 'get', ['local', ['a', 'b']]), { a: 1, b: { c: 2 } })
  assert.deepEqual(call('storage', 'get', ['local', { a: 0, yok: 9 }]), { a: 1, yok: 9 })
  call('storage', 'remove', ['local', ['a']])
  assert.deepEqual(call('storage', 'get', ['local', ['a']]), {})
  call('storage', 'clear', ['local'])
  assert.deepEqual(call('storage', 'get', ['local', null]), {})

  call('storage', 'set', ['session', { s: 1 }])
  assert.deepEqual(call('storage', 'get', ['session', ['s']]), { s: 1 })
  call('storage', 'clear', ['session'])
  assert.deepEqual(call('storage', 'get', ['session', ['s']]), {})
})

check('chrome.runtime getURL/getPlatformInfo çalışıyor', () => {
  assert.equal(call('runtime', 'getURL', ['/sayfa.html']), 'nexora://sayfa.html')
  assert.equal(call('runtime', 'getPlatformInfo', []).os, process.platform === 'win32' ? 'win' : process.platform)
})

check('chrome.action durumu saklıyor', () => {
  call('action', 'setBadgeText', [{ text: '3' }])
  call('action', 'setBadgeBackgroundColor', [{ color: '#ff0000' }])
  const state = call('action', 'getState', [])
  assert.equal(state.badgeText, '3')
  assert.equal(state.badgeColor, '#ff0000')
})

check('chrome.contextMenus CRUD çalışıyor', () => {
  const id = call('contextMenus', 'create', [{ title: 'Bağlantıyı aç' }])
  assert.equal(call('contextMenus', 'list', []).length, 1)
  call('contextMenus', 'update', [id, { title: 'Yeni' }])
  assert.equal(call('contextMenus', 'list', [])[0].title, 'Yeni')
  call('contextMenus', 'remove', [id])
  assert.equal(call('contextMenus', 'list', []).length, 0)
  call('contextMenus', 'create', [{ title: 'x' }])
  call('contextMenus', 'removeAll', [])
  assert.equal(call('contextMenus', 'list', []).length, 0)
})

check('chrome.scripting kod/CSS enjekte ediyor', async () => {
  const [result] = await call('scripting', 'executeScript', [{ target: { tabId: tab.id }, code: '1+1' }])
  assert.equal(result.result, 42)
  assert.equal((await call('scripting', 'insertCSS', [{ target: { tabId: tab.id }, css: 'body{}' }])).key, 'css-key')
  assert.equal(await call('scripting', 'removeCSS', [{ target: { tabId: tab.id }, cssKey: 'css-key' }]), true)
})

check('chrome.webNavigation çerçeve bilgisi veriyor', () => {
  const frame = call('webNavigation', 'getFrame', [{ tabId: tab.id, frameId: 0 }])
  assert.equal(frame.frameId, 0)
  assert.ok(Array.isArray(call('webNavigation', 'getAllFrames', [{ tabId: tab.id }])))
})

check('chrome.permissions getAll/contains/request/remove çalışıyor', () => {
  assert.deepEqual(call('permissions', 'request', [{ permissions: ['camera'], origins: ['https://ornek.example'] }]), true)
  assert.equal(call('permissions', 'contains', [{ permissions: ['camera'] }]), true)
  assert.ok(call('permissions', 'getAll', []).permissions.includes('camera'))
  assert.equal(call('permissions', 'remove', [{ permissions: ['camera'], origins: ['https://ornek.example'] }]), true)
  assert.equal(call('permissions', 'contains', [{ permissions: ['camera'] }]), false)
})

check('chrome.declarativeNetRequest kural CRUD ve regex doğrulaması', () => {
  call('declarativeNetRequest', 'updateSessionRules', [{
    addRules: [{ id: 1, action: { type: 'block' }, condition: { urlFilter: 'reklam' } }]
  }])
  assert.equal(call('declarativeNetRequest', 'getSessionRules', []).length, 1)
  assert.equal(typeof ctx.adblock.checker, 'function')
  assert.equal(ctx.adblock.checker('https://reklam.example/x'), true)
  assert.equal(ctx.adblock.checker('https://temiz.example/'), false)
  call('declarativeNetRequest', 'updateSessionRules', [{ removeRuleIds: [1] }])
  assert.equal(call('declarativeNetRequest', 'getSessionRules', []).length, 0)
  call('declarativeNetRequest', 'updateDynamicRules', [{ addRules: [{ id: 2, action: { type: 'allow' }, condition: { urlFilter: 'x' } }] }])
  assert.equal(call('declarativeNetRequest', 'getDynamicRules', []).length, 1)
  assert.equal(call('declarativeNetRequest', 'isRegexSupported', [{ regex: '^https://' }]).isSupported, true)
  assert.equal(call('declarativeNetRequest', 'isRegexSupported', [{ regex: '[' }]).isSupported, false)
})

check('bilinmeyen alan/metot Türkçe hata veriyor', () => {
  assert.throws(() => api.handle('yok', event, { method: 'x' }), /Bilinmeyen chrome alanı/)
  assert.throws(() => api.handle('tabs', event, { method: 'yok' }), /desteklenmiyor/)
})

;(async () => {
  for (const item of queued) {
    await item.fn()
    count += 1
    console.log('  ok  ', item.name)
  }
  console.log('')
  console.log(`PASS — ${count} chrome.* köprüsü kontrolü geçti.`)
})().catch((err) => {
  console.error(err)
  process.exitCode = 1
})