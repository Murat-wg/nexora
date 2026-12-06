'use strict'

const { contextBridge, ipcRenderer, webUtils } = require('electron')

let internal = false
try {
  internal = location.protocol === 'nexora:'
} catch {
  internal = false
}

const invoke = (channel, payload) => ipcRenderer.invoke(channel, payload)
const on = (channel, cb) => ipcRenderer.on(channel, (_e, payload) => cb(payload))

if (internal) {
  contextBridge.exposeInMainWorld('nexora', {
    internal: true,
    platform: process.platform,

    settings: {
      get: () => invoke('internal:settings'),
      set: (key, value) => invoke('internal:set-setting', { key, value })
    },

    setup: {
      status: () => invoke('internal:setup:status'),
      plan: (arg) => invoke('internal:setup:plan', arg || {}),
      apply: (arg) => invoke('internal:setup:apply', arg || {}),
      skip: () => invoke('internal:setup:skip')
    },

    fileAssoc: {
      status: () => invoke('internal:file-assoc:status'),
      set: (enabled) => invoke('internal:file-assoc:set', !!enabled)
    },

    drm: {
      status: () => invoke('internal:drm:status')
    },

    defaultBrowser: {
      status: () => invoke('internal:default-browser:status'),
      set: (enabled) => invoke('internal:default-browser:set', !!enabled),
      openSettings: () => invoke('internal:default-browser:open-settings')
    },

    telemetry: {
      status: () => invoke('internal:telemetry:status'),
      logs: (limit) => invoke('internal:telemetry:logs', limit),
      reports: () => invoke('internal:telemetry:reports'),
      send: () => invoke('internal:telemetry:send'),
      clearLogs: () => invoke('internal:telemetry:clear-logs'),
      clearReports: () => invoke('internal:telemetry:clear-reports')
    },

    history: {
      list: (query) => invoke('internal:history:list', query || ''),
      remove: (id) => invoke('internal:history:remove', id),
      removeURL: (url) => invoke('internal:history:remove-url', url),
      clear: () => invoke('internal:history:clear')
    },

    bookmarks: {
      list: () => invoke('internal:bookmarks:list'),
      add: (bookmark) => invoke('internal:bookmarks:add', bookmark),
      update: (bookmark) => invoke('internal:bookmarks:update', bookmark),
      remove: (id) => invoke('internal:bookmarks:remove', id),
      importJSON: () => invoke('internal:pick-json')
    },

    downloads: {
      list: () => invoke('internal:downloads:list'),
      action: (action, id, value) => invoke('internal:downloads:action', { action, id, value }),
      mirrors: (url) => invoke('internal:downloads:mirrors', { url }),
      setMirrors: (url, mirrors) => invoke('internal:downloads:action', { action: 'mirrors', url, mirrors }),
      schedule: (id, at) => invoke('internal:downloads:action', { action: 'schedule', id, at }),
      speedHistory: (id) => invoke('internal:downloads:speed-history', { id }),
      category: (filename, mime) => invoke('internal:downloads:category', { filename, mime }),
      autoRetry: (id) => invoke('internal:downloads:action', { action: 'auto-retry', id }),
      tcpStatus: () => invoke('internal:downloads:tcp-status')
    },

    archives: {
      list: () => invoke('internal:archives:list'),
      open: () => invoke('internal:archives:open'),
      inspect: (filePath) => invoke('internal:archives:inspect', filePath),
      read: (filePath, entry) => invoke('internal:archives:read', { path: filePath, entry }),
      extract: (filePath, entries) => invoke('internal:archives:extract', { path: filePath, entries }),
      reveal: (filePath) => invoke('internal:archives:reveal', filePath),
      remove: (filePath) => invoke('internal:archives:remove', filePath),
      clear: () => invoke('internal:archives:clear'),
      pathForFile: (file) => {
        try {
          return webUtils.getPathForFile(file) || file.path || null
        } catch {
          return file && file.path ? file.path : null
        }
      }
    },

    file: {
      info: (filePath) => invoke('internal:file:info', filePath),
      show: (filePath) => invoke('internal:file:show', filePath),
      system: (filePath) => invoke('internal:file:system', filePath)
    },

    safeBrowsing: {
      status: () => invoke('internal:safe-browsing:status'),
      refresh: () => invoke('internal:safe-browsing:refresh'),
      check: (url) => invoke('internal:safe-browsing:check', url),
      continue: (url) => invoke('internal:safe-browsing:continue', url)
    },

    adblock: {
      status: () => invoke('internal:adblock:status'),
      setEnabled: (value) => invoke('internal:adblock:set', !!value),
      addAllow: (domain) => invoke('internal:adblock:add-allow', domain),
      removeAllow: (domain) => invoke('internal:adblock:remove-allow', domain),
      addFilter: (rule) => invoke('internal:adblock:add-filter', rule),
      removeFilter: (rule) => invoke('internal:adblock:remove-filter', rule),
      resetStats: () => invoke('internal:adblock:reset'),
      test: (url) => invoke('internal:adblock:test', url)
    },

    ai: {
      status: () => invoke('internal:ai:status'),
      configure: (patch) => invoke('internal:ai:configure', patch || {}),
      page: () => invoke('internal:ai:page'),
      ask: (arg) => invoke('internal:ai:ask', arg || {}),
      clear: () => invoke('internal:ai:clear')
    },

    sync: {
      status: () => invoke('internal:sync:status'),
      configure: (patch) => invoke('internal:sync:configure', patch || {}),
      run: () => invoke('internal:sync:run'),
      pickFolder: () => invoke('internal:sync:pick-folder'),
      export: () => invoke('internal:sync:export'),
      import: () => invoke('internal:sync:import'),
      conflicts: () => invoke('internal:sync:conflicts'),
      resolve: (id, choice) => invoke('internal:sync:resolve', { id, choice }),
      exportEncrypted: (password) => invoke('internal:sync:export-encrypted', password),
      importEncrypted: (password) => invoke('internal:sync:import-encrypted', password)
    },

    profiles: {
      list: () => invoke('internal:profiles:list'),
      current: () => invoke('internal:profiles:current'),
      create: (name) => invoke('internal:profiles:create', name),
      rename: (id, name) => invoke('internal:profiles:rename', { id, name }),
      remove: (id) => invoke('internal:profiles:remove', id),
      activate: (id) => invoke('internal:profiles:activate', id)
    },

    import: {
      detect: (provider) => invoke('internal:import:detect', provider),
      bookmarks: (provider) => invoke('internal:import:bookmarks', provider),
      history: (provider) => invoke('internal:import:history', provider),
      sessions: (provider) => invoke('internal:import:sessions', provider),
      applySessions: (urls) => invoke('internal:import:apply-sessions', urls),
      applySession: (session, open, skipped) => invoke('internal:import:apply-session', { session, open: !!open, skipped })
    },

    passwords: {
      available: () => invoke('internal:passwords:available'),
      list: () => invoke('internal:passwords:list'),
      find: (origin) => invoke('internal:passwords:find', origin),
      reveal: (id) => invoke('internal:passwords:reveal', id),
      save: (entry) => invoke('internal:passwords:save', entry || {}),
      remove: (id) => invoke('internal:passwords:remove', id),
      clear: () => invoke('internal:passwords:clear')
    },

    permissions: {
      list: () => invoke('internal:permissions:list'),
      set: (arg) => invoke('internal:permissions:set', arg || {}),
      remove: (arg) => invoke('internal:permissions:remove', arg || {}),
      clear: () => invoke('internal:permissions:clear')
    },

    sessions: {
      list: () => invoke('internal:sessions:list'),
      save: (name) => invoke('internal:sessions:save', name),
      open: (id) => invoke('internal:sessions:open', id),
      rename: (id, name) => invoke('internal:sessions:rename', { id, name }),
      remove: (id) => invoke('internal:sessions:remove', id),
      export: (id) => invoke('internal:sessions:export', id),
      import: (text) => invoke('internal:sessions:import', text)
    },

    translate: {
      languages: () => invoke('internal:translate:languages'),
      detect: (text) => invoke('internal:translate:detect', text),
      translate: (text, target) => invoke('internal:translate:translate', { text, target })
    },

    apps: {
      list: () => invoke('internal:pwa:list'),
      install: (url) => invoke('internal:pwa:install', url),
      remove: (id) => invoke('internal:pwa:remove', id),
      launch: (id) => invoke('internal:pwa:launch', id),
      checkUpdates: (id) => invoke('internal:pwa:check-updates', id),
      applyUpdate: (id) => invoke('internal:pwa:apply-update', id),
      precache: (id) => invoke('internal:pwa:precache', id),
      cacheStatus: (id) => invoke('internal:pwa:cache-status', id)
    },

    devtools: {
      logs: () => invoke('internal:devtools:logs'),
      clear: () => invoke('internal:devtools:clear'),
      open: () => invoke('internal:devtools:open'),
      clearCache: () => invoke('internal:devtools:clear-cache'),
      gpu: () => invoke('internal:devtools:gpu')
    },

    processes: {
      list: () => invoke('internal:processes:list'),
      security: () => invoke('internal:processes:security'),
      reloadTab: (id) => invoke('internal:processes:reload', id)
    },

    pickPath: () => invoke('internal:pick-path'),
    pickFolder: () => invoke('internal:pick-folder'),

    extensions: {
      list: () => invoke('internal:extensions:list'),
      catalog: () => invoke('internal:extensions:catalog'),
      refreshCatalog: () => invoke('internal:extensions:refresh-catalog'),
      installStore: (id) => invoke('internal:extensions:install-store', id),
      removeStore: (id) => invoke('internal:extensions:remove-store', id),
      add: () => invoke('internal:extensions:add'),
      remove: (id) => invoke('internal:extensions:remove', id),
      reload: (id) => invoke('internal:extensions:reload', id),
      toggle: (id, enabled) => invoke('internal:extensions:toggle', { id, enabled }),
      reveal: (id) => invoke('internal:extensions:reveal', id),
      installFile: () => invoke('internal:extensions:install-file'),
      checkUpdates: () => invoke('internal:extensions:check-updates'),
      installUpdate: (id) => invoke('internal:extensions:install-update', id)
    },
    runtime: {
      getManifest: (id) => invoke('internal:extensions:runtime-manifest', id),
      getURL: (arg) => invoke('internal:extensions:runtime-get-url', arg || {}),
      getTheme: (id) => invoke('internal:extensions:runtime-theme', id),
      getBackground: (id) => invoke('internal:extensions:runtime-background', id)
    },
    nativeMessaging: {
      list: () => invoke('internal:native-messaging:list'),
      setEnabled: (value) => invoke('internal:native-messaging:set-enabled', value),
      register: () => invoke('internal:native-messaging:register'),
      remove: (name) => invoke('internal:native-messaging:remove', name),
      openFolder: () => invoke('internal:native-messaging:open-folder')
    },

    ntp: () => invoke('internal:ntp'),
    normalize: (text) => invoke('internal:normalize', text),
    open: (url, newTab) => invoke('internal:open', { url, newTab: !!newTab }),
    clearData: (options) => invoke('internal:clear-data', options),
    http: {
      request: (options) => invoke('internal:http:request', options)
    },
    shell: (action, target) => invoke('internal:shell', { action, target }),
    appInfo: () => invoke('internal:shell', { action: 'app-info' }),

    onDownloads: (cb) => on('internal:downloads', cb),
    onArchives: (cb) => on('internal:archives', cb),
    onExtensions: (cb) => on('internal:extensions', cb),
    onCatalog: (cb) => on('internal:extensions-catalog', cb),
    onSettingsChanged: (cb) => on('internal:settings-changed', cb),
    onSafeBrowsing: (cb) => on('internal:safe-browsing', cb),
    onAdblock: (cb) => on('internal:adblock', cb),
    onAI: (cb) => on('internal:ai', cb),
    onSync: (cb) => on('internal:sync', cb),
    onApps: (cb) => on('internal:apps', cb),
    onLogs: (cb) => on('internal:log', cb),
    onProcesses: (cb) => on('internal:processes', cb)
  })
} else {
  /* Yalnızca http(s) sayfalarında otomatik doldurma köprüsü. Origin doğrulaması
     ana süreçte yapılır; sayfa kendi origin'i dışındaki kayıtları istese bile alamaz. */
  contextBridge.exposeInMainWorld('nexoraWeb', {
    credentials: {
      find: (origin) => invoke('web:credentials:find', origin),
      save: (entry) => invoke('web:credentials:save', entry || {})
    },
    /* EME/DRM bildirimi: ana süreç yalnızca http(s) origin'i ve bilgi
       çubuğu gösterilmiş sayfaları kabul eder. */
    drm: {
      report: (keySystem) => invoke('web:drm:report', String(keySystem || '')),
      openExternal: (url) => invoke('web:drm:open-external', String(url || ''))
    }
  })
}
