'use strict'

const { contextBridge, ipcRenderer, invoke } = require('electron')

const send = (channel, payload) => ipcRenderer.send(channel, payload)
const on = (channel, cb) => ipcRenderer.on(channel, (_event, payload) => cb(payload))

contextBridge.exposeInMainWorld('nexora', {
  ready: () => send('chrome:ready'),
  setHeight: (height) => send('chrome:height', height),
  setSidebar: (width) => send('chrome:sidebar', width),

  createTab: (arg) => send('chrome:tab-create', arg || {}),
  closeTab: (id) => send('chrome:tab-close', id),
  selectTab: (id) => send('chrome:tab-select', id),
  reorderTabs: (ids) => send('chrome:tab-reorder', ids),
  tabMenu: (arg) => send('chrome:tab-context', arg),
  muteTab: (id) => send('chrome:tab-mute', id),
  createGroup: (arg) => send('chrome:group-create', arg || {}),
  assignGroup: (arg) => send('chrome:group-assign', arg || {}),
  updateGroup: (id, patch) => send('chrome:group-update', { id, patch: patch || {} }),
  removeGroup: (id, closeTabs) => send('chrome:group-remove', { id, closeTabs: !!closeTabs }),
  groupMenu: (arg) => send('chrome:group-menu', arg || {}),

  nav: (action) => send('chrome:nav', action),
  go: (input) => send('chrome:go', input),
  focusOmnibox: () => send('chrome:focus-omnibox'),

  omniboxQuery: (arg) => send('chrome:omnibox-query', arg),
  omniboxSelect: (index) => send('chrome:omnibox-select', index),
  omniboxAccept: (arg) => send('chrome:omnibox-accept', arg),
  omniboxHide: () => send('chrome:omnibox-hide'),

  runtime: {
    id: () => Promise.resolve('nexora'),
    getManifest: (id) => invoke('chrome:extensions-runtime-manifest', id),
    getURL: (arg) => invoke('chrome:extensions-runtime-get-url', arg || {}),
    getTheme: (id) => invoke('chrome:extensions-runtime-theme', id),
    getBackground: (id) => invoke('chrome:extensions-runtime-background', id),
    lastError: null
  },

  toggleBookmark: () => send('chrome:bookmark-toggle'),
  openBookmarks: () => send('chrome:bookmarks-open'),
  openHistory: () => send('chrome:history-open'),
  openDownloads: () => send('chrome:downloads-open'),
  openArchives: () => send('chrome:archives-open'),
  openArchiveFile: (filePath) => send('chrome:archive-open', filePath),
  openSettings: () => send('chrome:settings-open'),
  openExtensions: () => send('chrome:extensions-open'),
  openAdblock: () => send('chrome:adblock-open'),
  openAI: () => send('chrome:ai-open'),
  openSync: () => send('chrome:sync-open'),
  openApps: () => send('chrome:apps-open'),
  openDevtools: () => send('chrome:devtools-open'),
  openProcesses: () => send('chrome:processes-open'),
  openDiagnostics: () => send('chrome:diagnostics-open'),
  toggleSplit: () => send('chrome:split-toggle'),

  openProfiles: () => send('chrome:profiles-open'),
  openImport: () => send('chrome:import-open'),
  openPasswords: () => send('chrome:passwords-open'),
  openPermissions: () => send('chrome:permissions-open'),
  openSessions: () => send('chrome:sessions-open'),
  openTranslate: () => send('chrome:translate-open'),
  openShortcuts: () => send('chrome:shortcuts-open'),
  toggleReader: () => send('chrome:reader-toggle'),
  printPreview: () => send('chrome:print-preview'),
  saveWorkspace: () => send('chrome:workspace-save'),
  openSession: (id) => send('chrome:session-open', id),
  openUrls: (urls) => send('chrome:tab-open-urls', urls),
  installExtension: () => send('chrome:extensions-install'),
  checkExtensionUpdates: () => send('chrome:extensions-updates'),
  checkPwaUpdates: () => send('chrome:pwa-updates'),
  precachePwa: () => send('chrome:pwa-precache'),
  installPwa: (url) => send('chrome:pwa-install-url', url),

  updateCheck: () => send('update:check'),
  updateDownload: () => send('update:download'),
  updateInstall: () => send('update:install'),
  requestUpdateStatus: () => send('update:status'),

  menu: (rect) => send('chrome:menu', rect),
  windowAction: (action) => send('chrome:window', action),
  find: (arg) => send('chrome:find', arg),
  zoom: (direction) => send('chrome:zoom', direction),
  setSetting: (key, value) => send('chrome:set-setting', { key, value }),

  onState: (cb) => on('state', cb),
  onSettings: (cb) => on('settings', cb),
  onSuggestions: (cb) => on('suggestions', cb),
  onFindResult: (cb) => on('find-result', cb),
  onFindOpen: (cb) => on('find-open', cb),
  onGroupRename: (cb) => on('group-rename', cb),
  onUpdateStatus: (cb) => on('update-status', cb),
  onToast: (cb) => on('toast', cb),
  onFocusOmnibox: (cb) => on('focus-omnibox', cb),
  onRequestUrl: (cb) => on('request-url', cb)
})

