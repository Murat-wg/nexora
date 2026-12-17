'use strict'

const path = require('node:path')
const fs = require('node:fs')
const { EventEmitter } = require('node:events')
const { app, protocol, session, nativeTheme, Menu, dialog, shell, ipcMain } = require('electron')

const { Store, DEFAULT_SETTINGS, DEFAULT_STATE } = require('./store')
const { DownloadManager } = require('./downloads')
const { NativeMessagingManager } = require('./native-messaging')
const { ExtensionManager } = require('./extensions')
const { ArchiveManager } = require('./archives')
const { AdBlockManager } = require('./adblock')
const { AIManager } = require('./ai')
const { SyncManager } = require('./sync')
const { PWAManager } = require('./pwa')
const { DevToolsManager } = require('./devtools')
const { ProfileManager } = require('./profiles')
const { PasswordManager } = require('./passwords')
const { PermissionManager } = require('./permissions')
const { SafeBrowsingManager } = require('./safe-browsing')
const { SessionManager } = require('./sessions')
const { Translator } = require('./translate')
const { Importer } = require('./importer')
const { PdfManager } = require('./pdf')
const { processList, securityStatus } = require('./processes')
const { NexoraWindow } = require('./browser-window')
const { registerIpc } = require('./ipc')
const { registerOpenWith } = require('./file-assoc')
const { TelemetryManager } = require('./telemetry')
const { handleShortcut } = require('./shortcuts')
const { internalPageName, hostOf, engineInfo } = require('./util')

const PAGES_DIR = path.join(__dirname, '..', 'pages')
const SHARED_DIR = path.join(PAGES_DIR, 'shared')

let profiles
try {
  profiles = new ProfileManager()
} catch (err) {
  console.error('[nexora] profil yöneticisi başlatılamadı:', err.message)
}

/* Chromium anahtarları uygulama hazır olmadan önce uygulanmalı. */
function bootSettings() {
  try {
    const active = profiles && profiles.active()
    const file = active && active.storeFile
      ? active.storeFile
      : path.join(app.getPath('userData'), 'nexora.json')
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

const BOOT_SETTINGS = bootSettings()
if (BOOT_SETTINGS.siteIsolation) app.commandLine.appendSwitch('site-per-process')
if (BOOT_SETTINGS.webgpu) app.commandLine.appendSwitch('enable-unsafe-webgpu')
if (BOOT_SETTINGS.hardwareAcceleration === false) app.commandLine.appendSwitch('disable-gpu')

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'nexora',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      allowServiceWorkers: true,
      codeCache: true
    }
  }
])

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
}

const CSP =
  "default-src 'self' nexora:; img-src nexora: data: blob: https: http:; " +
  "style-src 'self' nexora: 'unsafe-inline'; script-src 'self'; " +
  "connect-src 'self' nexora: https:; font-src 'self' nexora: data:; media-src 'self' nexora: https:;"

function serveInternal(request) {
  let host = 'newtab'
  let pathname = '/'
  try {
    const url = new URL(request.url)
    host = (url.hostname || 'newtab').toLowerCase()
    pathname = decodeURIComponent(url.pathname || '/')
  } catch {
    /* yoksay */
  }

  /* PDF görüntüleyicinin iframe içinde akıttığı yerel PDF (Range destekli). */
  if (host === 'pdf-file') {
    if (!pdf) return new Response('Bulunamadı', { status: 404 })
    return pdf.serve(request)
  }

  let filePath
  if (host === 'assets') {
    filePath = path.join(SHARED_DIR, pathname.replace(/^\/+/, ''))
  } else if (pathname === '/' || pathname === '' || pathname === '/index.html') {
    filePath = path.join(PAGES_DIR, internalPageName(host) + '.html')
  } else {
    filePath = path.join(PAGES_DIR, pathname.replace(/^\/+/, ''))
  }

  const resolved = path.resolve(filePath)
  const root = path.resolve(PAGES_DIR)
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    return new Response('Yasak', { status: 403 })
  }

  let data
  try {
    data = fs.readFileSync(resolved)
  } catch {
    return new Response('Bulunamadı', { status: 404 })
  }

  const ext = path.extname(resolved).toLowerCase()
  const headers = {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  }
  if (ext === '.html') headers['content-security-policy'] = CSP
  return new Response(data, { headers })
}

