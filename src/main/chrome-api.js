'use strict'

/* Chrome uzantı API'lerinin Nexora köprüsü.
 *
 * Her API alanı tek bir IPC kanalı kullanır: `chrome:<alan>` ve gövde
 * `{ method, args }` biçimindedir. Böylece hem parite denetimi tek tek
 * kanalları görür hem de alan içindeki metotlar tek yerden yönetilir.
 *
 * Kapsam notu:
 *  - tabs/storage/runtime/scripting/webNavigation/permissions/action/
 *    contextMenus/sidePanel/offscreen alanları gerçek işlevsellik sunar.
 *  - webRequest yalnızca GÖZLEM (onBeforeRequest/onCompleted) sağlar;
 *    engelleme Electron oturumunun tek dinleyici kuralı nedeniyle
 *    declarativeNetRequest tarafındadır.
 *  - declarativeNetRequest kural CRUD'u ve isRegexSupported gerçektir;
 *    kural uygulaması `applyRules` ile etkin oturuma bağlanır.
 */

const { app, BrowserWindow } = require('electron')

const STORAGE_KEY = 'chromeStorage'

function createChromeApi(ctx) {
  const sessionStorage = new Map()
  const actionState = new Map()
  const menus = new Map()
  const sidePanels = new Map()
  const offscreenDocs = new Map()
  const webRequestSubs = new Map()
  const dnrRules = { session: new Map(), dynamic: new Map() }
  const dnrListeners = new WeakMap()

  const windowFor = (event) => {
    try {
      return ctx.windowForWebContents(event.sender)
    } catch {
      return null
    }
  }

  const anyWindow = (event) => windowFor(event) || [...ctx.windows].find((w) => !w.destroyed) || null

  const allTabs = () => {
    const rows = []
    for (const win of ctx.windows) {
      if (win.destroyed) continue
      for (const tab of win.tabs.values()) rows.push({ win, tab })
    }
    return rows
  }

  const findTab = (tabId) => {
    const id = Number(tabId)
    if (!Number.isFinite(id)) return null
    for (const win of ctx.windows) {
      const tab = win.tabs.get(id)
      if (tab) return { win, tab }
    }
    return null
  }

  const requireTab = (tabId) => {
    const found = findTab(tabId)
    if (!found) throw new Error(`Sekme bulunamadı: ${tabId}`)
    return found
  }

  /* Uyuyan (uykuya alınmış) sekmede canlı WebContents gereken senkron
     çağrılar önce sekmeyi uyandırır. */
  const liveTab = (found) => {
    if (found && found.tab && found.tab.sleeping && typeof found.win.wakeTab === 'function') {
      found.win.wakeTab(found.tab)
    }
    return found
  }

  /* Uyanan sayfanın yüklenmesini bekler; yükleme 15 sn içinde bitmezse
     beklemeye devam etmek işlemi kilitlemesin diye sonlanır. */
  const waitForLoad = (wc) => new Promise((resolve) => {
    if (!wc || wc.isDestroyed()) {
      resolve()
      return
    }
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(idle)
      wc.removeListener('did-finish-load', finish)
      wc.removeListener('did-fail-load', finish)
      resolve()
    }
    const timer = setTimeout(finish, 15000)
    const idle = setTimeout(() => {
      if (!settled && !wc.isLoading()) finish()
    }, 300)
    wc.on('did-finish-load', finish)
    wc.on('did-fail-load', finish)
  })

  /* Enjeksiyon gibi sayfa belgesi gerektiren async işlemler uykudaki
     sekmeyi uyandırır, sayfa yüklenir ve ancak ondan sonra çalışır. */
  const withLiveTab = async (found, fn) => {
    const { win, tab } = found
    let wc = tab && tab.wc
    if (!wc || wc.isDestroyed()) {
      if (!tab || typeof win.wakeTab !== 'function') throw new Error('Sekme bulunamadı')
      wc = win.wakeTab(tab)
      if (!wc) throw new Error('Sekme uyanamadı')
      await waitForLoad(wc)
    }
    if (!wc || wc.isDestroyed()) throw new Error('Sekme yok edildi')
    return fn(wc)
  }

  const tabInfo = (win, tab) => {
    const index = [...win.tabs.keys()].indexOf(tab.id)
    return {
      id: tab.id,
      index,
      windowId: win.base.id,
      active: tab.id === win.activeId,
      highlighted: tab.id === win.activeId,
      url: tab.url || '',
      title: tab.title || '',
      favIconUrl: tab.favicon || '',
      status: tab.loading ? 'loading' : 'complete',
      pinned: !!tab.pinned,
      audible: !!tab.audible,
      mutedInfo: { muted: !!tab.muted },
      groupId: tab.groupId == null ? -1 : tab.groupId,
      incognito: !!win.incognito,
      discarded: !!tab.sleeping
    }
  }

  const matchesFilter = (info, win, filter, event) => {
    if (!filter || typeof filter !== 'object') return true
    if (filter.active != null && info.active !== !!filter.active) return false
    if (filter.pinned != null && info.pinned !== !!filter.pinned) return false
    if (filter.index != null && info.index !== Number(filter.index)) return false
    if (filter.windowId != null && info.windowId !== Number(filter.windowId)) return false
    if (filter.status && info.status !== filter.status) return false
    if (filter.currentWindow || filter.lastFocusedWindow) {
      const target = windowFor(event)
      if (!target || target !== win) return false
    }
    if (filter.url != null && !matchPattern(String(filter.url), info.url)) return false
    if (filter.title != null && !matchPattern(String(filter.title), info.title)) return false
    return true
  }

  const matchPattern = (pattern, value) => {
    if (pattern === '' || pattern === '<all_urls>') return true
    try {
      if (pattern.startsWith('/') && pattern.lastIndexOf('/') > 0) {
        const end = pattern.lastIndexOf('/')
        return new RegExp(pattern.slice(1, end), pattern.slice(end + 1)).test(value)
      }
    } catch {
      return false
    }
    return String(value).includes(pattern)
  }

  /* ------------------------------- tabs ------------------------------- */

  const tabs = {
    query(event, filter) {
      const rows = []
      for (const win of ctx.windows) {
        if (win.destroyed) continue
        for (const tab of win.tabs.values()) {
          const info = tabInfo(win, tab)
          if (matchesFilter(info, win, filter, event)) rows.push(info)
        }
      }
      return rows
    },
    get(event, tabId) {
      const { win, tab } = requireTab(tabId)
      return tabInfo(win, tab)
    },
    create(event, props) {
      const win = anyWindow(event)
      if (!win) throw new Error('Pencere yok')
      const p = props && typeof props === 'object' ? props : {}
      const tab = win.createTab(p.url || undefined, {
        index: p.index,
        pinned: !!p.pinned,
        background: p.active === false
      })
      if (!tab) throw new Error('Sekme oluşturulamadı')
      return tabInfo(win, tab)
    },
    update(event, tabId, props) {
      const { win, tab } = requireTab(tabId)
      const p = props && typeof props === 'object' ? props : {}
      /* `loadURL` uyuyan sekmeyi adresi yüklemek için uyandırır; ses ise
         yalnızca kayıtta tutulur ve uyanınca uygulanır. */
      if (typeof p.url === 'string' && p.url) win.loadURL(tab, p.url)
      if (p.active === true) win.selectTab(tab.id)
      if (p.pinned != null) tab.pinned = !!p.pinned
      if (p.muted != null) {
        tab.muted = !!p.muted
        try { if (tab.wc) tab.wc.setAudioMuted(!!p.muted) } catch { /* yoksay */ }
      }
      win.pushState(true)
      return tabInfo(win, tab)
    },
    remove(event, tabIds) {
      const ids = Array.isArray(tabIds) ? tabIds : [tabIds]
      for (const id of ids) {
        const found = findTab(id)
        if (found) found.win.closeTab(found.tab.id)
      }
      return true
    },
    reload(event, tabId) {
      const found = requireTab(tabId)
      const { tab, win } = found
      /* Uyuyan sekme kayıtlı adresiyle uyanır; ikinci kez yükleme yapılmaz. */
      if (tab.sleeping) {
        if (typeof win.wakeTab !== 'function' || !win.wakeTab(tab)) throw new Error('Sekme yenilenemedi')
        return true
      }
      try { tab.wc.reload() } catch { throw new Error('Sekme yenilenemedi') }
      return true
    },
    discard(event, tabId) {
      const { win, tab } = requireTab(tabId)
      if (tab.sleeping) return tabInfo(win, tab)
      if (typeof win.sleepTab !== 'function' || !win.sleepTab(tab)) return null
      return tabInfo(win, tab)
    },
    duplicate(event, tabId) {
      const { win, tab } = requireTab(tabId)
      const index = [...win.tabs.keys()].indexOf(tab.id) + 1
      const copy = win.createTab(tab.url || undefined, { index, background: true })
      return copy ? tabInfo(win, copy) : null
    }
  }

  /* ------------------------------ storage ----------------------------- */

  const readLocal = () => {
    try {
      const data = ctx.store.get(STORAGE_KEY, {})
      return data && typeof data === 'object' ? data : {}
    } catch {
      return {}
    }
  }

  const storageArea = (area) => ({
    get: (keys) => storageGet(area, keys),
    set: (items) => storageSet(area, items),
    remove: (keys) => storageRemove(area, keys),
    clear: () => storageClear(area)
  })

  const readArea = (area) => {
    if (area === 'session') return sessionStorage.get('session') || {}
    return readLocal()
  }

  const writeArea = (area, value) => {
    if (area === 'session') {
      sessionStorage.set('session', value)
      return
    }
    ctx.store.set(STORAGE_KEY, value)
  }

  function storageGet(area, keys) {
    const data = readArea(area || 'local')
    if (keys == null) return { ...data }
    if (typeof keys === 'string') return { [keys]: data[keys] }
    if (Array.isArray(keys)) {
      const out = {}
      for (const key of keys) if (key in data) out[key] = data[key]
      return out
    }
    if (typeof keys === 'object') {
      const out = {}
      for (const [key, fallback] of Object.entries(keys)) out[key] = key in data ? data[key] : fallback
      return out
    }
    return {}
  }

  function storageSet(area, items) {
    if (!items || typeof items !== 'object') throw new Error('storage.set nesne bekler')
    const data = { ...readArea(area || 'local') }
    for (const [key, value] of Object.entries(items)) {
      if (value === undefined) delete data[key]
      else data[key] = value
    }
    writeArea(area || 'local', data)
    return true
  }

  function storageRemove(area, keys) {
    const list = Array.isArray(keys) ? keys : [keys]
    const data = { ...readArea(area || 'local') }
    for (const key of list) delete data[key]
    writeArea(area || 'local', data)
    return true
  }

  function storageClear(area) {
    writeArea(area || 'local', {})
    return true
  }

  /* ------------------------------ runtime ----------------------------- */

  const runtime = {
    id: () => 'nexora',
    getManifest: () => ({
      manifest_version: 3,
      name: 'Nexora',
      version: app.getVersion(),
      description: 'Nexora tarayıcı köprüsü'
    }),
    getURL: (event, path) => {
      const clean = String(path == null ? '' : path).replace(/^\/+/, '')
      return 'nexora://' + clean
    },
    getPlatformInfo: () => ({
      os: process.platform === 'win32' ? 'win' : process.platform,
      arch: process.arch,
      nacl_arch: process.arch
    }),
    lastError: () => null
  }

  /* ------------------------------- action ----------------------------- */

  const actionFor = (event) => {
    const key = event.sender.id
    if (!actionState.has(key)) actionState.set(key, { badgeText: '', badgeColor: '#000000', title: '', icon: '' })
    return actionState.get(key)
  }

  const action = {
    setBadgeText(event, details) {
      actionFor(event).badgeText = String((details && details.text) || '')
      return true
    },
    setBadgeBackgroundColor(event, details) {
      actionFor(event).badgeColor = String((details && details.color) || '#000000')
      return true
    },
    setTitle(event, details) {
      actionFor(event).title = String((details && details.title) || '')
      return true
    },
    setIcon(event, details) {
      actionFor(event).icon = String((details && details.path) || '')
      return true
    },
    getState(event) {
      return { ...actionFor(event) }
    }
  }

  /* ---------------------------- contextMenus -------------------------- */

  let menuSeq = 0
  const contextMenus = {
    create(event, props) {
      const id = props && props.id != null ? String(props.id) : `menu_${++menuSeq}`
      menus.set(id, { ...(props || {}), id })
      return id
    },
    update(event, id, props) {
      const key = String(id)
      if (!menus.has(key)) throw new Error(`Menü bulunamadı: ${key}`)
      menus.set(key, { ...menus.get(key), ...(props || {}), id: key })
      return true
    },
    remove(event, id) {
      menus.delete(String(id))
      return true
    },
    removeAll() {
      menus.clear()
      return true
    },
    list() {
      return [...menus.values()]
    }
  }

  /* ----------------------------- scripting ---------------------------- */

  const scripting = {
    async executeScript(event, injection) {
      const target = (injection && injection.target) || {}
      const found = requireTab(target.tabId)
      const code = injection && typeof injection.code === 'string' ? injection.code : ''
      if (!code) throw new Error('executeScript için code gerekli')
      const result = await withLiveTab(found, (wc) => wc.executeJavaScript(code, true))
      return [{ frameId: 0, result }]
    },
    async insertCSS(event, injection) {
      const target = (injection && injection.target) || {}
      const found = requireTab(target.tabId)
      const css = injection && typeof injection.css === 'string' ? injection.css : ''
      if (!css) throw new Error('insertCSS için css gerekli')
      const key = await withLiveTab(found, (wc) => wc.insertCSS(css))
      return { key }
    },
    async removeCSS(event, injection) {
      const target = (injection && injection.target) || {}
      const found = requireTab(target.tabId)
      if (injection && injection.cssKey) await withLiveTab(found, (wc) => wc.removeInsertedCSS(injection.cssKey))
      return true
    }
  }

  /* --------------------------- webNavigation -------------------------- */

  const frameInfo = (frame, parentFrameId) => {
    if (!frame) return null
    let url = ''
    try { url = frame.url || '' } catch { url = '' }
    let frameId = 0
    try { frameId = frame.routingId != null ? frame.routingId : 0 } catch { frameId = 0 }
    return { frameId, parentFrameId, url, documentId: String(frameId), errorOccurred: false }
  }

  const webNavigation = {
    getFrame(event, details) {
      const { tab } = liveTab(requireTab(details && details.tabId))
      if (details && details.frameId != null && Number(details.frameId) !== 0) return null
      if (!tab.wc) return null
      return frameInfo(tab.wc.mainFrame, -1)
    },
    getAllFrames(event, details) {
      const { tab } = liveTab(requireTab(details && details.tabId))
      const out = []
      if (!tab.wc) return out
      const walk = (frame, parent) => {
        const info = frameInfo(frame, parent)
        if (!info) return
        out.push(info)
        let children = []
        try { children = frame.framesInSubtree ? frame.framesInSubtree : frame.frames || [] } catch { children = [] }
        for (const child of children) if (child !== frame) walk(child, info.frameId)
      }
      try { walk(tab.wc.mainFrame, -1) } catch { /* yoksay */ }
      return out
    }
  }

  /* ----------------------------- webRequest --------------------------- */

  const ensureNetworkListener = (win) => {
    if (dnrListeners.has(win)) return
    const sess = win.session
    if (!sess || !sess.webRequest) return
    const emit = (channel, details) => {
      for (const wc of webRequestSubs.values()) {
        try { if (!wc.isDestroyed()) wc.send(channel, details) } catch { /* yoksay */ }
      }
    }
    try {
      /* onBeforeRequest reklam filtresi dinleyicisine aittir; burada yalnızca
         gözlem için onCompleted kullanılır, böylece reklam engelleme bozulmaz. */
      sess.webRequest.onCompleted((details) => {
        emit('chrome:web-request-completed', {
          requestId: String(details.id),
          url: details.url,
          statusCode: details.statusCode,
          timeStamp: Date.now()
        })
      })
    } catch { /* yoksay */ }
    dnrListeners.set(win, true)
  }

  /* DNR kurallarını mevcut reklam filtresi dinleyicisine bağlar. */
  const installDnrChecker = () => {
    if (ctx.adblock && typeof ctx.adblock.setDynamicChecker === 'function') {
      ctx.adblock.setDynamicChecker((url) => matchDnr(url))
    }
  }

  const webRequest = {
    addListener(event) {
      webRequestSubs.set(event.sender.id, event.sender)
      const win = anyWindow(event)
      if (win) ensureNetworkListener(win)
      return true
    },
    removeListener(event) {
      webRequestSubs.delete(event.sender.id)
      return true
    }
  }

  /* ----------------------------- permissions -------------------------- */

  const apiPermissionMap = {
    camera: 'camera',
    microphone: 'microphone',
    notifications: 'notifications',
    geolocation: 'geolocation'
  }

  const permissions = {
    getAll(event) {
      const rows = ctx.permissions && typeof ctx.permissions.list === 'function' ? ctx.permissions.list() : []
      const out = []
      for (const row of rows) {
        for (const [api, type] of Object.entries(apiPermissionMap)) {
          if (row[type] === 'allow') out.push(api)
        }
      }
      return { permissions: [...new Set(out)], origins: rows.map((row) => row.origin + '/*') }
    },
    contains(event, query) {
      const q = query || {}
      const rows = ctx.permissions && typeof ctx.permissions.list === 'function' ? ctx.permissions.list() : []
      const origins = Array.isArray(q.origins) ? q.origins : []
      const list = Array.isArray(q.permissions) ? q.permissions : []
      for (const origin of origins) {
        const base = String(origin).replace(/\/\*$/, '')
        if (!rows.some((row) => row.origin === base)) return false
      }
      for (const api of list) {
        const type = apiPermissionMap[api]
        if (!type) return false
        if (!rows.some((row) => row[type] === 'allow')) return false
      }
      return true
    },
    request(event, query) {
      const q = query || {}
      const origins = Array.isArray(q.origins) ? q.origins : []
      const list = Array.isArray(q.permissions) ? q.permissions : []
      for (const origin of origins) {
        for (const api of list) {
          const type = apiPermissionMap[api]
          if (type && ctx.permissions) ctx.permissions.set(origin, type, 'allow')
        }
      }
      return permissions.contains(event, query)
    },
    remove(event, query) {
      const q = query || {}
      const origins = Array.isArray(q.origins) ? q.origins : []
      const list = Array.isArray(q.permissions) ? q.permissions : []
      for (const origin of origins) {
        for (const api of list) {
          const type = apiPermissionMap[api]
          if (type && ctx.permissions) ctx.permissions.remove(origin, type)
        }
      }
      return true
    }
  }

  /* ------------------------------ sidePanel --------------------------- */

  const panelFor = (event) => {
    const win = anyWindow(event)
    const key = win ? win.base.id : 'global'
    if (!sidePanels.has(key)) sidePanels.set(key, { path: '', enabled: true, behavior: 'auto' })
    return { win, state: sidePanels.get(key) }
  }

  const sidePanel = {
    setOptions(event, options) {
      const { state } = panelFor(event)
      const o = options || {}
      if (typeof o.path === 'string') state.path = o.path
      if (o.enabled != null) state.enabled = !!o.enabled
      return true
    },
    getOptions(event) {
      return { ...panelFor(event).state }
    },
    setPanelBehavior(event, behavior) {
      const { state } = panelFor(event)
      if (behavior && typeof behavior.openPanelOnActionClick === 'boolean') {
        state.behavior = behavior.openPanelOnActionClick ? 'auto' : 'manual'
      }
      return true
    },
    open(event) {
      const { win } = panelFor(event)
      if (win && win.chromeWc && !win.chromeWc.isDestroyed()) {
        win.chromeWc.send('chrome:side-panel', { open: true })
      }
      return true
    },
    close(event) {
      const { win } = panelFor(event)
      if (win && win.chromeWc && !win.chromeWc.isDestroyed()) {
        win.chromeWc.send('chrome:side-panel', { open: false })
      }
      return true
    }
  }

  /* ------------------------------ offscreen --------------------------- */

  const offscreen = {
    createDocument(event, options) {
      const o = options || {}
      if (!Array.isArray(o.reasons) || !o.reasons.length) throw new Error('offscreen.createDocument için reasons gerekli')
      if (!o.url) throw new Error('offscreen.createDocument için url gerekli')
      if (offscreenDocs.size > 0) throw new Error('Zaten bir offscreen belgesi var')
      const win = new BrowserWindow({
        show: false,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          offscreen: true,
          backgroundThrottling: false
        }
      })
      win.loadURL(String(o.url)).catch(() => {})
      const id = 'offscreen-' + Date.now().toString(36)
      offscreenDocs.set(id, { win, reasons: o.reasons, justification: String(o.justification || '') })
      return id
    },
    closeDocument(event, id) {
      const doc = offscreenDocs.get(String(id))
      if (doc) {
        try { doc.win.destroy() } catch { /* yoksay */ }
        offscreenDocs.delete(String(id))
      }
      return true
    },
    hasDocument() {
      return offscreenDocs.size > 0
    },
    sendMessage(event, id, message) {
      const doc = offscreenDocs.get(String(id))
      if (!doc) throw new Error('Offscreen belgesi yok')
      try { doc.win.webContents.send('chrome:offscreen-message', message) } catch { /* yoksay */ }
      return true
    }
  }

  /* ------------------------ declarativeNetRequest --------------------- */

  const ruleMatches = (rule, url) => {
    try {
      const cond = rule.condition || {}
      if (Array.isArray(cond.urlFilter)) {
        if (!cond.urlFilter.some((part) => String(url).includes(part))) return false
      } else if (cond.urlFilter && !String(url).includes(String(cond.urlFilter))) {
        return false
      }
      if (cond.regexFilter) return new RegExp(cond.regexFilter, cond.isUrlFilterCaseSensitive === false ? 'i' : '').test(url)
      return true
    } catch {
      return false
    }
  }

  const matchDnr = (url) => {
    for (const rule of [...dnrRules.session.values(), ...dnrRules.dynamic.values()]) {
      if (!rule || rule.disabled) continue
      if (!ruleMatches(rule, url)) continue
      if (rule.action && rule.action.type === 'block') return true
      if (rule.action && rule.action.type === 'allow') return false
    }
    return false
  }

  const dnr = {
    updateSessionRules(event, options) {
      updateRules(dnrRules.session, options)
      installDnrChecker()
      const win = anyWindow(event)
      if (win) ensureNetworkListener(win)
      return true
    },
    getSessionRules() {
      return [...dnrRules.session.values()]
    },
    updateDynamicRules(event, options) {
      updateRules(dnrRules.dynamic, options)
      installDnrChecker()
      return true
    },
    getDynamicRules() {
      return [...dnrRules.dynamic.values()]
    },
    isRegexSupported(event, options) {
      const regex = options && options.regex ? String(options.regex) : ''
      try {
        new RegExp(regex)
        return { isSupported: true, reason: 'supported' }
      } catch {
        return { isSupported: false, reason: 'syntaxError' }
      }
    }
  }

  function updateRules(map, options) {
    const o = options || {}
    if (Array.isArray(o.removeRuleIds)) for (const id of o.removeRuleIds) map.delete(Number(id))
    if (Array.isArray(o.addRules)) {
      for (const rule of o.addRules) {
        if (!rule || rule.id == null) throw new Error('Kural id gerekli')
        map.set(Number(rule.id), { ...rule, id: Number(rule.id) })
      }
    }
  }

  /* ------------------------------ dispatch ---------------------------- */

  const areas = {
    tabs,
    storage: {
      get: (event, area, keys) => storageGet(area, keys),
      set: (event, area, items) => storageSet(area, items),
      remove: (event, area, keys) => storageRemove(area, keys),
      clear: (event, area) => storageClear(area)
    },
    runtime,
    action,
    contextMenus,
    scripting,
    webNavigation,
    webRequest,
    permissions,
    sidePanel,
    offscreen,
    declarativeNetRequest: dnr
  }

  function handle(area, event, message) {
    const table = areas[area]
    if (!table) throw new Error(`Bilinmeyen chrome alanı: ${area}`)
    const method = message && message.method
    const fn = table[method]
    if (typeof fn !== 'function') throw new Error(`chrome.${area}.${method} desteklenmiyor`)
    const args = Array.isArray(message.args) ? message.args : (message.args == null ? [] : [message.args])
    return fn(event, ...args)
  }

  return { handle, areas: Object.keys(areas), tabInfo, storageArea }
}

module.exports = { createChromeApi }