/* --------------------------- chrome.* köprüsü --------------------------- */
const chromeCall = {
  tabs: (method, args) => invoke('chrome:tabs', { method, args }),
  storage: (method, args) => invoke('chrome:storage', { method, args }),
  runtime: (method, args) => invoke('chrome:runtime', { method, args }),
  action: (method, args) => invoke('chrome:action', { method, args }),
  contextMenus: (method, args) => invoke('chrome:context-menus', { method, args }),
  scripting: (method, args) => invoke('chrome:scripting', { method, args }),
  webNavigation: (method, args) => invoke('chrome:web-navigation', { method, args }),
  webRequest: (method, args) => invoke('chrome:web-request', { method, args }),
  permissions: (method, args) => invoke('chrome:permissions', { method, args }),
  sidePanel: (method, args) => invoke('chrome:side-panel', { method, args }),
  offscreen: (method, args) => invoke('chrome:offscreen', { method, args }),
  declarativeNetRequest: (method, args) => invoke('chrome:dnr', { method, args })
}

const chromeStorageArea = (area) => ({
  get: (keys) => chromeCall.storage('get', [area, keys]),
  set: (items) => chromeCall.storage('set', [area, items]),
  remove: (keys) => chromeCall.storage('remove', [area, keys]),
  clear: () => chromeCall.storage('clear', [area])
})

const chromeBridge = {
  tabs: {
    query: (query) => chromeCall.tabs('query', [query || {}]),
    get: (tabId) => chromeCall.tabs('get', [tabId]),
    create: (props) => chromeCall.tabs('create', [props || {}]),
    update: (tabId, props) => chromeCall.tabs('update', [tabId, props || {}]),
    remove: (tabIds) => chromeCall.tabs('remove', [tabIds]),
    reload: (tabId) => chromeCall.tabs('reload', [tabId]),
    duplicate: (tabId) => chromeCall.tabs('duplicate', [tabId]),
    discard: (tabId) => chromeCall.tabs('discard', [tabId])
  },
  storage: { local: chromeStorageArea('local'), session: chromeStorageArea('session') },
  runtime: {
    id: 'nexora',
    lastError: null,
    getManifest: () => chromeCall.runtime('getManifest', []),
    getURL: (path) => chromeCall.runtime('getURL', [path]),
    getPlatformInfo: () => chromeCall.runtime('getPlatformInfo', [])
  },
  action: {
    setBadgeText: (details) => chromeCall.action('setBadgeText', [details || {}]),
    setBadgeBackgroundColor: (details) => chromeCall.action('setBadgeBackgroundColor', [details || {}]),
    setTitle: (details) => chromeCall.action('setTitle', [details || {}]),
    setIcon: (details) => chromeCall.action('setIcon', [details || {}]),
    getState: () => chromeCall.action('getState', [])
  },
  contextMenus: {
    create: (props) => chromeCall.contextMenus('create', [props || {}]),
    update: (id, props) => chromeCall.contextMenus('update', [id, props || {}]),
    remove: (id) => chromeCall.contextMenus('remove', [id]),
    removeAll: () => chromeCall.contextMenus('removeAll', []),
    list: () => chromeCall.contextMenus('list', [])
  },
  scripting: {
    executeScript: (injection) => chromeCall.scripting('executeScript', [injection || {}]),
    insertCSS: (injection) => chromeCall.scripting('insertCSS', [injection || {}]),
    removeCSS: (injection) => chromeCall.scripting('removeCSS', [injection || {}])
  },
  webNavigation: {
    getFrame: (details) => chromeCall.webNavigation('getFrame', [details || {}]),
    getAllFrames: (details) => chromeCall.webNavigation('getAllFrames', [details || {}])
  },
  webRequest: {
    addListener: () => chromeCall.webRequest('addListener', []),
    removeListener: () => chromeCall.webRequest('removeListener', [])
  },
  permissions: {
    getAll: () => chromeCall.permissions('getAll', []),
    contains: (query) => chromeCall.permissions('contains', [query || {}]),
    request: (query) => chromeCall.permissions('request', [query || {}]),
    remove: (query) => chromeCall.permissions('remove', [query || {}])
  },
  sidePanel: {
    setOptions: (options) => chromeCall.sidePanel('setOptions', [options || {}]),
    getOptions: () => chromeCall.sidePanel('getOptions', []),
    setPanelBehavior: (behavior) => chromeCall.sidePanel('setPanelBehavior', [behavior || {}]),
    open: () => chromeCall.sidePanel('open', []),
    close: () => chromeCall.sidePanel('close', [])
  },
  offscreen: {
    createDocument: (options) => chromeCall.offscreen('createDocument', [options || {}]),
    closeDocument: (id) => chromeCall.offscreen('closeDocument', [id]),
    hasDocument: () => chromeCall.offscreen('hasDocument', []),
    sendMessage: (id, message) => chromeCall.offscreen('sendMessage', [id, message])
  },
  declarativeNetRequest: {
    updateSessionRules: (options) => chromeCall.declarativeNetRequest('updateSessionRules', [options || {}]),
    getSessionRules: () => chromeCall.declarativeNetRequest('getSessionRules', []),
    updateDynamicRules: (options) => chromeCall.declarativeNetRequest('updateDynamicRules', [options || {}]),
    getDynamicRules: () => chromeCall.declarativeNetRequest('getDynamicRules', []),
    isRegexSupported: (options) => chromeCall.declarativeNetRequest('isRegexSupported', [options || {}])
  }
}

/* Chromium zaten window.chrome tanımlıyorsa çakışmayı yut; her durumda
   nexoraChrome takma adı kullanılabilir. */
try { contextBridge.exposeInMainWorld('chrome', chromeBridge) } catch { /* window.chrome zaten var */ }
contextBridge.exposeInMainWorld('nexoraChrome', chromeBridge)