let store
let downloads
let extensions
let nativeMessaging
let archives
let adblock
let ai
let sync
let pwa
let devtools
let passwords
let permissions
let safeBrowsing
let sessions
let translator
let importer
let telemetry
let pdf
const ctx = new EventEmitter()

const protocolReady = new WeakSet()
const sessionSetup = new WeakSet()

function getUserAgent() {
  return String(app.userAgentFallback || '')
    .replace(/\sElectron\/[\d.]+/i, '')
    .replace(/\sNexora\/[\d.]+/i, '')
    .replace(/\s{2,}/g, ' ')
}

function attachSession(sess, isPrivate = false) {
  if (sessionSetup.has(sess)) return
  sessionSetup.add(sess)
  downloads.attach(sess, isPrivate, (url) => {
    try {
      return !!(safeBrowsing && safeBrowsing.isBlocked(url))
    } catch {
      return false
    }
  })

  const ua = ctx.ua
  if (ua) sess.setUserAgent(ua)

  if (store.get('settings').sendDoNotTrack) {
    sess.webRequest.onBeforeSendHeaders((details, callback) => {
      details.requestHeaders['DNT'] = '1'
      details.requestHeaders['Sec-CH-UA'] = details.requestHeaders['Sec-CH-UA'] || ''
      callback({ requestHeaders: details.requestHeaders })
    })
  }

  if (ctx.adblock) ctx.adblock.attachSession(sess)

  if (!protocolReady.has(sess)) {
    protocolReady.add(sess)
    try {
      sess.protocol.handle('nexora', serveInternal)
    } catch (err) {
      console.error('[nexora] protokol kaydı başarısız:', err.message)
    }
  }

  const permissionText = {
    media: 'Kamera ve mikrofonunuza erişmek istiyor.',
    geolocation: 'Konumunuza erişmek istiyor.',
    notifications: 'Bildirim göndermek istiyor.',
    midi: 'MIDI cihazlarınıza erişmek istiyor.',
    'clipboard-read': 'Panoyu okumak istiyor.',
    'clipboard-sanitized-write': 'Panoya yazmak istiyor.',
    fullscreen: 'Tam ekrana geçmek istiyor.',
    openExternal: 'Harici bir uygulama açmak istiyor.',
    pointerLock: 'Fare işaretçisini kilitlemek istiyor.',
    'display-capture': 'Ekranınızı paylaşmak istiyor.',
    'idle-detection': 'Etkinlik durumunuzu öğrenmek istiyor.'
  }

  const permissionOrigin = (value) => {
    try {
      const u = new URL(String(value == null ? '' : value).trim())
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
      return u.origin
    } catch {
      return ''
    }
  }

  const mappedTypes = (permission, details) => {
    if (!ctx.permissions || typeof ctx.permissions.mapElectronPermission !== 'function') return []
    return ctx.permissions.mapElectronPermission(permission, details)
  }

  const storedDecision = (origin, types) => {
    if (!origin || !types.length || !ctx.permissions) return null
    const decisions = types
      .map((type) => ctx.permissions.decision(origin, type))
      .filter((value) => value === 'allow' || value === 'block')
    if (decisions.includes('block')) return 'block'
    if (decisions.length === types.length && decisions.every((value) => value === 'allow')) return 'allow'
    return null
  }

  sess.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (permission === 'fullscreen' || permission === 'pointerLock') return callback(true)
    if (permission === 'clipboard-sanitized-write') return callback(true)
    if (permission === 'openExternal') {
      const url = details && details.externalURL
      if (url && /^(https?|mailto):/i.test(url)) {
        shell.openExternal(url)
        return callback(true)
      }
      return callback(false)
    }

    const requestOrigin = permissionOrigin(details && details.requestingUrl)
    const types = mappedTypes(permission, details)
    const remembered = storedDecision(requestOrigin, types)
    if (remembered) return callback(remembered === 'allow')

    let origin = 'Bu site'
    try {
      if (details && details.requestingUrl) origin = hostOf(details.requestingUrl) || origin
    } catch {
      /* yoksay */
    }

    dialog
      .showMessageBox({
        type: 'question',
        buttons: ['İzin ver', 'Engelle'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        title: 'Nexora — İzin isteği',
        message: `${origin} ${permissionText[permission] || 'bir izin istiyor.'}`,
        detail: 'Bu izni istediğinizden emin misiniz?',
        checkboxLabel: 'Bu kararı kalıcı hatırla',
        checkboxChecked: false
      })
      .then(({ response, checkboxChecked }) => {
        if (checkboxChecked && requestOrigin && types.length && ctx.permissions) {
          const decision = response === 0 ? 'allow' : 'block'
          for (const type of types) ctx.permissions.set(requestOrigin, type, decision)
        }
        callback(response === 0)
      })
      .catch(() => callback(false))
  })

  sess.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => {
    if (permission === 'fullscreen' || permission === 'pointerLock' || permission === 'clipboard-sanitized-write') {
      return true
    }
    const origin = permissionOrigin(requestingOrigin) || permissionOrigin(details && details.requestingUrl)
    const decision = storedDecision(origin, mappedTypes(permission, details))
    return decision === 'allow'
  })

  sess.on('render-process-gone', () => {})
}

