'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { ipcMain, app, shell, dialog, session, nativeTheme } = require('electron')
const {
  isInternalURL, hostOf, prettyURL, buildSearchURL, normalizeInput, engineInfo,
  isExecutableFile, safeWebDAVURL
} = require('./util')
const { openWithStatus, applyOpenWith } = require('./file-assoc')
const { defaultBrowserStatus, applyDefaultBrowser, openDefaultBrowserSettings } = require('./default-browser')
const drm = require('./drm')
const { normalizeSkipped } = require('./import-skipped')
const updater = require('./updater')
const { isPrivateHost } = require('./http-safety')
const { categoryFor } = require('./downloads')
const { createChromeApi } = require('./chrome-api')
const bookmarkTree = require('./bookmarks')
const passwordTools = require('./password-tools')
const httpsFirst = require('./https-first')

function registerIpc(ctx) {
  const winFor = (event) => ctx.windowForWebContents(event.sender)

  const internal = (event) => {
    try {
      const frameUrl = event.senderFrame ? event.senderFrame.url : event.sender.getURL()
      const u = new URL(frameUrl)
      return u.protocol === 'nexora:' ? u.hostname : null
    } catch {
      return null
    }
  }

  const httpOrigin = (value) => {
    try {
      const u = new URL(String(value == null ? '' : value).trim())
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
      return u.origin
    } catch {
      return ''
    }
  }

  const senderOrigin = (event) => {
    try {
      const url = event.senderFrame ? event.senderFrame.url : event.sender.getURL()
      return httpOrigin(url)
    } catch {
      return ''
    }
  }

  const okOrThrow = (result, message) => {
    if (!result || result.ok === false) {
      const detail = result && result.error ? result.error : message
      throw new Error(detail)
    }
    return result
  }

  /* ------------------------- chrome.* köprüsü ------------------------ */
  const chromeApi = createChromeApi(ctx)
  ipcMain.handle('chrome:tabs', (e, message) => chromeApi.handle('tabs', e, message))
  ipcMain.handle('chrome:storage', (e, message) => chromeApi.handle('storage', e, message))
  ipcMain.handle('chrome:runtime', (e, message) => chromeApi.handle('runtime', e, message))
  ipcMain.handle('chrome:action', (e, message) => chromeApi.handle('action', e, message))
  ipcMain.handle('chrome:context-menus', (e, message) => chromeApi.handle('contextMenus', e, message))
  ipcMain.handle('chrome:scripting', (e, message) => chromeApi.handle('scripting', e, message))
  ipcMain.handle('chrome:web-navigation', (e, message) => chromeApi.handle('webNavigation', e, message))
  ipcMain.handle('chrome:web-request', (e, message) => chromeApi.handle('webRequest', e, message))
  ipcMain.handle('chrome:permissions', (e, message) => chromeApi.handle('permissions', e, message))
  ipcMain.handle('chrome:side-panel', (e, message) => chromeApi.handle('sidePanel', e, message))
  ipcMain.handle('chrome:offscreen', (e, message) => chromeApi.handle('offscreen', e, message))
  ipcMain.handle('chrome:dnr', (e, message) => chromeApi.handle('declarativeNetRequest', e, message))

  /* ----------------------------- chrome ----------------------------- */

  ipcMain.on('chrome:ready', (e) => {
    const win = winFor(e)
    if (win) win.pushState(true)
  })

  ipcMain.on('chrome:height', (e, height) => {
    const win = winFor(e)
    if (win && Number.isFinite(height)) {
      win.chromeHeight = Math.round(height)
      win.updateLayout()
    }
  })

  ipcMain.on('chrome:sidebar', (e, width) => {
    const win = winFor(e)
    if (win && Number.isFinite(width)) {
      win.sidebarWidth = Math.min(360, Math.max(0, Math.round(width)))
      win.updateLayout()
    }
  })

  ipcMain.on('chrome:tab-create', (e, arg) => {
    const win = winFor(e)
    if (!win) return
    if (typeof arg === 'object' && arg) win.createTab(arg.url || undefined, { index: arg.index })
    else win.createTab()
  })

  ipcMain.on('chrome:tab-close', (e, id) => {
    const win = winFor(e)
    if (win) win.closeTab(Number(id))
  })

  ipcMain.on('chrome:tab-select', (e, id) => {
    const win = winFor(e)
    if (win) win.selectTab(Number(id))
  })

  ipcMain.on('chrome:tab-reorder', (e, ids) => {
    const win = winFor(e)
    if (win) win.reorderTabs(ids)
  })

  ipcMain.on('chrome:tab-context', (e, arg) => {
    const win = winFor(e)
    if (win) win.showTabMenu(Number(arg.id), arg.rect)
  })

  ipcMain.on('chrome:tab-mute', (e, id) => {
    const win = winFor(e)
    if (win) win.toggleMute(Number(id))
  })

  ipcMain.on('chrome:group-create', (e, arg) => {
    const win = winFor(e)
    if (win) win.createGroup(arg && arg.tabId, arg || {})
  })

  ipcMain.on('chrome:group-assign', (e, arg) => {
    const win = winFor(e)
    if (win && arg) win.assignTabGroup(arg.tabId, arg.groupId)
  })

  ipcMain.on('chrome:group-update', (e, arg) => {
    const win = winFor(e)
    if (win && arg) win.updateGroup(arg.id, arg.patch || {})
  })

  ipcMain.on('chrome:group-remove', (e, arg) => {
    const win = winFor(e)
    if (win && arg) win.removeGroup(arg.id, !!arg.closeTabs)
  })

  ipcMain.on('chrome:group-menu', (e, arg) => {
    const win = winFor(e)
    if (win && arg) win.showGroupMenu(arg.id, arg.rect)
  })

  ipcMain.on('chrome:split-toggle', (e) => {
    const win = winFor(e)
    if (win) win.toggleSplit()
  })

  ipcMain.on('chrome:extensions-open', (e) => {
    const win = winFor(e)
    if (win) win.openInternal('extensions')
  })

  ipcMain.on('chrome:adblock-open', (e) => {
    const win = winFor(e)
    if (win) win.openInternal('adblock')
  })

  ipcMain.on('chrome:ai-open', (e) => {
    const win = winFor(e)
    if (win) win.openInternal('ai')
  })

  ipcMain.on('chrome:sync-open', (e) => {
    const win = winFor(e)
    if (win) win.openInternal('sync')
  })

  ipcMain.on('chrome:apps-open', (e) => {
    const win = winFor(e)
    if (win) win.openInternal('apps')
  })

  ipcMain.on('chrome:devtools-open', (e) => {
    const win = winFor(e)
    if (win) win.openInternal('devtools')
  })

  ipcMain.on('chrome:processes-open', (e) => {
    const win = winFor(e)
    if (win) win.openInternal('processes')
  })

  ipcMain.on('chrome:diagnostics-open', (e) => {
    const win = winFor(e)
    if (win) win.openInternal('diagnostics')
  })

  /* --------------------------- güncelleme --------------------------- */

  ipcMain.on('update:check', (e) => {
    const win = winFor(e)
    if (win && win.chromeWc && !win.chromeWc.isDestroyed()) {
      win.chromeWc.send('update-status', updater.getStatus())
    }
    updater.check(true)
  })

  ipcMain.on('update:download', () => updater.download())

  ipcMain.on('update:install', () => {
    if (!updater.install()) return
  })

  ipcMain.on('update:status', (e) => {
    const win = winFor(e)
    if (win && win.chromeWc && !win.chromeWc.isDestroyed()) {
      win.chromeWc.send('update-status', updater.getStatus())
    }
  })

  ipcMain.on('chrome:nav', (e, action) => {
    const win = winFor(e)
    if (!win) return
    switch (action) {
      case 'back': win.goBack(); break
      case 'forward': win.goForward(); break
      case 'reload': win.reload(); break
      case 'hard-reload': win.reload(true); break
      case 'stop': win.stop(); break
      case 'home': win.goHome(); break
    }
  })

  ipcMain.on('chrome:go', (e, input) => {
    const win = winFor(e)
    if (win) win.navigateActive(input)
  })

  ipcMain.on('chrome:focus-omnibox', (e) => {
    const win = winFor(e)
    if (win) win.focusOmnibox(false)
  })

  ipcMain.on('chrome:omnibox-query', (e, arg) => {
    const win = winFor(e)
    if (win) win.querySuggestions(arg.text, arg.rect)
  })

  ipcMain.on('chrome:omnibox-select', (e, index) => {
    const win = winFor(e)
    if (win) win.selectSuggestion(Number(index))
  })

  ipcMain.on('chrome:omnibox-accept', (e, arg) => {
    const win = winFor(e)
    if (!win) return
    if (arg && typeof arg.url === 'string' && arg.url) {
      win.hideSuggestions()
      win.navigateActive(arg.url)
    } else if (arg && Number.isInteger(arg.index)) {
      win.acceptSuggestion(arg.index)
    }
  })

  ipcMain.on('chrome:omnibox-hide', (e) => {
    const win = winFor(e)
    if (win) win.hideSuggestions()
  })

  ipcMain.on('chrome:bookmark-toggle', (e) => {
    const win = winFor(e)
    if (win) win.toggleBookmark()
  })

  ipcMain.on('chrome:bookmarks-open', (e) => {
    const win = winFor(e)
    if (win) win.openInternal('bookmarks')
  })

  ipcMain.on('chrome:history-open', (e) => {
    const win = winFor(e)
    if (win) win.openInternal('history')
  })

  ipcMain.on('chrome:downloads-open', (e) => {
    const win = winFor(e)
    if (win) win.openInternal('downloads')
  })

  ipcMain.on('chrome:archives-open', (e) => {
    const win = winFor(e)
    if (win) win.openInternal('archives')
  })

  ipcMain.on('chrome:archive-open', (e, filePath) => {
    const win = winFor(e)
    if (!win || typeof filePath !== 'string') return
    try {
      const info = ctx.archives.addRecent(filePath)
      win.openArchive(info.path)
    } catch (err) {
      win.toast('Arşiv açılamadı: ' + err.message)
    }
  })

  ipcMain.on('chrome:menu', (e, rect) => {
    const win = winFor(e)
    if (win) win.showMenu(rect)
  })

  ipcMain.on('chrome:window', (e, action) => {
    const win = winFor(e)
    if (!win) return
    if (action === 'minimize') win.base.minimize()
    else if (action === 'maximize') {
      if (win.base.isMaximized()) win.base.unmaximize()
      else win.base.maximize()
    } else if (action === 'close') win.base.close()
    else if (action === 'fullscreen') win.base.setFullScreen(!win.base.isFullScreen())
  })

  ipcMain.on('chrome:find', (e, arg) => {
    const win = winFor(e)
    if (!win) return
    const { action } = arg || {}
    if (action === 'open') win.openFind()
    else if (action === 'close') win.closeFind()
    else if (action === 'query') {
      win.findQuery = arg.text || ''
      win.find(arg.text || '', arg.forward !== false, false)
    } else if (action === 'next') {
      win.find(win.findQuery || arg.text || '', true, true)
    } else if (action === 'prev') {
      win.find(win.findQuery || arg.text || '', false, true)
    }
  })

  ipcMain.on('chrome:zoom', (e, dir) => {
    const win = winFor(e)
    if (win) win.zoom(dir === 'reset' ? 0 : Number(dir) || 0)
  })

  ipcMain.on('chrome:set-setting', (e, arg) => {
    const win = winFor(e)
    if (win && arg && typeof arg.key === 'string') win.setSetting(arg.key, arg.value)
  })

  ipcMain.on('chrome:settings-open', (e) => {
    const win = winFor(e)
    if (win) win.openInternal('settings')
  })

  const openPage = (host) => (event) => {
    const win = winFor(event)
    if (win) win.openInternal(host)
  }

  ipcMain.on('chrome:profiles-open', openPage('profiles'))
  ipcMain.on('chrome:import-open', openPage('import'))
  ipcMain.on('chrome:passwords-open', openPage('passwords'))
  ipcMain.on('chrome:permissions-open', openPage('permissions'))
  ipcMain.on('chrome:sessions-open', openPage('sessions'))
  ipcMain.on('chrome:translate-open', openPage('translate'))
  ipcMain.on('chrome:shortcuts-open', openPage('shortcuts'))

  ipcMain.on('chrome:reader-toggle', (e) => {
    const win = winFor(e)
    if (win && typeof win.toggleReader === 'function') win.toggleReader()
  })

  ipcMain.on('chrome:print-preview', (e) => {
    const win = winFor(e)
    if (win && typeof win.printPreview === 'function') win.printPreview()
  })

  ipcMain.on('chrome:workspace-save', (e) => {
    const win = winFor(e)
    if (win && typeof win.saveWorkspace === 'function') win.saveWorkspace()
  })

  ipcMain.on('chrome:session-open', (e, id) => {
    const win = winFor(e)
    if (win && typeof win.openSavedSession === 'function') win.openSavedSession(id)
  })

  ipcMain.on('chrome:tab-open-urls', (e, urls) => {
    const win = winFor(e)
    if (win && typeof win.openUrlsInTabs === 'function') win.openUrlsInTabs(urls)
  })

  ipcMain.on('chrome:extensions-install', (e) => {
    const win = winFor(e)
    if (win && typeof win.installExtension === 'function') win.installExtension()
  })

  ipcMain.on('chrome:extensions-updates', (e) => {
    const win = winFor(e)
    if (win && typeof win.checkExtensionUpdates === 'function') win.checkExtensionUpdates()
  })

  ipcMain.handle('chrome:extensions-runtime-manifest', async (event, id) => {
    const win = winFor(event)
    if (!win) return
    return win.getExtensionManifest(id)
  })

  ipcMain.handle('chrome:extensions-runtime-get-url', async (event, arg) => {
    const win = winFor(event)
    if (!win) return
    const options = arg || {}
    return win.getExtensionURL(options.id, options.path)
  })

  ipcMain.handle('chrome:extensions-runtime-theme', async (event, id) => {
    const win = winFor(event)
    if (!win) return
    return win.getExtensionTheme(id)
  })

  ipcMain.handle('chrome:extensions-runtime-background', async (event, id) => {
    const win = winFor(event)
    if (!win) return
    return win.getExtensionBackground(id)
  })

  ipcMain.on('chrome:pwa-updates', (e) => {
    const win = winFor(e)
    if (win && typeof win.checkPwaUpdates === 'function') win.checkPwaUpdates()
  })

  ipcMain.on('chrome:pwa-precache', (e) => {
    const win = winFor(e)
    if (win && typeof win.precachePwa === 'function') win.precachePwa()
  })

  ipcMain.on('chrome:pwa-install-url', async (e, url) => {
    const win = winFor(e)
    if (!win || !ctx.pwa || typeof ctx.pwa.install !== 'function') return
    try {
      const result = await ctx.pwa.install(url)
      if (result && result.ok) win.toast((result.name || 'Uygulama') + ' kuruldu')
      else win.toast('Uygulama kurulamadı: ' + ((result && result.error) || 'bilinmeyen hata'))
    } catch (err) {
      win.toast('Uygulama kurulamadı: ' + err.message)
    }
  })

  /* ---------------------------- internal ---------------------------- */

  const requireInternal = (event) => {
    if (!internal(event)) throw new Error('yetkisiz')
  }

  ipcMain.handle('internal:settings', (event) => {
    requireInternal(event)
    return ctx.store.get('settings')
  })

  ipcMain.handle('internal:set-setting', (event, arg) => {
    requireInternal(event)
    const win = winFor(event)
    if (win && arg) win.setSetting(arg.key, arg.value)
    return ctx.store.get('settings')
  })

  /* ------------------------- güvenli gezinme ------------------------ */

  ipcMain.handle('internal:safe-browsing:status', (event) => {
    requireInternal(event)
    return ctx.safeBrowsing.status()
  })

  ipcMain.handle('internal:safe-browsing:refresh', async (event) => {
    requireInternal(event)
    const result = await ctx.safeBrowsing.refresh()
    return result
  })

  ipcMain.handle('internal:safe-browsing:check', (event, url) => {
    requireInternal(event)
    return ctx.safeBrowsing.check(String(url == null ? '' : url))
  })

  ipcMain.handle('internal:safe-browsing:continue', (event, url) => {
    requireInternal(event)
    const win = winFor(event)
    const target = typeof url === 'string' ? url : url && url.url
    if (!win || !target) return false
    return win.continueBlocked(String(target))
  })

  /* --------------------------- HTTPS-First --------------------------- */

  ipcMain.handle('internal:https-first:list', (event) => {
    requireInternal(event)
    const win = winFor(event)
    const list = win ? win.getHttpsExceptions() : []
    return httpsFirst.describeExceptions(list, Date.now())
  })

  ipcMain.handle('internal:https-first:continue', (event, arg) => {
    requireInternal(event)
    const win = winFor(event)
    const target = typeof arg === 'string' ? arg : arg && arg.url
    const ttlDays = arg && typeof arg === 'object' ? arg.ttlDays : undefined
    if (!win || !target) return false
    return win.continueHttpWarning(String(target), ttlDays)
  })

  ipcMain.handle('internal:https-first:remove', (event, host) => {
    requireInternal(event)
    const win = winFor(event)
    if (!win) return []
    return httpsFirst.describeExceptions(win.removeHttpsException(String(host == null ? '' : host)), Date.now())
  })

  ipcMain.handle('internal:https-first:clear', (event) => {
    requireInternal(event)
    const win = winFor(event)
    if (!win) return []
    return httpsFirst.describeExceptions(win.clearHttpsExceptions(), Date.now())
  })

  /* ------------------------- bellek tasarrufu ------------------------ */

  ipcMain.handle('internal:memory-saver:status', (event) => {
    requireInternal(event)
    const win = winFor(event)
    return win ? win.memorySaverStatus() : null
  })

  ipcMain.handle('internal:memory-saver:sleep-all', (event) => {
    requireInternal(event)
    const win = winFor(event)
    if (!win) return null
    win.sleepAllEligible()
    return win.memorySaverStatus()
  })

  ipcMain.handle('internal:memory-saver:wake-all', (event) => {
    requireInternal(event)
    const win = winFor(event)
    if (!win) return null
    win.wakeAllSleeping()
    return win.memorySaverStatus()
  })

  ipcMain.handle('internal:memory-saver:reset-stats', (event) => {
    requireInternal(event)
    const win = winFor(event)
    if (!win) return null
    win.resetMemoryStats()
    return win.memorySaverStatus()
  })

  ipcMain.handle('internal:memory-saver:exceptions:list', (event) => {
    requireInternal(event)
    const win = winFor(event)
    return { exceptions: win ? win.memorySaverExceptions() : [] }
  })

  ipcMain.handle('internal:memory-saver:exceptions:add', (event, host) => {
    requireInternal(event)
    const win = winFor(event)
    if (!win) return { ok: false, reason: 'Pencere yok', exceptions: [] }
    return win.addMemorySaverException(host)
  })

  ipcMain.handle('internal:memory-saver:exceptions:remove', (event, host) => {
    requireInternal(event)
    const win = winFor(event)
    if (!win) return { ok: false, reason: 'Pencere yok', exceptions: [] }
    return win.removeMemorySaverException(host)
  })

  /* ----------------------- PDF görüntüleyici katmanı ------------------- */

  ipcMain.handle('internal:pdf:info', (event, filePath) => {
    requireInternal(event)
    if (!ctx.pdf) return { error: 'PDF görüntüleyici kullanılamıyor' }
    return ctx.pdf.open(filePath)
  })

  ipcMain.handle('internal:pdf:pick', async (event) => {
    requireInternal(event)
    const win = winFor(event)
    const { canceled, filePaths } = await dialog.showOpenDialog(win ? win.base : null, {
      title: 'PDF dosyası seç',
      properties: ['openFile'],
      filters: [{ name: 'PDF belgesi', extensions: ['pdf'] }]
    })
    if (canceled || !filePaths.length) return { canceled: true }
    return { canceled: false, path: path.resolve(filePaths[0]) }
  })

  ipcMain.handle('internal:pdf:save', (event, arg) => {
    requireInternal(event)
    if (!ctx.pdf) return { error: 'PDF görüntüleyici kullanılamıyor' }
    return ctx.pdf.save(arg && arg.id, arg && arg.record)
  })

  ipcMain.handle('internal:pdf:clear', (event, id) => {
    requireInternal(event)
    if (!ctx.pdf) return { error: 'PDF görüntüleyici kullanılamıyor' }
    return ctx.pdf.clear(id)
  })

  ipcMain.handle('internal:pdf:export', async (event, arg) => {
    requireInternal(event)
    if (!ctx.pdf) return { error: 'PDF görüntüleyici kullanılamıyor' }
    const exported = ctx.pdf.exportText(arg && arg.id, arg && arg.record)
    if (exported.error) return exported
    let defaultPath = exported.filename
    try {
      defaultPath = path.join(app.getPath('documents'), exported.filename)
    } catch {
      /* varsayılan ad yeterli */
    }
    try {
      const result = await dialog.showSaveDialog({
        title: 'PDF ek açıklamalarını dışa aktar',
        defaultPath,
        filters: [{ name: 'Nexora PDF kaydı', extensions: ['json'] }]
      })
      if (result.canceled || !result.filePath) return { cancelled: true }
      fs.writeFileSync(result.filePath, exported.content, 'utf8')
      return { ok: true, path: result.filePath, count: exported.count }
    } catch (err) {
      return { error: err.message || String(err) }
    }
  })

  /* --------------------------- ilk kurulum ---------------------------- */

  ipcMain.handle('internal:setup:status', (event) => {
    requireInternal(event)
    const settings = ctx.store.get('settings') || {}
    return {
      completed: ctx.store.get('setupCompleted', false) === true,
      setupHost: 'baslangic',
      telemetryEnabled: settings.telemetryEnabled === true,
      fileAssociations: settings.fileAssociations === true,
      syncEnabled: settings.syncEnabled === true,
      syncFolder: typeof settings.syncFolder === 'string' ? settings.syncFolder : ''
    }
  })

  /* Profil yolu yalnızca algılanan Chrome/Edge dizinlerinden kabul edilir;
     plan ve apply aynı doğrulamayı kullanır. */
  ipcMain.handle('internal:setup:plan', async (event, arg) => {
    requireInternal(event)
    const provider = arg && arg.provider === 'edge' ? 'edge' : 'chrome'
    return ctx.importer.inspectProfile(provider, arg && arg.profilePath)
  })

  ipcMain.handle('internal:setup:apply', async (event, arg) => {
    requireInternal(event)
    const input = arg && typeof arg === 'object' ? arg : {}
    const provider = input.provider === 'edge' ? 'edge' : 'chrome'
    const selection = input.selection && typeof input.selection === 'object' ? input.selection : {}
    const options = input.options && typeof input.options === 'object' ? input.options : {}
    const result = await ctx.importer.importFromProfile(provider, input.profilePath, selection)
    const warnings = Array.isArray(result.warnings) ? result.warnings.slice() : []
    const summary = {
      bookmarks: result.bookmarks ? result.bookmarks.added || 0 : 0,
      history: result.history ? result.history.added || 0 : 0,
      session: null,
      sessionOpened: false,
      permissions: 0,
      pwa: 0,
      telemetryEnabled: false,
      fileAssociations: null,
      sync: null
    }

    if (result.ok) {
      if (result.session && Array.isArray(result.session.tabs) && result.session.tabs.length) {
        const saved = ctx.sessions.import(JSON.stringify(result.session))
        if (saved.ok) {
          summary.session = {
            id: saved.id,
            tabs: result.session.tabs.length,
            windows: Math.max(1, (result.session.windows || []).length)
          }
          if (selection.openSession !== false) {
            const sessionWin = ctx.createWindow()
            if (sessionWin && typeof sessionWin.openSavedSession === 'function') {
              summary.sessionOpened = !!(await sessionWin.openSavedSession(saved.id))
            }
          }
        } else {
          warnings.push('Oturum kaydedilemedi: ' + (saved.error || 'bilinmeyen hata'))
        }
      }
      for (const entry of (result.permissions || []).slice(0, 500)) {
        if (ctx.permissions.set(entry.origin, entry.type, entry.value)) summary.permissions += 1
      }
      if ((result.pwa || []).length) {
        const apps = ctx.pwa.list()
        const ids = new Set(apps.map((app) => app && app.id))
        const origins = new Set()
        for (const app of apps) {
          try { origins.add(new URL(app.startUrl).origin) } catch { /* kayıt bozuk */ }
        }
        const now = Date.now()
        for (const app of result.pwa) {
          let origin = ''
          try { origin = new URL(app.startUrl).origin } catch { continue }
          if (ids.has(app.id) || origins.has(origin)) continue
          apps.push({ ...app, installedAt: now, updatedAt: now })
          ids.add(app.id)
          origins.add(origin)
          summary.pwa += 1
        }
        ctx.pwa.save(apps)
      }
    }

    const win = winFor(event)
    if (Object.prototype.hasOwnProperty.call(options, 'telemetryEnabled')) {
      const enabled = options.telemetryEnabled === true
      if (win) win.setSetting('telemetryEnabled', enabled)
      else if (ctx.telemetry) ctx.telemetry.configure({ telemetryEnabled: enabled })
      summary.telemetryEnabled = enabled
    }
    if (Object.prototype.hasOwnProperty.call(options, 'fileAssociations')) {
      const enabled = options.fileAssociations === true
      if (win) win.setSetting('fileAssociations', enabled)
      else {
        const settings = ctx.store.get('settings') || {}
        ctx.store.set('settings', { ...settings, fileAssociations: enabled })
      }
      summary.fileAssociations = applyOpenWith(enabled)
    }
    const folder = typeof options.syncFolder === 'string' ? options.syncFolder.trim() : ''
    if (folder) {
      let isFolder = false
      try { isFolder = fs.existsSync(folder) && fs.statSync(folder).isDirectory() } catch { /* yol yok */ }
      if (!isFolder) warnings.push('Senkron klasörü bulunamadı: ' + folder.slice(0, 120))
      else {
        const state = ctx.sync.configure({
          syncEnabled: true,
          syncProvider: 'folder',
          syncFolder: folder
        })
        summary.sync = { folder, enabled: !state || state.enabled !== false }
      }
    }

    ctx.store.set('setupCompleted', true)
    ctx.refreshChrome()
    return {
      ok: result.ok !== false,
      completed: true,
      summary,
      warnings,
      skipped: normalizeSkipped(result.skipped).result(),
      error: result.error || null
    }
  })

  ipcMain.handle('internal:setup:skip', (event) => {
    requireInternal(event)
    ctx.store.set('setupCompleted', true)
    return { ok: true, completed: true }
  })

  /* --------------------- dosya ilişkilendirme onayı ------------------- */

  ipcMain.handle('internal:file-assoc:status', (event) => {
    requireInternal(event)
    return openWithStatus()
  })

  ipcMain.handle('internal:file-assoc:set', (event, enabled) => {
    requireInternal(event)
    const value = !!enabled
    const win = winFor(event)
    if (win) win.setSetting('fileAssociations', value)
    return applyOpenWith(value)
  })

  /* --------------------- varsayilan tarayici kaydi -------------------- */

  ipcMain.handle('internal:default-browser:status', (event) => {
    requireInternal(event)
    return defaultBrowserStatus()
  })

  ipcMain.handle('internal:default-browser:set', (event, enabled) => {
    requireInternal(event)
    const value = !!enabled
    const win = winFor(event)
    if (win) win.setSetting('defaultBrowser', value)
    else {
      const settings = ctx.store.get('settings') || {}
      ctx.store.set('settings', { ...settings, defaultBrowser: value })
    }
    const result = applyDefaultBrowser(value)
    /* Kayitlar yazildiktan sonra son adim (UserChoice) icin Ayarlar acilir. */
    if (value && result && result.applied) openDefaultBrowserSettings()
    return result
  })

  ipcMain.handle('internal:default-browser:open-settings', (event) => {
    requireInternal(event)
    return openDefaultBrowserSettings()
  })

  /* ----------------------- tanılama ve telemetri ---------------------- */

  ipcMain.handle('internal:telemetry:status', (event) => {
    requireInternal(event)
    return ctx.telemetry.status()
  })

  ipcMain.handle('internal:telemetry:logs', (event, limit) => {
    requireInternal(event)
    return ctx.telemetry.logs(limit)
  })

  ipcMain.handle('internal:telemetry:reports', (event) => {
    requireInternal(event)
    return ctx.telemetry.reports()
  })

  ipcMain.handle('internal:telemetry:send', async (event) => {
    requireInternal(event)
    return ctx.telemetry.flushQueue()
  })

  ipcMain.handle('internal:telemetry:clear-logs', (event) => {
    requireInternal(event)
    return ctx.telemetry.clearLogs()
  })

  ipcMain.handle('internal:telemetry:clear-reports', (event) => {
    requireInternal(event)
    return ctx.telemetry.clearReports()
  })

  /* ----------------------------- profiller --------------------------- */

  ipcMain.handle('internal:profiles:list', (event) => {
    requireInternal(event)
    return ctx.profiles.list()
  })

  ipcMain.handle('internal:profiles:current', (event) => {
    requireInternal(event)
    return ctx.profiles.current()
  })

  ipcMain.handle('internal:profiles:create', (event, name) => {
    requireInternal(event)
    return okOrThrow(ctx.profiles.create(name), 'Profil oluşturulamadı')
  })

  ipcMain.handle('internal:profiles:rename', (event, arg) => {
    requireInternal(event)
    return okOrThrow(ctx.profiles.rename(arg && arg.id, arg && arg.name), 'Profil yeniden adlandırılamadı')
  })

  ipcMain.handle('internal:profiles:remove', (event, id) => {
    requireInternal(event)
    return okOrThrow(ctx.profiles.remove(id), 'Profil kaldırılamadı')
  })

  ipcMain.handle('internal:profiles:activate', (event, id) => {
    requireInternal(event)
    const result = okOrThrow(ctx.profiles.setActive(id), 'Profil etkinleştirilemedi')
    setTimeout(() => {
      try { ctx.store.flush() } catch { /* yoksay */ }
      app.relaunch()
      app.exit(0)
    }, 350)
    return { ok: true, restart: !!result.restart, profile: result.profile }
  })

  /* --------------------------- içe aktarma --------------------------- */

  const providerOf = (value) => (value === 'edge' ? 'edge' : 'chrome')

  ipcMain.handle('internal:import:detect', async (event, provider) => {
    requireInternal(event)
    return ctx.importer.detectProfiles(providerOf(provider))
  })

  ipcMain.handle('internal:import:bookmarks', (event, provider) => {
    requireInternal(event)
    return ctx.importer.pickAndImportBookmarks(providerOf(provider))
  })

  ipcMain.handle('internal:import:history', (event, provider) => {
    requireInternal(event)
    return ctx.importer.pickAndImportHistory(providerOf(provider))
  })

  ipcMain.handle('internal:import:sessions', (event, provider) => {
    requireInternal(event)
    return ctx.importer.pickAndImportSessions(providerOf(provider))
  })

  ipcMain.handle('internal:import:apply-sessions', (event, arg) => {
    requireInternal(event)
    const payload = arg && !Array.isArray(arg) && typeof arg === 'object' ? arg : { urls: arg }
    const skipped = normalizeSkipped(payload.skipped)
    const list = Array.isArray(ctx.store.get('bookmarks', [])) ? ctx.store.get('bookmarks', []) : []
    const seen = new Set()
    for (const item of list) {
      const url = httpOrigin(item && item.url) ? String(item.url) : ''
      if (url) seen.add(url)
    }
    const urls = Array.isArray(payload.urls) ? payload.urls : []
    let added = 0
    for (let index = 0; index < urls.length; index += 1) {
      const value = urls[index]
      const url = typeof value === 'string' ? value.trim() : value && typeof value.url === 'string' ? value.url.trim() : ''
      if (!httpOrigin(url)) {
        skipped.add('protocol', url || value)
        continue
      }
      if (seen.has(url)) {
        skipped.add('duplicate', url)
        continue
      }
      if (added >= 1000) {
        skipped.add('cap', url)
        continue
      }
      seen.add(url)
      let title = ''
      try { title = hostOf(url) || new URL(url).hostname } catch { title = '' }
      list.push({ id: crypto.randomUUID(), url, title: title || url, time: Date.now() })
      added++
    }
    ctx.store.set('bookmarks', list.slice(-5000))
    ctx.refreshChrome()
    return { ok: true, added, skipped: skipped.result(), error: null }
  })

  ipcMain.handle('internal:import:apply-session', async (event, arg) => {
    requireInternal(event)
    const record = arg && arg.session
    if (!record || typeof record !== 'object' || !Array.isArray(record.tabs)) {
      return { ok: false, error: 'Geçersiz oturum verisi' }
    }
    const saved = ctx.sessions.import(JSON.stringify(record))
    if (!saved.ok) return { ok: false, error: saved.error || 'Oturum kaydedilemedi' }
    let opened = false
    if (arg.open) {
      const win = winFor(event)
      if (win && typeof win.openSavedSession === 'function') opened = !!(await win.openSavedSession(saved.id))
    }
    ctx.refreshChrome()
    return { ok: true, id: saved.id, opened, skipped: normalizeSkipped(arg && arg.skipped).result(), error: null }
  })

  /* ----------------------------- şifreler ---------------------------- */

  ipcMain.handle('internal:passwords:available', (event) => {
    requireInternal(event)
    return ctx.passwords.available()
  })

  ipcMain.handle('internal:passwords:generate', (event, options) => {
    requireInternal(event)
    return passwordTools.generatePassword(options || {})
  })

  ipcMain.handle('internal:passwords:strength', (event, password) => {
    requireInternal(event)
    return passwordTools.estimateStrength(password)
  })

  ipcMain.handle('internal:passwords:check-breach', async (event, input) => {
    requireInternal(event)
    const source = input && typeof input === 'object' ? input : {}
    let password = typeof source.password === 'string' ? source.password : ''
    if (!password && source.id) {
      const entry = ctx.passwords.peek(source.id)
      if (!entry) return { ok: false, count: 0, error: 'Parola bulunamadı' }
      password = entry.password
    }
    if (!password) return { ok: false, count: 0, error: 'Parola gerekli' }
    return passwordTools.checkPasswordBreach(password)
  })

  ipcMain.handle('internal:passwords:list', (event) => {
    requireInternal(event)
    return ctx.passwords.list()
  })

  ipcMain.handle('internal:passwords:find', (event, origin) => {
    requireInternal(event)
    return ctx.passwords.find(origin)
  })

  ipcMain.handle('internal:passwords:reveal', (event, id) => {
    requireInternal(event)
    return ctx.passwords.reveal(id)
  })

  ipcMain.handle('internal:passwords:save', (event, entry) => {
    requireInternal(event)
    return ctx.passwords.save(entry || {})
  })

  ipcMain.handle('internal:passwords:remove', (event, id) => {
    requireInternal(event)
    return ctx.passwords.remove(id)
  })

  ipcMain.handle('internal:passwords:clear', (event) => {
    requireInternal(event)
    return ctx.passwords.clear()
  })

  /* -------------------------- site izinleri -------------------------- */

  ipcMain.handle('internal:permissions:list', (event) => {
    requireInternal(event)
    return ctx.permissions.list()
  })

  ipcMain.handle('internal:permissions:set', (event, arg) => {
    requireInternal(event)
    return ctx.permissions.set(arg && arg.origin, arg && arg.type, arg && arg.value)
  })

  ipcMain.handle('internal:permissions:remove', (event, arg) => {
    requireInternal(event)
    return ctx.permissions.remove(arg && arg.origin, arg && arg.type)
  })

  ipcMain.handle('internal:permissions:clear', (event) => {
    requireInternal(event)
    return ctx.permissions.clear()
  })

  /* ----------------------- oturumlar / çalışma alanı ------------------ */

  ipcMain.handle('internal:sessions:list', (event) => {
    requireInternal(event)
    return ctx.sessions.list()
  })

  ipcMain.handle('internal:sessions:save', (event, name) => {
    requireInternal(event)
    const win = winFor(event)
    if (!win) return null
    return ctx.sessions.save(
      typeof name === 'string' && name.trim() ? name.trim() : 'Oturum',
      { tabs: win.sessionTabsPayload(), groups: win.sessionGroupsPayload() },
      { workspace: false }
    )
  })

  ipcMain.handle('internal:sessions:open', async (event, id) => {
    requireInternal(event)
    const win = winFor(event)
    if (!win || typeof win.openSavedSession !== 'function') throw new Error('Pencere bulunamadı')
    const ok = await win.openSavedSession(id)
    if (!ok) throw new Error('Oturum açılamadı')
    return ok
  })

  ipcMain.handle('internal:sessions:rename', (event, arg) => {
    requireInternal(event)
    return ctx.sessions.rename(arg && arg.id, arg && arg.name)
  })

  ipcMain.handle('internal:sessions:remove', (event, id) => {
    requireInternal(event)
    return ctx.sessions.remove(id)
  })

  ipcMain.handle('internal:sessions:export', (event, id) => {
    requireInternal(event)
    const text = ctx.sessions.export(id)
    return text
      ? { ok: true, text, error: null }
      : { ok: false, text: '', error: 'Oturum bulunamadı' }
  })

  ipcMain.handle('internal:sessions:import', (event, text) => {
    requireInternal(event)
    return ctx.sessions.import(text)
  })

  /* ------------------------------- çeviri ---------------------------- */

  ipcMain.handle('internal:translate:languages', (event) => {
    requireInternal(event)
    return ctx.translator.languages()
  })

  ipcMain.handle('internal:translate:detect', (event, text) => {
    requireInternal(event)
    return ctx.translator.detect(text)
  })

  ipcMain.handle('internal:translate:translate', async (event, arg) => {
    requireInternal(event)
    return ctx.translator.translate(arg && arg.text, arg && arg.target)
  })

  ipcMain.handle('internal:history:list', (event, query) => {
    requireInternal(event)
    const list = ctx.store.get('history', [])
    const q = String(query || '').trim().toLowerCase()
    const filtered = q
      ? list.filter((h) => (h.title || '').toLowerCase().includes(q) || h.url.toLowerCase().includes(q))
      : list
    return filtered.slice(0, 800)
  })

  ipcMain.handle('internal:history:remove', (event, id) => {
    requireInternal(event)
    const list = ctx.store.get('history', []).filter((h) => h.id !== id)
    ctx.store.set('history', list)
    ctx.refreshChrome()
    return true
  })

  ipcMain.handle('internal:history:remove-url', (event, url) => {
    requireInternal(event)
    const list = ctx.store.get('history', []).filter((h) => h.url !== url)
    ctx.store.set('history', list)
    ctx.refreshChrome()
    return true
  })

  ipcMain.handle('internal:history:clear', (event) => {
    requireInternal(event)
    ctx.store.set('history', [])
    ctx.refreshChrome()
    return true
  })

  ipcMain.handle('internal:bookmarks:list', (event) => {
    requireInternal(event)
    return ctx.store.get('bookmarks', [])
  })

  ipcMain.handle('internal:bookmarks:add', (event, arg) => {
    requireInternal(event)
    const list = ctx.store.get('bookmarks', [])
    const source = arg && typeof arg === 'object' ? arg : {}
    const url = String(source.url ? source.url : '')
    if (!url) return list
    if (list.some((b) => b.url === url)) return list
    const folders = bookmarkTree.sanitizeFolders(ctx.store.get('bookmarkFolders', []))
    const folderId = bookmarkTree.folderById(folders, source.folderId) ? String(source.folderId) : null
    const title = typeof source.title === 'string' && source.title.trim() ? source.title.trim() : prettyURL(url)
    list.unshift({ id: crypto.randomUUID(), url, title, time: Date.now(), folderId })
    ctx.store.set('bookmarks', list)
    ctx.refreshChrome()
    return list
  })

  ipcMain.handle('internal:bookmarks:update', (event, arg) => {
    requireInternal(event)
    const list = ctx.store.get('bookmarks', [])
    const source = arg && typeof arg === 'object' ? arg : {}
    const item = list.find((b) => b.id === source.id)
    if (item && typeof source.title === 'string') item.title = source.title
    if (item && Object.prototype.hasOwnProperty.call(source, 'folderId')) {
      const folders = bookmarkTree.sanitizeFolders(ctx.store.get('bookmarkFolders', []))
      item.folderId = bookmarkTree.folderById(folders, source.folderId) ? String(source.folderId) : null
    }
    ctx.store.set('bookmarks', list)
    ctx.refreshChrome()
    return list
  })

  ipcMain.handle('internal:bookmarks:move', (event, arg) => {
    requireInternal(event)
    const folders = bookmarkTree.sanitizeFolders(ctx.store.get('bookmarkFolders', []))
    const result = bookmarkTree.moveBookmark(
      ctx.store.get('bookmarks', []),
      arg && arg.id,
      arg && arg.folderId,
      folders
    )
    if (result.ok) {
      ctx.store.set('bookmarks', result.bookmarks)
      ctx.refreshChrome()
    }
    return { ok: result.ok, bookmarks: result.bookmarks, error: result.error || null }
  })

  ipcMain.handle('internal:bookmarks:remove', (event, id) => {
    requireInternal(event)
    const list = ctx.store.get('bookmarks', []).filter((b) => b.id !== id)
    ctx.store.set('bookmarks', list)
    ctx.refreshChrome()
    return list
  })

  ipcMain.handle('internal:bookmarks:import', async (event) => {
    requireInternal(event)
    if (!ctx.importer) return { ok: false, error: 'İçe aktarma kullanılamıyor' }
    return ctx.importer.pickAndImportBookmarks('chrome')
  })

  ipcMain.handle('internal:bookmark-folders:list', (event) => {
    requireInternal(event)
    return bookmarkTree.sanitizeFolders(ctx.store.get('bookmarkFolders', []))
  })

  ipcMain.handle('internal:bookmark-folders:add', (event, arg) => {
    requireInternal(event)
    const result = bookmarkTree.createFolder(ctx.store.get('bookmarkFolders', []), arg)
    if (result.ok) {
      ctx.store.set('bookmarkFolders', result.folders)
      ctx.refreshChrome()
    }
    return { ok: result.ok, folders: result.folders, folder: result.folder || null, error: result.error || null }
  })

  ipcMain.handle('internal:bookmark-folders:update', (event, arg) => {
    requireInternal(event)
    const result = bookmarkTree.updateFolder(ctx.store.get('bookmarkFolders', []), arg)
    if (result.ok) {
      ctx.store.set('bookmarkFolders', result.folders)
      ctx.refreshChrome()
    }
    return { ok: result.ok, folders: result.folders, folder: result.folder || null, error: result.error || null }
  })

  ipcMain.handle('internal:bookmark-folders:remove', (event, id) => {
    requireInternal(event)
    const result = bookmarkTree.removeFolder(
      ctx.store.get('bookmarkFolders', []),
      ctx.store.get('bookmarks', []),
      id
    )
    if (result.ok) {
      ctx.store.set('bookmarkFolders', result.folders)
      ctx.store.set('bookmarks', result.bookmarks)
      ctx.refreshChrome()
    }
    return {
      ok: result.ok,
      folders: result.folders,
      bookmarks: result.bookmarks,
      folder: result.folder || null,
      moved: Number(result.moved) || 0,
      error: result.error || null
    }
  })

  ipcMain.handle('internal:downloads:list', (event) => {
    requireInternal(event)
    return ctx.downloads.list()
  })

  ipcMain.handle('internal:downloads:action', async (event, arg) => {
    requireInternal(event)
    const win = winFor(event)
    const { action, id, value } = arg || {}
    switch (action) {
      case 'archive': {
        const rec = ctx.downloads.get(id)
        if (rec && (rec.threat || (rec.scan && rec.scan.state === 'threat'))) {
          if (win) win.toast('Tehdit olarak işaretlenen dosya arşivde açılmaz')
        } else if (rec && rec.path) {
          try {
            const info = ctx.archives.addRecent(rec.path)
            if (win) win.openArchive(info.path)
          } catch (err) {
            if (win) win.toast('Arşiv açılamadı: ' + err.message)
          }
        } else if (win) {
          win.toast('İndirme dosyası bulunamadı')
        }
        break
      }
      case 'open': {
        const rec = ctx.downloads.get(id)
        if (rec && (rec.threat || (rec.scan && rec.scan.state === 'threat'))) {
          if (win) win.toast('Tehdit olarak işaretlenen dosya açılmaz')
        } else if (rec && isExecutableFile(rec.path)) {
          if (win) win.toast('Yürütülebilir dosyalar Nexora tarafından açılmaz')
        } else {
          await ctx.downloads.open(id)
        }
        break
      }
      case 'show': ctx.downloads.showInFolder(id); break
      case 'pause': ctx.downloads.pause(id); break
      case 'resume': ctx.downloads.resume(id); break
      case 'cancel': ctx.downloads.cancel(id); break
      case 'retry': ctx.downloads.retry(id); break
      case 'remove': ctx.downloads.remove(id); break
      case 'verify': await ctx.downloads.verifyHash(id, value); break
      case 'scan': ctx.downloads.scan(id); break
      case 'clear': ctx.downloads.clear(); break
      case 'folder': await ctx.downloads.openFolder(); break
      case 'mirrors': {
        const { url, mirrors } = arg || {}
        if (typeof url === 'string') {
          ctx.downloads.setMirrors(url, mirrors)
        }
        break
      }
      case 'schedule': {
        const { id, at } = arg || {}
        if (typeof id === 'number') {
          if (at === null || at === undefined) ctx.downloads.unscheduleDownload(id)
          else ctx.downloads.scheduleDownload(id, at)
        }
        break
      }
      case 'auto-retry': {
        const { id } = arg || {}
        if (typeof id === 'number') await ctx.downloads.autoRetry(id)
        break
      }
    }
    return ctx.downloads.list()
  })

  ipcMain.handle('internal:downloads:mirrors', (event, arg) => {
    requireInternal(event)
    const { url } = arg || {}
    if (typeof url === 'string') return ctx.downloads.getMirrors(url)
    return []
  })

  ipcMain.handle('internal:downloads:speed-history', (event, arg) => {
    requireInternal(event)
    const { id } = arg || {}
    if (typeof id === 'number') return ctx.downloads.getSpeedHistory(id)
    return []
  })

  ipcMain.handle('internal:downloads:category', (event, arg) => {
    requireInternal(event)
    const { filename, mime } = arg || {}
    return categoryFor(filename, mime)
  })

  ipcMain.handle('internal:downloads:tcp-status', (event) => {
    requireInternal(event)
    return ctx.downloads.tcpStatus()
  })

  /* ----------------------------- arşivler ---------------------------- */

  ipcMain.handle('internal:archives:list', (event) => {
    requireInternal(event)
    return ctx.archives.list()
  })

  ipcMain.handle('internal:archives:open', async (event) => {
    requireInternal(event)
    const win = winFor(event)
    const result = await ctx.archives.open(win ? win.base : null)
    if (result.ok && win) win.openArchive(result.info.path)
    return result
  })

  ipcMain.handle('internal:archives:inspect', async (event, filePath) => {
    requireInternal(event)
    return ctx.archives.inspect(filePath)
  })

  ipcMain.handle('internal:archives:read', async (event, arg) => {
    requireInternal(event)
    return ctx.archives.read(arg && arg.path, arg && arg.entry)
  })

  ipcMain.handle('internal:archives:extract', async (event, arg) => {
    requireInternal(event)
    const win = winFor(event)
    return ctx.archives.extract(arg && arg.path, arg && arg.entries, win ? win.base : null)
  })

  ipcMain.handle('internal:archives:reveal', (event, filePath) => {
    requireInternal(event)
    return ctx.archives.reveal(filePath)
  })

  ipcMain.handle('internal:archives:remove', (event, filePath) => {
    requireInternal(event)
    return ctx.archives.remove(filePath)
  })

  ipcMain.handle('internal:archives:clear', (event) => {
    requireInternal(event)
    return ctx.archives.clear()
  })

  /* ----------------------- "Birlikte aç" dosyaları ---------------------- */

  ipcMain.handle('internal:file:info', (event, filePath) => {
    requireInternal(event)
    const resolved = path.resolve(String(filePath || ''))
    if (!fs.existsSync(resolved)) return { error: 'Dosya bulunamadı', path: resolved }
    try {
      const stat = fs.statSync(resolved)
      return {
        path: resolved,
        name: path.basename(resolved),
        ext: path.extname(resolved).slice(1).toLowerCase(),
        size: stat.size,
        modified: stat.mtimeMs
      }
    } catch (err) {
      return { error: err.message || String(err), path: resolved }
    }
  })

  ipcMain.handle('internal:file:show', (event, filePath) => {
    requireInternal(event)
    shell.showItemInFolder(path.resolve(String(filePath || '')))
    return { ok: true }
  })

  ipcMain.handle('internal:file:system', async (event, filePath) => {
    requireInternal(event)
    const resolved = path.resolve(String(filePath || ''))
    if (isExecutableFile(resolved)) {
      return { error: 'Yürütülebilir dosyalar Nexora tarafından çalıştırılmaz' }
    }
    const err = await shell.openPath(resolved)
    return err ? { error: err } : { ok: true }
  })

  ipcMain.handle('internal:extensions:list', (event) => {
    requireInternal(event)
    return ctx.extensions.list()
  })

  ipcMain.handle('internal:extensions:catalog', (event) => {
    requireInternal(event)
    return ctx.extensions.catalog()
  })
  ipcMain.handle('internal:extensions:refresh-catalog', async (event) => {
    requireInternal(event)
    return ctx.extensions.refreshCatalog()
  })

  ipcMain.handle('internal:native-messaging:list', (event) => {
    requireInternal(event)
    return ctx.nativeMessaging ? ctx.nativeMessaging.list() : []
  })
  ipcMain.handle('internal:native-messaging:set-enabled', (event, value) => {
    requireInternal(event)
    if (!ctx.nativeMessaging) return false
    const enabled = ctx.nativeMessaging.setEnabled(!!value)
    ctx.broadcastSettings()
    return enabled
  })
  ipcMain.handle('internal:native-messaging:register', async (event) => {
    requireInternal(event)
    const win = winFor(event)
    if (!ctx.nativeMessaging) return { ok: false, error: 'Native messaging hazır değil', hosts: [] }
    const result = ctx.nativeMessaging.registerFromFile(win ? win.base : null)
    ctx.broadcastInternal('internal:native-messaging', ctx.nativeMessaging.list())
    return result
  })
  ipcMain.handle('internal:native-messaging:remove', (event, name) => {
    requireInternal(event)
    if (!ctx.nativeMessaging) return []
    const result = ctx.nativeMessaging.remove(String(name || ''))
    ctx.broadcastInternal('internal:native-messaging', result)
    return result
  })
  ipcMain.handle('internal:native-messaging:open-folder', (event) => {
    requireInternal(event)
    if (ctx.nativeMessaging) ctx.nativeMessaging.openFolder()
    return true
  })

  ipcMain.handle('internal:extensions:install-store', async (event, id) => {
    requireInternal(event)
    const result = await ctx.extensions.installStore(id)
    ctx.broadcastInternal('internal:extensions', result.items)
    ctx.broadcastInternal('internal:extensions-catalog', result.catalog)
    return result
  })

  ipcMain.handle('internal:extensions:remove-store', async (event, id) => {
    requireInternal(event)
    const result = await ctx.extensions.removeStore(id)
    ctx.broadcastInternal('internal:extensions', result.items)
    ctx.broadcastInternal('internal:extensions-catalog', result.catalog)
    return result
  })

  ipcMain.handle('internal:extensions:add', async (event) => {
    requireInternal(event)
    const win = winFor(event)
    const result = await ctx.extensions.add(win ? win.base : null)
    if (result.ok || result.error) ctx.broadcastInternal('internal:extensions', ctx.extensions.list())
    return result
  })

  ipcMain.handle('internal:extensions:remove', async (event, id) => {
    requireInternal(event)
    const items = await ctx.extensions.remove(id)
    ctx.broadcastInternal('internal:extensions', items)
    return items
  })

  ipcMain.handle('internal:extensions:reload', async (event, id) => {
    requireInternal(event)
    const items = await ctx.extensions.reload(id)
    ctx.broadcastInternal('internal:extensions', items)
    return items
  })

  ipcMain.handle('internal:extensions:toggle', async (event, arg) => {
    requireInternal(event)
    const items = await ctx.extensions.setEnabled(arg && arg.id, !!(arg && arg.enabled))
    ctx.broadcastInternal('internal:extensions', items)
    return items
  })

  ipcMain.handle('internal:extensions:reveal', (event, id) => {
    requireInternal(event)
    return ctx.extensions.reveal(id)
  })

  ipcMain.handle('internal:extensions:install-file', async (event) => {
    requireInternal(event)
    const win = winFor(event)
    const { canceled, filePaths } = await dialog.showOpenDialog(win ? win.base : null, {
      title: 'CRX veya ZIP eklenti dosyası seç',
      properties: ['openFile'],
      filters: [{ name: 'CRX/ZIP eklenti', extensions: ['crx', 'zip'] }]
    })
    if (canceled || !filePaths.length) return { ok: false, cancelled: true, error: null }
    const result = await ctx.extensions.installFromFile(filePaths[0])
    ctx.broadcastInternal('internal:extensions', ctx.extensions.list())
    return result
  })

  ipcMain.handle('internal:extensions:check-updates', async (event) => {
    requireInternal(event)
    return ctx.extensions.checkUpdates()
  })

  ipcMain.handle('internal:extensions:install-update', async (event, id) => {
    requireInternal(event)
    const result = await ctx.extensions.installUpdate(id)
    ctx.broadcastInternal('internal:extensions', ctx.extensions.list())
    return result
  })

  ipcMain.handle('internal:extensions:runtime-manifest', async (event, id) => {
    requireInternal(event)
    return ctx.extensions.getManifest(String(id == null ? '' : id))
  })

  ipcMain.handle('internal:extensions:runtime-get-url', async (event, arg) => {
    requireInternal(event)
    const options = arg || {}
    return ctx.extensions.getURL(String(options.id == null ? '' : options.id), String(options.path || ''))
  })

  ipcMain.handle('internal:extensions:runtime-theme', async (event, id) => {
    requireInternal(event)
    return ctx.extensions.getTheme(String(id == null ? '' : id))
  })

  ipcMain.handle('internal:extensions:runtime-background', async (event, id) => {
    requireInternal(event)
    return ctx.extensions.getBackground(String(id == null ? '' : id))
  })

  ipcMain.handle('internal:http:request', async (event, arg) => {
    requireInternal(event)
    const settings = ctx.store.get('settings') || {}
    if (settings.httpApiEnabled === false) {
      return { ok: false, error: 'HTTP/HTTPS istemcisi kapalı' }
    }
    const options = arg || {}
    const url = String(options.url || '').trim()
    let parsed
    try { parsed = new URL(url) } catch {
      return { ok: false, error: 'Geçersiz URL' }
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Yalnızca http:// veya https:// desteklenir' }
    }
    if (parsed.username || parsed.password) {
      return { ok: false, error: 'URL kullanıcı bilgisi içeremez' }
    }
    if (isPrivateHost(parsed.hostname) && settings.allowLocalNetworkRequests !== true) {
      return { ok: false, error: 'Özel/yerel ağ adresleri engellendi (SSRF koruması)' }
    }
    const method = String(options.method || 'GET').toUpperCase()
    const allowedMethods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
    if (!allowedMethods.has(method)) {
      return { ok: false, error: 'Desteklenmeyen HTTP yöntemi' }
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15000)
    try {
      const init = { method, signal: controller.signal, headers: {} }
      if (options.headers && typeof options.headers === 'object') {
        for (const [key, value] of Object.entries(options.headers)) {
          if (typeof value === 'string') init.headers[String(key)] = value
        }
      }
      if (options.body !== undefined && method !== 'GET' && method !== 'HEAD') {
        init.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body)
      }
      const response = await fetch(url, init)
      const text = await response.text()
      const body = text.length > 1024 * 1024 ? text.slice(0, 1024 * 1024) : text
      const headers = {}
      response.headers.forEach((value, key) => { headers[key] = value })
      return { ok: true, status: response.status, statusText: response.statusText, headers, body }
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) }
    } finally {
      clearTimeout(timer)
    }
  })

  ipcMain.handle('internal:ntp', (event) => {
    requireInternal(event)
    const win = winFor(event)
    const incognito = !!(win && win.incognito)
    const bookmarks = ctx.store.get('bookmarks', [])
    const key = ctx.store.get('settings').searchEngine
    const info = engineInfo(key)
    return {
      bookmarks: incognito ? [] : bookmarks.slice(0, 8),
      engine: { key, name: info.name, search: info.search },
      incognito
    }
  })

  ipcMain.handle('internal:open', (event, arg) => {
    requireInternal(event)
    const win = winFor(event)
    if (!win) return false
    const url = typeof arg === 'string' ? arg : arg && arg.url
    if (!url) return false
    if (arg && arg.newTab) win.createTab(url)
    else win.navigateActive(url)
    return true
  })

  ipcMain.handle('internal:normalize', (event, text) => {
    requireInternal(event)
    return normalizeInput(text, ctx.store.get('settings').searchEngine)
  })

  ipcMain.handle('internal:clear-data', async (event, arg) => {
    requireInternal(event)
    const win = winFor(event)
    const sess = win ? win.session : session.defaultSession
    const opts = arg || {}
    if (opts.history) {
      ctx.store.set('history', [])
      ctx.refreshChrome()
    }
    if (opts.cookies) {
      await sess.clearStorageData({
        storages: ['cookies', 'localstorage', 'indexdb', 'websql', 'serviceworkers', 'cachestorage', 'shadercache']
      })
    }
    if (opts.cache) {
      await sess.clearCache()
      await sess.clearCodeCaches({})
    }
    return true
  })

  ipcMain.handle('internal:shell', async (event, arg) => {
    requireInternal(event)
    const { action, target } = arg || {}
    if (action === 'open-external' && typeof target === 'string') {
      if (/^(https?|mailto):/i.test(target)) await shell.openExternal(target)
      return true
    }
    if (action === 'open-folder') {
      await ctx.downloads.openFolder()
      return true
    }
    if (action === 'app-info') {
      return {
        name: 'Nexora',
        version: app.getVersion(),
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
        platform: process.platform,
        arch: process.arch,
        userData: app.getPath('userData')
      }
    }
    return null
  })

  ipcMain.handle('internal:pick-json', async (event) => {
    requireInternal(event)
    const win = winFor(event)
    const { canceled, filePaths } = await dialog.showOpenDialog(win ? win.base : null, {
      title: 'Yer imlerini içe aktar',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile']
    })
    if (canceled || !filePaths.length) return null
    try {
      const fs = require('node:fs')
      const data = JSON.parse(fs.readFileSync(filePaths[0], 'utf8'))
      return data
    } catch {
      return null
    }
  })

  ipcMain.handle('internal:pick-path', async (event) => {
    requireInternal(event)
    const win = winFor(event)
    const { canceled, filePaths } = await dialog.showOpenDialog(win ? win.base : null, {
      title: 'Dosya seç',
      properties: ['openFile']
    })
    return canceled || !filePaths.length ? null : filePaths[0]
  })

  ipcMain.handle('internal:pick-folder', async (event) => {
    requireInternal(event)
    const win = winFor(event)
    const { canceled, filePaths } = await dialog.showOpenDialog(win ? win.base : null, {
      title: 'Klasör seç',
      properties: ['openDirectory', 'createDirectory']
    })
    return canceled || !filePaths.length ? null : filePaths[0]
  })

  /* ------------------------- reklam engelleyici ------------------------ */

  ipcMain.handle('internal:adblock:status', (event) => {
    requireInternal(event)
    return ctx.adblock.status()
  })

  ipcMain.handle('internal:adblock:set', (event, value) => {
    requireInternal(event)
    return ctx.adblock.setEnabled(value)
  })

  ipcMain.handle('internal:adblock:add-allow', (event, domain) => {
    requireInternal(event)
    return ctx.adblock.addAllow(domain)
  })

  ipcMain.handle('internal:adblock:remove-allow', (event, domain) => {
    requireInternal(event)
    return ctx.adblock.removeAllow(domain)
  })

  ipcMain.handle('internal:adblock:add-filter', (event, rule) => {
    requireInternal(event)
    return ctx.adblock.addFilter(rule)
  })

  ipcMain.handle('internal:adblock:remove-filter', (event, rule) => {
    requireInternal(event)
    return ctx.adblock.removeFilter(rule)
  })

  ipcMain.handle('internal:adblock:reset', (event) => {
    requireInternal(event)
    return ctx.adblock.resetStats()
  })

  ipcMain.handle('internal:adblock:test', (event, url) => {
    requireInternal(event)
    return ctx.adblock.test(url)
  })

  ipcMain.handle('internal:adblock:add-subscription', (event, input) => {
    requireInternal(event)
    const source = input && typeof input === 'object' ? input : {}
    return ctx.adblock.addSubscription(source.url, source.title)
  })

  ipcMain.handle('internal:adblock:remove-subscription', (event, id) => {
    requireInternal(event)
    return ctx.adblock.removeSubscription(id)
  })

  ipcMain.handle('internal:adblock:toggle-subscription', (event, input) => {
    requireInternal(event)
    const source = input && typeof input === 'object' ? input : {}
    return ctx.adblock.setSubscriptionEnabled(source.id, !!source.enabled)
  })

  ipcMain.handle('internal:adblock:refresh-subscription', (event, id) => {
    requireInternal(event)
    return ctx.adblock.refreshSubscription(id)
  })

  ipcMain.handle('internal:adblock:refresh-subscriptions', (event) => {
    requireInternal(event)
    return ctx.adblock.refreshAllSubscriptions()
  })

  /* ---------------------------- AI asistanı --------------------------- */

  ipcMain.handle('internal:ai:status', (event) => {
    requireInternal(event)
    return ctx.ai.status()
  })

  ipcMain.handle('internal:ai:configure', (event, patch) => {
    requireInternal(event)
    const map = {
      enabled: 'aiEnabled',
      provider: 'aiProvider',
      endpoint: 'aiEndpoint',
      key: 'aiKey',
      model: 'aiModel'
    }
    const settings = {}
    for (const [key, value] of Object.entries(patch || {})) {
      if (Object.prototype.hasOwnProperty.call(map, key)) settings[map[key]] = value
      else settings[key] = value
    }
    return ctx.ai.configure(settings)
  })

  ipcMain.handle('internal:ai:page', async (event) => {
    requireInternal(event)
    return ctx.ai.page(winFor(event))
  })

  ipcMain.handle('internal:ai:ask', async (event, arg) => {
    requireInternal(event)
    return ctx.ai.ask(arg, winFor(event))
  })

  ipcMain.handle('internal:ai:clear', (event) => {
    requireInternal(event)
    return ctx.ai.clear()
  })

  /* ------------------------ bulut senkronizasyonu ---------------------- */

  ipcMain.handle('internal:sync:status', (event) => {
    requireInternal(event)
    return ctx.sync.status()
  })

  ipcMain.handle('internal:sync:configure', (event, patch) => {
    requireInternal(event)
    const map = {
      enabled: 'syncEnabled',
      provider: 'syncProvider',
      folder: 'syncFolder',
      url: 'syncUrl',
      user: 'syncUser',
      pass: 'syncPass',
      auto: 'syncAuto',
      interval: 'syncInterval'
    }
    const settings = {}
    for (const [key, value] of Object.entries(patch || {})) {
      if (Object.prototype.hasOwnProperty.call(map, key)) settings[map[key]] = value
      else settings[key] = value
    }
    if (Object.prototype.hasOwnProperty.call(settings, 'syncUrl')) {
      const raw = String(settings.syncUrl || '').trim()
      if (raw) {
        const safe = safeWebDAVURL(raw)
        if (!safe) return { error: 'WebDAV adresi yalnızca https:// veya yerel sunucu (localhost/127.0.0.1) olabilir' }
        settings.syncUrl = safe
      }
    }
    return ctx.sync.configure(settings)
  })

  ipcMain.handle('internal:sync:run', async (event) => {
    requireInternal(event)
    return ctx.sync.run()
  })

  ipcMain.handle('internal:sync:pick-folder', async (event) => {
    requireInternal(event)
    return ctx.sync.pickFolder()
  })

  ipcMain.handle('internal:sync:export', async (event) => {
    requireInternal(event)
    return ctx.sync.exportBackup()
  })

  ipcMain.handle('internal:sync:import', async (event) => {
    requireInternal(event)
    return ctx.sync.importBackup()
  })

  ipcMain.handle('internal:sync:conflicts', (event) => {
    requireInternal(event)
    return ctx.sync.conflicts()
  })

  ipcMain.handle('internal:sync:resolve', (event, arg) => {
    requireInternal(event)
    return ctx.sync.resolve(arg && arg.id, arg && arg.choice)
  })

  ipcMain.handle('internal:sync:export-encrypted', (event, password) => {
    requireInternal(event)
    return ctx.sync.exportEncrypted(password)
  })

  ipcMain.handle('internal:sync:import-encrypted', (event, password) => {
    requireInternal(event)
    return ctx.sync.importEncrypted(password)
  })

  /* ----------------------------- PWA uygulamaları --------------------- */

  ipcMain.handle('internal:pwa:list', (event) => {
    requireInternal(event)
    return ctx.pwa.list()
  })

  ipcMain.handle('internal:pwa:install', async (event, url) => {
    requireInternal(event)
    return ctx.pwa.install(url)
  })

  ipcMain.handle('internal:pwa:remove', (event, id) => {
    requireInternal(event)
    return ctx.pwa.remove(id)
  })

  ipcMain.handle('internal:pwa:launch', (event, id) => {
    requireInternal(event)
    return ctx.pwa.launch(id)
  })

  ipcMain.handle('internal:pwa:check-updates', async (event, id) => {
    requireInternal(event)
    return ctx.pwa.checkUpdates(id)
  })

  ipcMain.handle('internal:pwa:apply-update', async (event, id) => {
    requireInternal(event)
    return ctx.pwa.applyUpdate(id)
  })

  ipcMain.handle('internal:pwa:precache', async (event, id) => {
    requireInternal(event)
    return ctx.pwa.precache(id)
  })

  ipcMain.handle('internal:pwa:cache-status', (event, id) => {
    requireInternal(event)
    return ctx.pwa.cacheStatus(id)
  })

  /* ---------------------- web otomatik doldurma ----------------------- */

  ipcMain.handle('web:credentials:find', (event, requestedOrigin) => {
    const origin = httpOrigin(requestedOrigin)
    const sender = senderOrigin(event)
    if (!origin || !sender || origin !== sender) return []
    if (ctx.store.get('settings').passwordManager === false) return []
    if (!ctx.passwords || !ctx.passwords.available()) return []
    try {
      return ctx.passwords.find(origin)
        .slice(0, 3)
        .map((row) => {
          const record = ctx.passwords.get(row.id, origin)
          return record && typeof record.password === 'string'
            ? { id: row.id, username: row.username, password: record.password }
            : null
        })
        .filter(Boolean)
    } catch {
      return []
    }
  })

  ipcMain.handle('web:credentials:save', (event, arg) => {
    const origin = senderOrigin(event)
    if (!origin || ctx.store.get('settings').passwordManager === false) {
      return { ok: false, error: 'Şifre kaydedilemedi' }
    }
    const input = arg && typeof arg === 'object' ? arg : {}
    const password = typeof input.password === 'string' ? input.password : ''
    const username = typeof input.username === 'string' ? input.username.slice(0, 200) : ''
    if (!password) return { ok: false, error: 'Şifre gerekli' }
    try {
      return ctx.passwords.save({ origin, username, password })
    } catch {
      return { ok: false, error: 'Şifre kaydedilemedi' }
    }
  })

  /* ------------------------------ DRM / EME ---------------------------- */

  ipcMain.handle('internal:drm:status', (event) => {
    requireInternal(event)
    return { widevine: drm.widevineStatus(), stats: drm.statsSnapshot() }
  })

  /* Sayfa EME isteğini bildirir; yalnızca CDM yoksa ve daha önce
     bildirilmediyse sayfaya bilgi çubuğu enjekte edilir. */
  ipcMain.handle('web:drm:report', async (event, keySystem) => {
    const origin = senderOrigin(event)
    if (!origin) return { ok: false, error: 'yetkisiz' }
    const ks = String(keySystem || '').slice(0, 160)
    if (!drm.isDrmKeySystem(ks)) return { ok: true, notify: false }
    drm.recordReport()
    if (drm.widevineStatus().available) return { ok: true, notify: false }
    let url = ''
    try {
      url = (event.senderFrame && event.senderFrame.url) || event.sender.getURL() || ''
    } catch {
      url = ''
    }
    const notified = await drm.notify(event.sender, url, ks)
    return { ok: true, notify: notified }
  })

  /* Yalnızca bilgi çubuğu gösterilmiş sayfada ve sınırlı sayıda çalışır;
     açılacak adres sayfanın kendi adresidir, sayfa tarafından verilmez. */
  ipcMain.handle('web:drm:open-external', async (event) => {
    const origin = senderOrigin(event)
    if (!origin) return { ok: false, error: 'yetkisiz' }
    let url = ''
    try {
      url = (event.senderFrame && event.senderFrame.url) || event.sender.getURL() || ''
    } catch {
      url = ''
    }
    if (!/^https?:\/\//i.test(url)) return { ok: false, error: 'geçersiz adres' }
    if (!drm.canOpen(event.sender, url)) return { ok: false, error: 'önce bilgi çubuğu gösterilmeli' }
    drm.noteOpen(event.sender, url)
    const isDefault = () => {
      try {
        return defaultBrowserStatus().isDefault
      } catch {
        return false
      }
    }
    return drm.openInSystemBrowser(url, { isDefault })
  })

  /* -------------------------- geliştirici araçları -------------------- */

  ipcMain.handle('internal:devtools:logs', (event) => {
    requireInternal(event)
    return ctx.devtools.list()
  })

  ipcMain.handle('internal:devtools:clear', (event) => {
    requireInternal(event)
    return ctx.devtools.clear()
  })

  ipcMain.handle('internal:devtools:open', (event) => {
    requireInternal(event)
    return ctx.devtools.open(winFor(event))
  })

  ipcMain.handle('internal:devtools:clear-cache', async (event) => {
    requireInternal(event)
    const win = winFor(event)
    return ctx.devtools.clearCache(win ? win.session : session.defaultSession)
  })

  ipcMain.handle('internal:devtools:gpu', async (event) => {
    requireInternal(event)
    return ctx.devtools.gpu(winFor(event))
  })

  /* ------------------------- süreçler ve güvenlik --------------------- */

  ipcMain.handle('internal:processes:list', (event) => {
    requireInternal(event)
    return ctx.processList()
  })

  ipcMain.handle('internal:processes:security', (event) => {
    requireInternal(event)
    return ctx.securityStatus()
  })

  ipcMain.handle('internal:processes:reload', (event, id) => {
    requireInternal(event)
    const win = winFor(event)
    const tab = win && win.tabs ? win.tabs.get(Number(id)) : null
    if (!tab || !tab.wc || tab.wc.isDestroyed()) return false
    try {
      if (typeof win.restartTab === 'function') return !!win.restartTab(tab)
      return !!win.reload(tab)
    } catch {
      return false
    }
  })
}

module.exports = { registerIpc }