function createContext() {
  Object.assign(ctx, {
    store,
    downloads,
    extensions,
    archives,
    adblock,
    ai,
    sync,
    pwa,
    devtools,
    profiles,
    passwords,
    permissions,
    safeBrowsing,
    sessions,
    translator,
    importer,
    profile: profiles && profiles.active(),
    processList: () => processList(ctx),
    securityStatus: () => securityStatus(ctx),
    ua: getUserAgent(),
    windows: new Set(),
    attachSession,
    createWindow(opts = {}) {
      const win = new NexoraWindow(ctx, opts)
      ctx.windows.add(win)
      return win
    },
    wireShortcuts(wc, win) {
      wc.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown') return
        if (handleShortcut(win, input)) event.preventDefault()
      })
    },
    windowForWebContents(wc) {
      if (!wc) return null
      for (const win of ctx.windows) {
        if (win.ownsWebContents(wc)) return win
      }
      return null
    },
    refreshChrome() {
      for (const win of ctx.windows) win.pushState()
    },
    broadcastSettings() {
      for (const win of ctx.windows) {
        if (win.destroyed) continue
        try {
          if (!win.chromeWc.isDestroyed()) {
            win.chromeWc.send('settings', {
              settings: store.get('settings'),
              theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
            })
          }
        } catch {
          /* yoksay */
        }
      }
      ctx.broadcastInternal('internal:settings-changed', {
        settings: store.get('settings'),
        theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
      })
      ctx.refreshChrome()
    },
    broadcastInternal(channel, payload) {
      for (const win of ctx.windows) {
        for (const tab of win.tabs.values()) {
          try {
            if (tab.wc && !tab.wc.isDestroyed() && /^nexora:/.test(tab.wc.getURL())) tab.wc.send(channel, payload)
          } catch {
            /* yoksay */
          }
        }
      }
    }
  })
  return ctx
}

function defaultBookmarks() {
  const seed = [
    ['default-google', 'Google', 'https://www.google.com/'],
    ['default-youtube', 'YouTube', 'https://www.youtube.com/'],
    ['default-wikipedia', 'Vikipedi', 'https://tr.wikipedia.org/'],
    ['default-github', 'GitHub', 'https://github.com/'],
    ['default-hava', 'Hava Durumu', 'https://www.mgm.gov.tr/'],
    ['default-haberler', 'Haberler', 'https://www.ntv.com.tr/']
  ]
  const now = Date.now()
  return seed.map(([id, title, url]) => ({ id, title, url, time: now }))
}

function bootstrap() {
  app.setAppUserModelId('com.nexora.browser')

  const userData = app.getPath('userData')
  if (!profiles) profiles = new ProfileManager(userData)
  const activeProfile = profiles.active()
  ctx.profile = activeProfile
  const storeFile = activeProfile && activeProfile.storeFile
    ? activeProfile.storeFile
    : path.join(userData, 'nexora.json')
  store = new Store(storeFile, {
    ...DEFAULT_STATE,
    settings: DEFAULT_SETTINGS,
    bookmarks: defaultBookmarks(),
    bookmarkFolders: [],
    history: [],
    session: null,
    windowBounds: null,
    downloadHistory: [],
    extensions: [],
    disabledExtensions: [],
    recentArchives: [],
    adblock: {},
    pwaApps: [],
    sitePermissions: {},
    savedSessions: [],
    pdfStudio: { version: 1, docs: {} },
    syncBaseline: null
  })
  store.data.settings = { ...DEFAULT_SETTINGS, ...(store.data.settings || {}) }
  /* DoH yalnızca kullanıcı açıkça seçtiyse uygulanır; varsayılan kapalıdır. */
  try {
    require('./doh').applyDoh(app, store.data.settings)
  } catch {
    /* DNS yapılandırması uygulanamazsa tarayıcı sistem çözücüsüyle devam eder */
  }

  downloads = new DownloadManager(store)
  extensions = new ExtensionManager(store, {
    extensionsRoot: path.join(path.dirname(store.file), 'Extensions'),
    sessionPartition: activeProfile && activeProfile.partition ? activeProfile.partition : 'persist:nexora'
  })
  nativeMessaging = new NativeMessagingManager(store)
  archives = new ArchiveManager(store)
  adblock = new AdBlockManager(store)
  ai = new AIManager(store)
  sync = new SyncManager(store, {
    profile: activeProfile ? { id: activeProfile.id, name: activeProfile.name } : null
  })
  pwa = new PWAManager(store, () => ctx)
  devtools = new DevToolsManager()
  telemetry = new TelemetryManager(store)
  passwords = new PasswordManager(path.join(path.dirname(store.file), 'passwords.json'))
  permissions = new PermissionManager(store)
  safeBrowsing = new SafeBrowsingManager(store)
  sessions = new SessionManager(store)
  translator = new Translator(store)
  importer = new Importer(store)
  pdf = new PdfManager(store)
  Object.assign(ctx, { passwords, permissions, sessions, translator, importer, telemetry, nativeMessaging, pdf })
  downloads.on('changed', () => {
    ctx.refreshChrome()
    ctx.broadcastInternal('internal:downloads', downloads.list())
  })
  archives.on('changed', (list) => ctx.broadcastInternal('internal:archives', list))
  adblock.on('changed', (status) => {
    ctx.refreshChrome()
    ctx.broadcastInternal('internal:adblock', status)
  })
  ai.on('changed', (status) => ctx.broadcastInternal('internal:ai', status))
  sync.on('changed', (status) => ctx.broadcastInternal('internal:sync', status))
  pwa.on('changed', (list) => ctx.broadcastInternal('internal:apps', list))
  devtools.on('log', (log) => {
    ctx.broadcastInternal('internal:log', log)
    if (telemetry && (log.level === 'error' || log.level === 'warning')) {
      const sink = log.level === 'error' ? 'error' : 'warn'
      telemetry[sink]('renderer: ' + log.message, { url: log.url, line: log.line })
    }
  })
  devtools.on('logs', () => ctx.broadcastInternal('internal:logs-cleared'))
  setInterval(() => {
    try { ctx.broadcastInternal('internal:processes', ctx.processList()) } catch { /* yoksay */ }
  }, 3000).unref()

  createContext()
  if (safeBrowsing) {
    safeBrowsing.on('changed', (status) => ctx.broadcastInternal('internal:safe-browsing', status))
    safeBrowsing.configure()
  }
  downloads.on('blocked', () => {
    for (const win of ctx.windows) {
      if (!win.destroyed) win.toast('Güvenli gezinme: indirme engellendi')
    }
  })
  downloads.on('notice', (payload) => {
    const message = payload && payload.message
    if (!message) return
    for (const win of ctx.windows) {
      if (!win.destroyed) win.toast(message)
    }
  })
  downloads.on('threat', (info) => {
    const name = (info && info.filename) || 'İndirilen dosya'
    for (const win of ctx.windows) {
      if (!win.destroyed) win.toast(`Windows Defender tehdit buldu: ${name}`)
    }
  })
  const fileAssoc = registerOpenWith(store.get('settings'))
  telemetry.info('Nexora başlatıldı', {
    version: app.getVersion(),
    profile: activeProfile && activeProfile.id,
    fileAssociations: !!(fileAssoc && fileAssoc.applied)
  })

  app.on('render-process-gone', (_event, wc, details) => {
    if (!telemetry) return
    if (!details || details.reason === 'clean-exit') return
    let url = ''
    try { if (wc && !wc.isDestroyed()) url = wc.getURL() } catch { /* yoksay */ }
    telemetry.crash('renderer', {
      reason: details && details.reason ? details.reason : 'bilinmiyor',
      exitCode: details && details.exitCode ? details.exitCode : 0,
      url
    })
  })
  app.on('child-process-gone', (_event, details) => {
    if (telemetry && details && details.type !== 'utility' && details.reason !== 'exited') {
      telemetry.crash('child:' + details.type, { reason: details.reason, exitCode: details.exitCode })
    }
  })

  app.userAgentFallback = ctx.ua
  nativeTheme.themeSource = store.get('settings').theme || 'system'

  attachSession(session.defaultSession)
  attachSession(session.fromPartition((ctx.profile && ctx.profile.partition) || 'persist:nexora'))

  /* Faz 3a: Nexora tarafından oluşturulan WebContents hedefleri izlenir. */
  const knownWebContents = new WeakSet()
  ctx.knownWebContents = knownWebContents

  /* Faz 3c: Eklenti tarafından açılan normal web pencereleri Nexora penceresine
     dönüştürülür. Küçük pop-up'lar ve uzantı arayüzleri dokunulmadan bırakılır. */
  app.on('browser-window-created', (_event, win) => {
    try {
      if (!win || win.__nexora) return
      setTimeout(() => {
        if (!win || win.isDestroyed()) return
        const wc = win.webContents
        if (!wc || wc.isDestroyed()) return
        const url = wc.getURL()
        if (!/^https?:\/\//i.test(url)) return
        const bounds = win.getBounds()
        if (bounds.width < 400 || bounds.height < 300) return
        const nexoraWin = ctx.createWindow({ url, bounds })
        win.close()
        console.log('[nexora] eklenti/popup penceresi Nexora penceresine bağlandı:', url)
      }, 150)
    } catch { /* yoksay */ }
  })

  /* Eklenti veya pop-up tarafından oluşturulan normal web sekmeleri Nexora
     sekme modeline bağlanır. Arka plan sayfaları ve uzantı arayüzleri
     (chrome-extension://) dokunulmadan bırakılır. */
  app.on('web-contents-created', (_event, wc) => {
    try {
      if (knownWebContents.has(wc)) return
      if (wc.getType() !== 'window') return
      const adopt = () => {
        if (wc.isDestroyed()) return
        const url = wc.getURL()
        if (!/^https?:\/\//i.test(url)) return
        if (knownWebContents.has(wc)) return
        const win = Array.isArray(ctx.windows) ? ctx.windows.find((item) => !item.closing && !item.destroyed) : null
        if (!win || typeof win.createTab !== 'function') return
        try {
          win.createTab(url, { background: false })
          wc.destroy()
          console.log('[nexora] eklenti/popup sekmesi Nexora sekmesine bağlandı:', url)
        } catch (err) {
          console.error('[nexora] sekme köprüsü başarısız:', err.message || err)
        }
      }
      setTimeout(adopt, 150)
    } catch { /* yoksay */ }
  })

  registerIpc(ctx)
  extensions.restore().catch((err) => {
    console.error('[nexora] eklentiler geri yüklenemedi:', err.message)
  })
  if (extensions && typeof extensions.autoUpdateExtensions === 'function') {
    const runExtensionAutoUpdate = () => {
      extensions.autoUpdateExtensions().catch((err) => {
        console.error('[nexora] sessiz eklenti güncellemesi başarısız:', err.message || err)
      })
    }
    setTimeout(runExtensionAutoUpdate, 60000).unref()
    setInterval(runExtensionAutoUpdate, 12 * 60 * 60 * 1000).unref()
  }
  Menu.setApplicationMenu(null)
  require('./updater').init(ctx)

  nativeTheme.on('updated', () => {
    ctx.broadcastSettings()
  })

  const startup = store.get('settings').startup
  const restore = store.get('session')
  const firstRun = store.get('setupCompleted', false) !== true
  if (firstRun) {
    ctx.createWindow({ url: 'nexora://baslangic' })
  } else if (startup === 'restore' && restore && Array.isArray(restore.tabs) && restore.tabs.length) {
    ctx.createWindow({ bounds: restore.bounds, maximized: restore.maximized })
  } else {
    ctx.createWindow()
  }
  openFilesFromArgv(process.argv)
}

const ARCHIVE_EXT = /\.(zip|jar|apk|crx|tar|tgz|gz|bz2|xz|7z|rar|cab|iso|arj|lzh|lha)$/i
const VIEWABLE_EXT = /\.(pdf|jpe?g|png|mp3|mp4)$/i
const INFO_EXT = /\.(exe|docx?|xlsx?|pptx?|odt|ods|odp|rtf|csv)$/i

/* Windows "Birlikte aç" ile gelen dosyaları Nexora'da açar. */
function openFilesFromArgv(argv) {
  const candidates = (Array.isArray(argv) ? argv : []).slice(1)
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue
    const resolved = path.resolve(candidate)
    if (!fs.existsSync(resolved)) continue
    const kind = ARCHIVE_EXT.test(resolved) ? 'archive'
      : VIEWABLE_EXT.test(resolved) ? 'view'
        : INFO_EXT.test(resolved) ? 'info' : ''
    if (!kind) continue
    const win = [...ctx.windows][0] || ctx.createWindow()
    if (!win) continue
    try {
      if (kind === 'archive') {
        const info = archives.addRecent(resolved)
        win.openArchive(info.path, true)
      } else if (kind === 'view') {
        win.openLocalFile(resolved, true)
      } else {
        win.openFileInfo(resolved, true)
      }
    } catch (err) {
      console.error('[nexora] dosya açılamadı:', err.message)
    }
  }
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    const win = [...ctx.windows][0]
    if (win) {
      if (win.base.isMinimized()) win.base.restore()
      win.base.show()
      win.base.focus()
    }
    openFilesFromArgv(argv)
  })

  app.on('open-file', (event, filePath) => {
    event.preventDefault()
    openFilesFromArgv([process.argv[0], filePath])
  })

  app.whenReady().then(() => {
    bootstrap()

    app.on('activate', () => {
      if (ctx.windows.size === 0) ctx.createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (store) store.flush()
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', () => {
    if (downloads) downloads.persistActive()
    if (store) store.flush()
    if (telemetry) telemetry.close()
    if (safeBrowsing) safeBrowsing.close()
  })
}
