'use strict'

const path = require('node:path')
const fs = require('node:fs')
const { pathToFileURL, fileURLToPath } = require('node:url')
const {
  BaseWindow,
  WebContentsView,
  BrowserWindow,
  Menu,
  app,
  shell,
  dialog,
  nativeTheme,
  clipboard,
  screen,
  session
} = require('electron')

const {
  normalizeInput,
  isInternalURL,
  prettyURL,
  hostOf,
  engineInfo,
  extractSuggestions,
  buildSearchURL,
  SEARCH_ENGINES
} = require('./util')
const drm = require('./drm')
const httpsFirst = require('./https-first')
const memorySaver = require('./memory-saver')
const pageTranslate = require('./page-translate')
const bookmarkTree = require('./bookmarks')
const { normalizeTarget } = require('./translate')
const {
  READER_CSS,
  READER_BAR_SCRIPT,
  READER_TEARDOWN_SCRIPT,
  readerTtsScript
} = require('./reader')

const ROOT = path.join(__dirname, '..')
const CHROME_PRELOAD = path.join(ROOT, 'preload', 'chrome.js')
const SUGGEST_PRELOAD = path.join(ROOT, 'preload', 'suggest.js')
const INTERNAL_PRELOAD = path.join(ROOT, 'preload', 'internal.js')
const CHROME_HTML = path.join(ROOT, 'renderer', 'index.html')
const SUGGEST_HTML = path.join(ROOT, 'renderer', 'suggest.html')
const ICON = path.join(ROOT, '..', 'assets', 'icon.png')

const FIND_CSS = `
::highlight(nexora-find) {
  background-color: rgba(255, 214, 0, 0.45);
  color: inherit;
}
::highlight(nexora-find-active) {
  background-color: #ff9632;
  color: #1c1400;
}
`

/* Okuyucu modu CSS'i ve sesli okuma betikleri `reader.js` içinde tutulur. */

/* Otomatik doldurma betiği sabit ve kısa tutulur; hiçbir değer günlüğe yazılmaz. */
function buildAutofillScript(saveEnabled) {
  return `(() => {
  const FLAG = Symbol.for('nexora.autofill');
  if (window[FLAG]) return;
  window[FLAG] = true;
  const bridge = window.nexoraWeb && window.nexoraWeb.credentials;
  if (!bridge || typeof bridge.find !== 'function') return;
  const SAVE_ENABLED = ${saveEnabled ? 'true' : 'false'};
  const set = (el, value) => {
    if (!el || typeof value !== 'string' || !value) return;
    try {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, value);
    } catch { el.value = value; }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const passIn = (form) => form && form.querySelector ? form.querySelector('input[type=password]') : null;
  document.addEventListener('focusin', (event) => {
    const el = event.target;
    if (!el || el.tagName !== 'INPUT' || !/^(text|email|username)$/i.test(el.type)) return;
    const form = el.form || (el.closest && el.closest('form'));
    const pass = passIn(form);
    if (!pass) return;
    Promise.resolve()
      .then(() => bridge.find(location.origin))
      .then((found) => {
        const list = Array.isArray(found) ? found : (found && Array.isArray(found.items) ? found.items : []);
        if (list.length !== 1) return;
        const cred = list[0] || {};
        const username = cred.username || cred.user || '';
        const password = cred.password || '';
        if (!username || !password) return;
        if (!el.value) set(el, username);
        if (!pass.value) set(pass, password);
      })
      .catch(() => {});
  });
  if (SAVE_ENABLED && typeof bridge.save === 'function') {
    document.addEventListener('submit', (event) => {
      const form = event.target;
      if (!form || !form.querySelector) return;
      const pass = passIn(form);
      if (!pass || !pass.value) return;
      const user = form.querySelector('input[type=text], input[type=email], input[type=username]');
      if (!user || !user.value) return;
      Promise.resolve(bridge.save({ username: user.value, password: pass.value })).catch(() => {});
    }, true);
  }
})()`
}

const GROUP_COLORS = [
  { key: 'blue', label: 'Mavi', value: '#4c8dff' },
  { key: 'green', label: 'Yeşil', value: '#3ecf8e' },
  { key: 'yellow', label: 'Sarı', value: '#e0b341' },
  { key: 'orange', label: 'Turuncu', value: '#f59e42' },
  { key: 'pink', label: 'Pembe', value: '#f472b6' },
  { key: 'purple', label: 'Mor', value: '#a78bfa' },
  { key: 'cyan', label: 'Turkuaz', value: '#22d3ee' },
  { key: 'gray', label: 'Gri', value: '#94a3b8' }
]

function groupColor(key) {
  return GROUP_COLORS.find((c) => c.key === key) || GROUP_COLORS[0]
}

// Chromium'un findInPage'si WebContentsView'larda sonuç üretmediği için
// bulma işlemi sayfaya enjekte edilen CSS Custom Highlight API betiğiyle yapılır.
function buildFindScript(text, direction, rebuild) {
  const query = JSON.stringify(text)
  const dir = JSON.stringify(direction)
  return `(() => {
  const QUERY = ${query};
  const DIR = ${dir};
  const REBUILD = ${rebuild ? 'true' : 'false'};
  const st = window.__nexoraFindState || (window.__nexoraFindState = { ranges: [], index: 0, query: '' });

  const supported = !!(window.CSS && CSS.highlights && window.Highlight);

  const clear = () => {
    if (supported) {
      CSS.highlights.delete('nexora-find');
      CSS.highlights.delete('nexora-find-active');
    }
    st.ranges = [];
    st.index = 0;
    st.query = '';
  };
  window.__nexoraFindClear = clear;

  if (!QUERY) {
    clear();
    return { matches: 0, active: 0 };
  }

  const fold = (str, tr) => {
    let out = '';
    const map = [];
    for (let i = 0; i < str.length; i++) {
      const piece = tr ? str[i].toLocaleLowerCase('tr') : str[i].toLowerCase();
      for (let k = 0; k < piece.length; k++) {
        out += piece[k];
        map.push(i);
      }
    }
    return { out, map };
  };

  const qDefault = fold(QUERY, false).out;
  const qTurkish = fold(QUERY, true).out;

  if (REBUILD || st.query !== QUERY) {
    st.ranges = [];
    st.index = 0;
    st.query = QUERY;
    const body = document.body || document.documentElement;
    if (body) {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const el = node.parentElement;
          if (!el || !node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
          const tag = el.tagName;
          if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEXTAREA' ||
              tag === 'INPUT' || tag === 'SELECT' || tag === 'OPTION') return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        }
      });
      const seen = new Set();
      let node;
      let scanned = 0;
      outer: while ((node = walker.nextNode())) {
        if (++scanned > 60000) break;
        const textValue = node.nodeValue;
        for (const tr of [false, true]) {
          const folded = fold(textValue, tr);
          const q = tr ? qTurkish : qDefault;
          if (!q) continue;
          let pos = 0;
          let hit;
          while ((hit = folded.out.indexOf(q, pos)) >= 0) {
            const start = folded.map[hit];
            const end = folded.map[hit + q.length - 1] + 1;
            pos = hit + Math.max(1, q.length);
            if (start == null || end == null || end <= start) continue;
            const key = start + ':' + end;
            if (seen.has(key)) continue;
            const el = node.parentElement;
            if (el && (el.offsetParent === null && getComputedStyle(el).position !== 'fixed' && el.getClientRects().length === 0)) continue;
            seen.add(key);
            const range = document.createRange();
            range.setStart(node, start);
            range.setEnd(node, end);
            st.ranges.push(range);
            if (st.ranges.length >= 2000) break outer;
          }
        }
      }
    }
  } else if (st.ranges.length) {
    const n = st.ranges.length;
    st.index = ((st.index + (DIR === 'prev' ? -1 : 1)) % n + n) % n;
  }

  const n = st.ranges.length;
  if (st.index >= n) st.index = 0;

  if (supported && n) {
    CSS.highlights.set('nexora-find', new Highlight(...st.ranges));
    CSS.highlights.set('nexora-find-active', new Highlight(st.ranges[st.index]));
  } else {
    clear();
  }

  if (n) {
    try {
      const range = st.ranges[st.index];
      const rect = range.getBoundingClientRect();
      if (rect.width || rect.height) {
        const visible = rect.bottom > 0 && rect.top < window.innerHeight;
        if (!visible) {
          const el = range.startContainer.parentElement;
          if (el) el.scrollIntoView({ block: 'center', inline: 'nearest' });
        }
      }
    } catch {}
  }

  return { matches: n, active: n ? st.index + 1 : 0 };
})()`
}


let nextTabId = 1

function safeIcon() {
  try {
    return fs.existsSync(ICON) ? ICON : undefined
  } catch {
    return undefined
  }
}

function navState(wc) {
  try {
    if (wc.navigationHistory) {
      return { back: wc.navigationHistory.canGoBack(), forward: wc.navigationHistory.canGoForward() }
    }
  } catch {
    /* yoksay */
  }
  try {
    return { back: wc.canGoBack(), forward: wc.canGoForward() }
  } catch {
    return { back: false, forward: false }
  }
}

function titleFromURL(url) {
  if (!url) return 'Yeni sekme'
  if (isInternalURL(url)) {
    const names = {
      newtab: 'Yeni sekme',
      settings: 'Ayarlar',
      history: 'Geçmiş',
      bookmarks: 'Yer imleri',
      downloads: 'İndirmeler',
      error: 'Sayfa yüklenemedi',
      about: 'Nexora hakkında'
    }
    try {
      return names[new URL(url).hostname] || 'Nexora'
    } catch {
      return 'Nexora'
    }
  }
  return prettyURL(url)
}

class NexoraWindow {
  constructor(ctx, opts = {}) {
    this.ctx = ctx
    this.store = ctx.store
    this.incognito = !!opts.incognito
    this.appMode = !!opts.appMode
    this.appName = opts.appName || ''
    this.appScope = opts.appScope || null
    this.tabs = new Map()
    this.activeId = null
    this.splitId = null
    this.ignoreSplitFocus = null
    this.closedTabs = []
    this.groups = new Map()
    this.groupCounter = 0
    this.chromeHeight = 82
    /* Dikey sekme şeridi açıkken chrome görünümü tüm pencereyi kaplar;
       içerik bu genişlik kadar sağdan başlar. */
    this.sidebarWidth = 0
    this.htmlFullscreen = false
    this.closing = false
    this.destroyed = false
    this.suggestions = []
    this.suggestToken = 0
    this.findQuery = ''
    this.findOpen = false
    this.initialUrl = opts.url || null
    /* HTTPS önceliğinde başarısız olan alan adları oturum boyunca HTTP'de
       kalır; güvenli gezinme "Yine de aç" kararları da pencere bazlıdır. */
    this.httpsFallbacks = new Set()
    this.httpsFallbackNotified = new Set()
    /* Gizli pencerelerde kalıcı istisnalar kullanılmaz; yalnızca bu pencere
       için bellek içi istisna tutulur. */
    this.httpsFirstMem = []
    this.safeBrowsingBypass = new Set()
    /* Çökme kurtarma: son çökmeler süreç sayfasında ve tanılamada görünür. */
    this.crashTotal = 0
    this.lastCrash = null

    const partition = ctx.profile && ctx.profile.partition ? ctx.profile.partition : 'persist:nexora'
    this.session = this.incognito
      ? session.fromPartition('nexora-incognito-' + Date.now().toString(36))
      : session.fromPartition(partition)
    ctx.attachSession(this.session, this.incognito)

    const saved = this.incognito ? null : this.store.get('windowBounds')
    const bounds = { ...(opts.bounds || saved || {}) }
    const openWindows = ctx.windows ? ctx.windows.size : 0
    if (openWindows > 0) {
      const shift = 26 * openWindows
      bounds.x = (typeof bounds.x === 'number' ? bounds.x : 96) + shift
      bounds.y = (typeof bounds.y === 'number' ? bounds.y : 64) + shift
    }
    this.base = new BaseWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width || 1320,
      height: bounds.height || 860,
      minWidth: 560,
      minHeight: 400,
      frame: false,
      show: false,
      backgroundColor: '#0b0c10',
      title: this.appMode ? this.appName : this.incognito ? 'Nexora — Gizli' : 'Nexora',
      icon: safeIcon(),
      autoHideMenuBar: true
    })
    this.base.__nexora = true

    if (opts.maximized || (saved && saved.maximized)) {
      this.base.maximize()
    }

    this.chromeView = new WebContentsView({
      webPreferences: {
        preload: CHROME_PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false
      }
    })
    this.chromeView.setBackgroundColor('#0b0c10')
    this.base.contentView.addChildView(this.chromeView)
    this.chromeWc = this.chromeView.webContents
    this.chromeWc.setWindowOpenHandler(() => ({ action: 'deny' }))
    this.chromeWc.on('did-finish-load', () => this.onChromeReady())
    this.chromeWc.on('render-process-gone', () => {
      try {
        this.chromeView.webContents.reload()
      } catch {
        /* yoksay */
      }
    })
    if (ctx.wireShortcuts) ctx.wireShortcuts(this.chromeWc, this)

    const query = this.incognito ? '?private=1' : ''
    this.chromeWc.loadFile(CHROME_HTML, { search: query ? query.slice(1) : undefined }).catch((err) => {
      console.error('[nexora] arayüz yüklenemedi:', err)
    })

    this.wireWindowEvents()
    /* Sekme uykusu: arka planda süresi dolan sekmelerin renderer'ı
       kapatılır; 30 saniyede bir kez taranır. */
    this.sleepTimer = setInterval(() => {
      try {
        this.sweepSleepingTabs()
      } catch (err) {
        console.error('[nexora] sekme uykusu taraması:', err.message)
      }
    }, 30000)
    this.updateLayout()
  }

  /* ------------------------------------------------------------------ */
  /* Pencere                                                            */
  /* ------------------------------------------------------------------ */

  wireWindowEvents() {
    const win = this.base
    win.on('resize', () => this.updateLayout())
    win.on('maximize', () => this.pushState())
    win.on('unmaximize', () => this.pushState())
    win.on('focus', () => this.pushState())
    win.on('blur', () => this.hideSuggestions())
    win.on('minimize', () => this.hideSuggestions())
    win.on('enter-full-screen', () => this.pushState())
    win.on('leave-full-screen', () => this.pushState())
    win.on('close', () => {
      this.closing = true
      this.saveSession()
      this.hideSuggestions()
    })
    win.on('closed', () => {
      this.destroyed = true
      clearInterval(this.sleepTimer)
      for (const tab of this.tabs.values()) {
        try {
          if (tab.wc) tab.wc.close()
        } catch {
          /* yoksay */
        }
      }
      this.tabs.clear()
      if (this.suggestWindow && !this.suggestWindow.isDestroyed()) {
        try {
          this.suggestWindow.destroy()
        } catch {
          /* yoksay */
        }
      }
      this.ctx.windows.delete(this)
      this.ctx.emit('window-closed', this)
    })
  }

  onChromeReady() {
    this.base.show()
    try {
      this.base.focus()
    } catch {
      /* yoksay */
    }
    this.pushState(true)
    if (this.tabs.size > 0) return
    if (this.initialUrl) {
      this.createTab(this.initialUrl)
      this.initialUrl = null
      return
    }
    const startup = this.store.get('settings').startup
    const restore = this.store.get('session')
    let urls = null
    if (!this.incognito && startup === 'restore' && restore && Array.isArray(restore.tabs) && restore.tabs.length) {
      urls = restore.tabs
    }
    if (urls) {
      if (Array.isArray(restore.groups)) {
        for (const group of restore.groups) {
          if (!group || typeof group.id !== 'string') continue
          this.groups.set(group.id, {
            id: group.id,
            name: String(group.name || 'Grup').slice(0, 32),
            color: GROUP_COLORS.some((c) => c.key === group.color) ? group.color : 'blue',
            collapsed: !!group.collapsed
          })
        }
      }
      for (const entry of urls) {
        const url = typeof entry === 'string' ? entry : entry && entry.url
        if (!url) continue
        const tab = this.createTab(url, { background: true })
        if (tab && entry && typeof entry === 'object') {
          if (entry.groupId && this.groups.has(entry.groupId)) tab.groupId = entry.groupId
          if (entry.pinned) tab.pinned = true
        }
      }
      this.pruneGroups()
      const idx = Math.min(Math.max(0, restore.activeIndex || 0), this.tabs.size - 1)
      this.selectTab([...this.tabs.keys()][idx])
    } else {
      this.createTab(this.store.get('settings').newTabUrl || 'nexora://newtab')
    }
  }

  saveSession() {
    if (this.incognito) return
    const tabs = [...this.tabs.values()]
      .filter((t) => t.url && t.url !== 'about:blank')
      .map((t) => ({ url: t.url, groupId: t.groupId || null, pinned: !!t.pinned }))
    const groups = [...this.groups.values()].map((group) => ({
      id: group.id,
      name: group.name,
      color: group.color,
      collapsed: !!group.collapsed
    }))
    const activeIndex = Math.max(0, [...this.tabs.keys()].indexOf(this.activeId))
    const bounds = this.base.getContentBounds()
    this.store.set('session', { tabs, groups, activeIndex, time: Date.now() })
    this.store.set('windowBounds', {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      maximized: this.base.isMaximized()
    })
    this.store.flush()
  }

  updateLayout() {
    if (this.destroyed) return
    const { width, height } = this.base.getContentBounds()
    const sidebar = this.appMode || this.htmlFullscreen ? 0 : this.sidebarWidth
    const chromeH = this.appMode ? 0 : Math.min(Math.max(this.chromeHeight, 44), Math.max(44, Math.floor(height * 0.75)))
    /* Dikey sekmelerde chrome görünümü pencereyi kaplar; içerik onun üstünde
       sağ tarafta konumlanır. Yatay düzende chrome yalnızca üst şerittir. */
    this.chromeView.setBounds(sidebar > 0
      ? { x: 0, y: 0, width, height }
      : { x: 0, y: 0, width, height: chromeH })
    const top = this.htmlFullscreen ? 0 : chromeH
    const left = sidebar
    const contentWidth = Math.max(0, width - left)
    const contentHeight = Math.max(0, height - top)
    const split = this.splitId ? this.tabs.get(this.splitId) : null
    const active = this.activeTab
    if (split && active && split.id !== active.id && !this.htmlFullscreen) {
      const gap = 1
      const leftWidth = Math.floor((contentWidth - gap) / 2)
      const rightWidth = contentWidth - gap - leftWidth
      if (active.view) active.view.setBounds({ x: left, y: top, width: leftWidth, height: contentHeight })
      if (split.view) split.view.setBounds({ x: left + leftWidth + gap, y: top, width: rightWidth, height: contentHeight })
      for (const tab of this.tabs.values()) {
        if (tab.viewAttached && tab.id !== active.id && tab.id !== split.id) {
          tab.view.setBounds({ x: left, y: top, width: contentWidth, height: contentHeight })
        }
      }
    } else {
      for (const tab of this.tabs.values()) {
        if (!tab.viewAttached) continue
        tab.view.setBounds({ x: left, y: this.htmlFullscreen ? 0 : top, width: contentWidth, height: contentHeight })
      }
    }
    this.chromeView.setVisible(!this.appMode && !this.htmlFullscreen)
  }

  /* Uygulama penceresinde kapsam dışı gezinmeler engellenir. */
  inAppScope(url) {
    if (!this.appMode || !this.appScope) return true
    const scopes = Array.isArray(this.appScope) ? this.appScope : [this.appScope]
    if (!scopes.some((scope) => !!String(scope || '').trim())) return true
    const target = String(url || '')
    return scopes.some((scope) => {
      const raw = String(scope || '').trim()
      if (!raw) return false
      try {
        const baseURL = new URL(raw)
        const targetURL = new URL(target)
        if (baseURL.origin !== targetURL.origin) return false
        const base = baseURL.pathname.replace(/\/+$/, '')
        const path = targetURL.pathname
        return path === base || path === base + '/' || path.startsWith(base + '/')
      } catch {
        const base = raw.replace(/\/+$/, '')
        const value = target.replace(/\/+$/, '')
        return value === base || value.startsWith(base + '/')
      }
    })
  }

  ownsWebContents(wc) {
    if (!wc) return false
    if (this.chromeWc && this.chromeWc.id === wc.id) return true
    for (const tab of this.tabs.values()) {
      if (tab.wc && tab.wc.id === wc.id) return true
    }
    return false
  }

  /* Görünmeyen sekmelerin WebContentsView'ini hiyerarşide tutmak, her sekme
     için ayrı bir kompozitör yüzeyi ayırır. Yalnızca etkin (ve bölünmüş
     ekrandaki) görünümleri bağlı tutarak arka plan sekmelerinin renderer
     çalışma kümesini düşürüyoruz; WebContents ve sayfa durumu korunur. */
  attachTabView(tab) {
    if (!tab || tab.viewAttached || this.destroyed || this.closing) return
    /* Uyuyan sekme seçilince önce uyanır (sayfa yeniden yüklenir). */
    if (!tab.view || !tab.wc || tab.wc.isDestroyed()) this.wakeTab(tab)
    if (!tab.view) return
    try {
      this.base.contentView.addChildView(tab.view)
      tab.viewAttached = true
      tab.view.setVisible(true)
    } catch (err) {
      console.error('[nexora] sekme görünümü bağlanamadı:', err.message)
    }
  }

  detachTabView(tab) {
    if (!tab || !tab.viewAttached || !tab.view) return
    try {
      tab.view.setVisible(false)
      this.base.contentView.removeChildView(tab.view)
    } catch (err) {
      console.error('[nexora] sekme görünümü ayrılamadı:', err.message)
    }
    tab.viewAttached = false
  }

  /* ------------------------------------------------------------------ */
  /* Sekme uykusu (bellek tasarrufu)                                    */
  /* ------------------------------------------------------------------ */

  /* Bellek tasarrufu politikası: `tabSleep`, `tabSleepMinutes`,
     `memorySaverMode` (balanced | maximum) ve `memorySaverPressure`. */
  sleepSettings() {
    const settings = this.store.get('settings') || {}
    return memorySaver.resolve(settings)
  }

  /* Sistem belleği kullanımı eşiğin üzerinde mi? (Electron Process API) */
  systemMemoryPressure() {
    try {
      const info = process.getSystemMemoryInfo ? process.getSystemMemoryInfo() : null
      return memorySaver.memoryPressureFromInfo(info)
    } catch {
      return false
    }
  }

  memoryStats() {
    if (this.incognito) return memorySaver.normalizeStats(this.memoryStatsMem)
    return memorySaver.normalizeStats(this.store.get('memorySaverStats'))
  }

  recordMemoryEvent(kind) {
    const stats = memorySaver.nextStats(this.memoryStats(), kind)
    if (this.incognito) {
      this.memoryStatsMem = stats
      return stats
    }
    this.store.set('memorySaverStats', stats)
    this.store.flush()
    return stats
  }

  /* Ayarlar sayfası ve menü için anlık bellek tasarrufu özeti. */
  memorySaverStatus() {
    const config = this.sleepSettings()
    const sleeping = [...this.tabs.values()].filter((tab) => tab.sleeping).length
    const stats = this.memoryStats()
    let system = null
    try {
      const info = process.getSystemMemoryInfo ? process.getSystemMemoryInfo() : null
      if (info && Number(info.total) > 0) {
        const total = Number(info.total)
        const free = Number(info.available != null ? info.available : info.free) || 0
        system = {
          totalKb: total,
          freeKb: free,
          usedPercent: Math.round(((total - free) / total) * 100),
          pressure: memorySaver.memoryPressureFromInfo(info)
        }
      }
    } catch {
      system = null
    }
    const active = this.activeTab()
    const activeUrl = String((active && active.url) || '')
    const activeHost = /^(?:https?|file):/i.test(activeUrl) ? memorySaver.normalizeHost(activeUrl) : ''
    return {
      mode: config.mode,
      label: config.label,
      enabled: config.enabled,
      minutes: config.minutes,
      pressureProtection: config.pressure,
      tabs: this.tabs.size,
      sleeping,
      freedMb: memorySaver.estimateFreedMb(sleeping),
      slept: stats.slept,
      woken: stats.woken,
      lastSleepAt: stats.lastSleepAt,
      lastWakeAt: stats.lastWakeAt,
      system,
      exceptions: this.memorySaverExceptions(),
      activeHost
    }
  }

  /* Elle "şimdi uyut": süre beklemeden uyuyabilen tüm arka plan sekmelerini uyutur. */
  sleepAllEligible() {
    let slept = 0
    for (const tab of [...this.tabs.values()]) {
      if (!this.canSleep(tab)) continue
      if (this.sleepTab(tab)) slept += 1
    }
    if (slept > 0) this.toast(`${slept} arka plan sekmesi uyutuldu`)
    return slept
  }

  resetMemoryStats() {
    if (this.incognito) this.memoryStatsMem = null
    else {
      this.store.set('memorySaverStats', memorySaver.nextStats({}, 'reset'))
      this.store.flush()
    }
    return this.memoryStats()
  }

  /* Uyuması güvenli sekmeler: etkin/bölünmüş değil, sabitlenmiş değil,
     sesli/çökük/yüklenmiyor değil ve uyanınca yeniden yüklenebilen bir
     adres (http, https, file) taşıyor. Dahili `nexora://` sayfaları
     form/oturum durumu taşıdığı için hiç uutmaz. */
  canSleep(tab) {
    if (!tab || tab.sleeping || !tab.wc || tab.wc.isDestroyed()) return false
    if (tab.id === this.activeId || tab.id === this.splitId) return false
    if (tab.viewAttached) return false
    if (tab.pinned || tab.audible || tab.loading || tab.crashed) return false
    const url = String(tab.url || '')
    if (this.isMemorySaverExcepted(url)) return false
    return /^(?:https?|file):/i.test(String(tab.url || ''))
  }

  memorySaverExceptions() {
    if (this.incognito) return memorySaver.normalizeExceptions(this.memorySaverExceptionsMem)
    return memorySaver.normalizeExceptions(this.store.get('memorySaverExceptions'))
  }

  isMemorySaverExcepted(url) {
    return memorySaver.matchesException(url, this.memorySaverExceptions())
  }

  addMemorySaverException(hostOrUrl) {
    const raw = String(hostOrUrl || '').trim()
    if (/^(?:nexora|about|chrome|edge|devtools|data|blob|javascript):/i.test(raw)) {
      return { ok: false, reason: 'Yalnızca web siteleri eklenebilir', exceptions: this.memorySaverExceptions() }
    }
    const result = memorySaver.addException(this.memorySaverExceptions(), hostOrUrl)
    if (!result.ok) return result
    if (this.incognito) this.memorySaverExceptionsMem = result.exceptions
    else {
      this.store.set('memorySaverExceptions', result.exceptions)
      this.store.flush()
    }
    return result
  }

  removeMemorySaverException(hostOrUrl) {
    const result = memorySaver.removeException(this.memorySaverExceptions(), hostOrUrl)
    if (!result.ok) return result
    if (this.incognito) this.memorySaverExceptionsMem = result.exceptions
    else {
      this.store.set('memorySaverExceptions', result.exceptions)
      this.store.flush()
    }
    return result
  }

  /* Arka planda süresi dolan sekmelerin renderer süreçlerini kapatır.
     Etkinlik durumu korunur; sekme seçildiğinde sayfa yeniden yüklenir. */
  sweepSleepingTabs() {
    if (this.destroyed || this.closing || this.appMode) return 0
    const config = this.sleepSettings()
    if (!config.enabled) return 0
    /* İndirme sürerken sekmeler uutmaz: indirme kaynağı WebContents olabilir. */
    if (this.ctx.downloads && typeof this.ctx.downloads.activeCount === 'function' && this.ctx.downloads.activeCount() > 0) return 0
    const pressure = config.pressure && this.systemMemoryPressure()
    const plan = memorySaver.planSleep({
      config,
      now: Date.now(),
      pressure,
      tabs: [...this.tabs.values()]
        .filter((tab) => this.canSleep(tab))
        .map((tab) => ({ id: tab.id, lastActiveAt: tab.lastActiveAt }))
    })
    let slept = 0
    for (const id of plan.ids) {
      const tab = this.tabs.get(id)
      if (tab && this.sleepTab(tab)) slept += 1
    }
    if (slept > 0 && plan.pressure) this.toast(`${slept} sekme bellek baskısı nedeniyle uyutuldu`)
    return slept
  }

  /* Sekmenin WebContentsView'ini ve WebContents'ini kapatır; sekme kaydı,
     başlık, adres, grup, sabitleme ve yakınlaştırma durumu korunur. */
  sleepTab(tab) {
    if (!this.canSleep(tab)) return false
    const wc = tab.wc
    const nav = navState(wc)
    tab.sleeping = true
    tab.sleepAt = Date.now()
    tab.sleepBack = nav.back
    tab.sleepForward = nav.forward
    /* Uyanınca sayfa özgün adresinden yüklenir; çeviri durumu geçersizdir. */
    tab.translated = false
    tab.translateTarget = null
    tab.translateCount = 0
    tab.translating = false
    tab.loading = false
    tab.audible = false
    tab.findCssKey = null
    tab.readerCssKey = null
    tab.reader = false
    this.detachTabView(tab)
    tab.view = null
    tab.wc = null
    /* `destroyed` dinleyicisi tab.wc ile eşleşmediği için sekme kaydı
       kapanan süreçle birlikte silinmez. */
    try {
      wc.close()
    } catch {
      /* yoksay */
    }
    this.recordMemoryEvent('sleep')
    this.pushState()
    return true
  }

  /* Uyuyan sekmeye yeni bir WebContentsView oluşturur ve kayıtlı adresini
     yeniden yükler. Yalnızca seçildiğinde görünüm hiyerarşisine eklenir;
     API erişimiyle uyanan sekme arka planda kalır. */
  wakeTab(tab, opts = {}) {
    if (!tab || this.destroyed || this.closing) return null
    if (tab.wc && !tab.wc.isDestroyed()) return tab.wc
    const view = this.createTabView()
    const wc = this.bindTabView(tab, view)
    const wasSleeping = !!tab.sleeping
    tab.sleeping = false
    tab.sleepAt = null
    tab.lastActiveAt = Date.now()
    view.setVisible(false)
    if (wasSleeping) this.recordMemoryEvent('wake')
    try {
      if (tab.zoom) wc.setZoomLevel(tab.zoom)
      wc.setAudioMuted(!!tab.muted)
    } catch {
      /* yoksay */
    }
    const target = tab.url
    if (target && opts.load !== false) {
      tab.loading = true
      wc.loadURL(target).catch((err) => {
        if (err && err.code !== 'ERR_ABORTED') {
          console.error('[nexora] uyuyan sekme yüklenemedi:', target, err.message)
        }
      })
    }
    this.pushState()
    return wc
  }

  wakeAllSleeping() {
    let count = 0
    for (const tab of [...this.tabs.values()]) {
      if (!tab.sleeping) continue
      if (this.wakeTab(tab)) count += 1
    }
    return count
  }

  get activeTab() {
    return this.tabs.get(this.activeId) || null
  }

  /* ------------------------------------------------------------------ */
  /* Sekmeler                                                           */
  /* ------------------------------------------------------------------ */

  /* Sekme görünümü; yeni sekme ve uyanan uyuyan sekme aynı webPreferences
     ile aynı yolu kullanır. */
  createTabView() {
    return new WebContentsView({
      webPreferences: {
        preload: INTERNAL_PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        /* plugins yalnızca Chromium'un yerleşik PDF görüntüleyicisi için
           açıktır; Flash/NPAPI Chromium 130'da kaldırılmıştır. */
        plugins: true,
        webSecurity: this.store.get('settings').webSecurity !== false,
        nativeWindowOpen: false,
        spellcheck: true,
        session: this.session,
        webviewTag: false,
        safeDialogs: true,
        backgroundThrottling: true
      }
    })
  }

  /* Görünümü sekme kaydına bağlar: süreç takibi, çökme dinleyicisi, kısayollar
     ve sekme olayları. Uyuyan sekme uyanırken de aynı yol kullanılır. */
  bindTabView(tab, view) {
    const wc = view.webContents
    if (this.ctx && this.ctx.knownWebContents) this.ctx.knownWebContents.add(wc)
    if (this.ctx.devtools) this.ctx.devtools.attach(wc)
    wc.on('destroyed', () => {
      try { this.handleWebContentsDestroyed(wc) } catch { /* yoksay */ }
    })
    tab.view = view
    tab.wc = wc
    this.wireTab(tab)
    if (this.ctx.wireShortcuts) this.ctx.wireShortcuts(wc, this)
    return wc
  }

  createTab(url, opts = {}) {
    if (this.closing || this.destroyed) return null
    const id = nextTabId++
    const view = this.createTabView()
    const tab = {
      id,
      view,
      wc: view.webContents,
      title: 'Yeni sekme',
      url: '',
      favicon: null,
      loading: false,
      audible: false,
      muted: false,
      crashed: false,
      zoom: 0,
      findText: '',
      findCssKey: null,
      groupId: opts.groupId || null,
      pinned: !!opts.pinned,
      viewAttached: false,
      sleeping: false,
      lastActiveAt: Date.now()
    }
    this.tabs.set(id, tab)
    this.bindTabView(tab, view)

    if (opts.index !== undefined && opts.index >= 0) {
      const entries = [...this.tabs.entries()]
      const [entry] = entries.splice(entries.length - 1, 1)
      entries.splice(Math.min(opts.index, entries.length), 0, entry)
      this.tabs = new Map(entries)
    }

    const target = url || this.store.get('settings').newTabUrl || 'nexora://newtab'
    tab.url = target
    this.loadURL(tab, target)

    if (!opts.background) this.selectTab(id)
    else {
      view.setVisible(false)
      this.pushState()
    }
    return tab
  }

  /* Chromium `ftp://`, `ftps://` ve `ftpes://` adreslerini yüklemez;
     indirmeyi doğrudan yöneticiye devreder. Dönüş değeri gezinmenin
     durdurulup durdurulmadığını belirtir. */
  startFtpDownload(url, wc) {
    const downloads = this.ctx && this.ctx.downloads
    if (!downloads || typeof downloads.startFtp !== 'function') {
      this.toast('FTP indirmeleri kullanılamıyor')
      return true
    }
    const started = downloads.startFtp(url, wc ? wc.session : null, { private: !!this.incognito })
    if (started) this.toast('FTP indirmesi indirme yöneticisine eklendi')
    return true
  }

  loadURL(tab, target, opts = {}) {
    if (!tab || !target) return

    /* Uyuyan sekme yeni adresle uyanır; eski sayfa gereksiz yüklenmez. */
    if (!tab.wc || tab.wc.isDestroyed()) {
      if (!this.wakeTab(tab, { load: false })) return
    }

    if (!opts.skipSafeBrowsing) {
      const check = this.checkSafeBrowsing(target)
      if (check && check.blocked) {
        this.showBlocked(tab, target, check)
        return
      }
    }

    if (/^(?:ftp|ftpes|ftps):\/\//i.test(target)) {
      this.startFtpDownload(target, tab.wc)
      return
    }

    /* Adres çubuğuna yazılan yerel PDF adresleri de Nexora görüntüleyicisine gider. */
    if (/^file:\/\//i.test(target)) {
      try {
        const localPath = fileURLToPath(target)
        if (/\.pdf$/i.test(localPath)) {
          target = 'nexora://pdf?path=' + encodeURIComponent(path.resolve(localPath))
        }
      } catch {
        /* geçersiz file URL: normal akış */
      }
    }

    let finalTarget = target
    let pendingHttps = null
    if (!opts.skipHttpsUpgrade && this.ctx.safeBrowsing && typeof this.ctx.safeBrowsing.upgrade === 'function') {
      try {
        /* Oturum içi düşüşler ve kullanıcının kalıcı HTTP istisnaları birlikte atlanır. */
        const skipHosts = new Set(this.httpsFallbacks)
        for (const entry of this.getHttpsExceptions()) skipHosts.add(entry.host)
        const upgraded = this.ctx.safeBrowsing.upgrade(target, skipHosts)
        if (upgraded) {
          pendingHttps = { from: target, to: upgraded, host: hostOf(target) }
          finalTarget = upgraded
        }
      } catch {
        /* güvenli gezinme hatası gezinmeyi engellemesin */
      }
    }

    tab.blockedURL = null
    tab.pendingHttps = pendingHttps
    tab.url = finalTarget
    tab.crashed = false
    tab.crashReason = ''
    tab.crashExitCode = 0
    tab.crashPage = null
    tab.favicon = null
    tab.title = titleFromURL(finalTarget)
    tab.wc.loadURL(finalTarget).catch((err) => {
      if (err && err.code !== 'ERR_ABORTED') {
        console.error('[nexora] yükleme hatası:', target, err.message)
      }
    })
    this.pushState()
  }

  checkSafeBrowsing(target) {
    if (!this.ctx.safeBrowsing || typeof this.ctx.safeBrowsing.check !== 'function') return null
    try {
      return this.ctx.safeBrowsing.check(target, { bypass: this.safeBrowsingBypass })
    } catch {
      return null
    }
  }

  /* Çökme sayfası sekmenin gerçek adresini ezmez; adres çubuğu ve yeniden
     yükleme davranışı kullanıcının açtığı sayfada kalır. */
  isCrashPage(url) {
    return /^nexora:\/\/crashed(?:\/|$|\?)/i.test(String(url || ''))
  }

  showBlocked(tab, target, check) {
    if (!tab || !tab.wc || tab.wc.isDestroyed()) return
    const host = (check && check.host) || hostOf(target) || ''
    const reason = (check && check.reason) || 'safe-browsing'
    const page =
      'nexora://blocked/?url=' + encodeURIComponent(target) +
      '&host=' + encodeURIComponent(host) +
      '&reason=' + encodeURIComponent(reason)
    tab.blockedURL = target
    tab.url = page
    tab.title = 'Site engellendi'
    tab.loading = false
    tab.crashed = false
    tab.crashReason = ''
    tab.crashPage = null
    tab.pendingHttps = null
    tab.wc.loadURL(page).catch(() => {})
    this.pushState()
  }

  continueBlocked(target) {
    const tab = this.activeTab
    if (!tab || !target) return false
    if (tab.blockedURL !== target || !/^nexora:\/\/blocked/i.test(String(tab.url || ''))) return false
    const host = hostOf(target)
    if (host) this.safeBrowsingBypass.add(host)
    this.loadURL(tab, target, { skipSafeBrowsing: true })
    return true
  }

  /* ---------------------- HTTPS-First kalıcı istisnalar -------------------- */

  getHttpsExceptions() {
    if (this.incognito) return httpsFirst.pruneExceptions(this.httpsFirstMem, Date.now())
    return httpsFirst.pruneExceptions(this.store.get('httpsExceptions'), Date.now())
  }

  setHttpsExceptions(list) {
    const clean = httpsFirst.pruneExceptions(list, Date.now())
    if (this.incognito) {
      this.httpsFirstMem = clean
      return clean
    }
    this.store.set('httpsExceptions', clean)
    this.store.flush()
    return clean
  }

  isHttpsExcepted(host) {
    return httpsFirst.isExcepted(host, this.getHttpsExceptions(), Date.now())
  }

  allowHttpForHost(host, ttlDays) {
    const result = httpsFirst.addException(this.getHttpsExceptions(), host, { ttlDays })
    if (!result.ok) return result
    this.setHttpsExceptions(result.list)
    this.httpsFallbacks.delete(result.entry.host)
    return result
  }

  removeHttpsException(host) {
    return this.setHttpsExceptions(httpsFirst.removeException(this.getHttpsExceptions(), host))
  }

  clearHttpsExceptions() {
    return this.setHttpsExceptions([])
  }

  /** Sıkı modda HTTPS başarısız olduğunda otomatik HTTP'ye düşmek yerine
      uyarı sayfası gösterilir; kullanıcı açıkça HTTP'yi seçebilir. */
  showHttpWarning(tab, target, host) {
    if (!tab || !tab.wc || tab.wc.isDestroyed()) return
    const page =
      'nexora://httpwarning/?url=' + encodeURIComponent(target) +
      '&host=' + encodeURIComponent(host || hostOf(target) || '')
    tab.httpWarningURL = target
    tab.pendingHttps = null
    tab.url = page
    tab.title = 'Güvenli bağlantı kurulamadı'
    tab.loading = false
    tab.crashed = false
    tab.crashReason = ''
    tab.crashPage = null
    tab.wc.loadURL(page).catch(() => {})
    this.pushState()
  }

  /** Uyarı sayfasındaki "HTTP ile devam et" eylemi: kalıcı istisna ekler. */
  continueHttpWarning(target, ttlDays) {
    if (!target || !/^http:\/\//i.test(String(target))) return false
    const host = httpsFirst.normalizeHost(target)
    const tab = this.activeTab
    if (!tab || !host) return false
    if (tab.httpWarningURL && tab.httpWarningURL !== target && !/^nexora:\/\/httpwarning/i.test(String(tab.url || ''))) {
      return false
    }
    this.allowHttpForHost(host, ttlDays === undefined ? httpsFirst.DEFAULT_TTL_DAYS : ttlDays)
    tab.httpWarningURL = null
    this.loadURL(tab, target, { skipHttpsUpgrade: true })
    return true
  }

  /** Menü eylemi: etkin http(s) sitesi için HTTP istisnasını aç/kapat. */
  toggleHttpsExceptionForActive() {
    const tab = this.activeTab
    const host = httpsFirst.normalizeHost(tab && tab.url)
    if (!host) return false
    if (this.isHttpsExcepted(host)) {
      this.removeHttpsException(host)
      this.toast(host + ' için HTTPS önceliği yeniden açıldı')
      if (/^http:\/\//i.test(String(tab.url || ''))) this.loadURL(tab, tab.url)
      return true
    }
    const result = this.allowHttpForHost(host, httpsFirst.DEFAULT_TTL_DAYS)
    if (!result.ok) {
      this.toast('HTTP istisnası eklenemedi: ' + (result.error || 'geçersiz alan adı'))
      return false
    }
    this.toast(host + ' 7 gün boyunca HTTP üzerinden açılacak')
    if (/^https:\/\//i.test(String(tab.url || ''))) {
      try {
        const next = new URL(tab.url)
        next.protocol = 'http:'
        if (next.port === '443') next.port = ''
        this.loadURL(tab, next.href, { skipHttpsUpgrade: true })
      } catch {
        /* yoksay */
      }
    }
    return true
  }

  tryHttpsFallback(tab, code, validatedURL) {
    const pending = tab.pendingHttps
    if (!pending) return false
    if (!sameNavigation(pending.to, validatedURL)) return false
    if (!this.ctx.safeBrowsing || typeof this.ctx.safeBrowsing.shouldFallback !== 'function') return false
    if (!this.ctx.safeBrowsing.shouldFallback(code)) return false

    tab.pendingHttps = null
    const host = String(pending.host || hostOf(pending.from) || '').toLowerCase()
    const settings = this.store.get('settings') || {}
    if (settings.httpsUpgradeStrict === true) {
      this.showHttpWarning(tab, pending.from, host)
      return true
    }
    if (host) this.httpsFallbacks.add(host)
    if (host && !this.httpsFallbackNotified.has(host)) {
      this.httpsFallbackNotified.add(host)
      this.toast('HTTPS kullanılamadı; ' + host + ' HTTP üzerinden açıldı')
    }
    this.loadURL(tab, pending.from, { skipHttpsUpgrade: true })
    return true
  }

  selectTab(id) {
    const tab = this.tabs.get(id)
    if (!tab) return
    const prev = this.tabs.get(this.activeId)
    /* Sekmeden ayrılma anı, uyku sayacının başlangıcıdır; uzun süre etkin
       kalan sekme başka sekmeye geçilir geçilmez uyumaz. */
    if (prev && prev.id !== id) prev.lastActiveAt = Date.now()
    if (this.splitId && prev && prev.id !== id) {
      if (id === this.splitId) {
        /* Sağ paneldeki sekmeye geçildi: paneller yer değiştirir. */
        this.splitId = prev.id
        this.attachTabView(prev)
      } else {
        /* Üçüncü bir sekmeye geçildi: bölünmüş ekran kapanır. */
        const split = this.tabs.get(this.splitId)
        if (split && split.id !== id) this.detachTabView(split)
        this.splitId = null
        this.detachTabView(prev)
      }
    } else if (prev && prev.id !== id) {
      this.detachTabView(prev)
    }
    if (prev && prev.id !== id && this.findOpen) {
      this.clearFind(prev)
      this.findOpen = false
    }
    if (tab.groupId) {
      const group = this.groups.get(tab.groupId)
      if (group && group.collapsed) group.collapsed = false
    }
    this.activeId = id
    tab.lastActiveAt = Date.now()
    this.attachTabView(tab)
    this.updateLayout()
    if (!this.htmlFullscreen) {
      try {
        tab.wc.focus()
      } catch {
        /* yoksay */
      }
    }
    this.hideSuggestions()
    this.pushState()
  }

  setSplit(id) {
    const tab = this.tabs.get(Number(id))
    if (!tab) return
    if (tab.id === this.activeId) {
      this.clearSplit()
      return
    }
    this.splitId = tab.id
    this.ignoreSplitFocus = tab.id
    setTimeout(() => {
      if (this.ignoreSplitFocus === tab.id) this.ignoreSplitFocus = null
    }, 700)
    this.attachTabView(tab)
    this.updateLayout()
    this.pushState()
    this.toast('Bölünmüş ekran açıldı')
  }

  toggleSplit() {
    if (this.splitId) return this.clearSplit()
    let other = [...this.tabs.values()].find((tab) => tab.id !== this.activeId)
    if (!other) other = this.createTab('nexora://newtab', { background: true })
    if (other) this.setSplit(other.id)
  }

  clearSplit() {
    if (!this.splitId) return
    const split = this.tabs.get(this.splitId)
    this.splitId = null
    if (split && split.id !== this.activeId) this.detachTabView(split)
    this.updateLayout()
    this.pushState()
    this.toast('Bölünmüş ekran kapatıldı')
  }

  closeTab(id) {
    const tab = this.tabs.get(id)
    if (!tab) return
    if (this.closing) return
    if (this.splitId === id) this.splitId = null
    const ids = [...this.tabs.keys()]
    const idx = ids.indexOf(id)
    if (tab.url && !isInternalURL(tab.url) && !this.incognito) {
      this.closedTabs.push({ url: tab.url, title: tab.title })
      if (this.closedTabs.length > 25) this.closedTabs.shift()
    }
    this.tabs.delete(id)
    this.pruneGroups()
    this.detachTabView(tab)
    try {
      if (tab.wc) tab.wc.close()
    } catch {
      /* yoksay */
    }
    if (this.activeId === id) {
      const next = this.tabs.get(ids[idx + 1]) || this.tabs.get(ids[idx - 1])
      if (next) this.selectTab(next.id)
      else this.createTab()
    }
    this.updateLayout()
    this.pushState()
  }

  /* Faz 3b: eklenti veya Chromium tarafından kapatılan bir sekmenin
     Nexora tab kaydını temizler; böylece chrome.tabs.remove sonrası
     sekme çubuğu güncel kalır. */
  handleWebContentsDestroyed(wc) {
    if (this.destroyed || this.closing || !wc) return
    let id = null
    for (const [tabId, tab] of this.tabs) {
      if (tab && tab.wc === wc) { id = tabId; break }
    }
    if (id === null) return
    const tab = this.tabs.get(id)
    if (this.splitId === id) this.splitId = null
    const ids = [...this.tabs.keys()]
    const idx = ids.indexOf(id)
    this.tabs.delete(id)
    this.pruneGroups()
    try { this.detachTabView(tab) } catch { /* yoksay */ }
    if (this.activeId === id) {
      const next = this.tabs.get(ids[idx + 1]) || this.tabs.get(ids[idx - 1])
      if (next) this.selectTab(next.id)
      else if (!this.closing) this.createTab()
    }
    this.updateLayout()
    this.pushState()
  }

  closeOtherTabs(id) {
    for (const other of [...this.tabs.keys()]) {
      if (other !== id) this.closeTab(other)
    }
  }

  duplicateTab(id) {
    const tab = this.tabs.get(id)
    if (!tab) return
    const index = [...this.tabs.keys()].indexOf(id) + 1
    this.createTab(tab.url, { index, groupId: tab.groupId })
  }

  reorderTabs(ids) {
    if (!Array.isArray(ids)) return
    const entries = []
    for (const id of ids) {
      const tab = this.tabs.get(Number(id))
      if (tab) entries.push([tab.id, tab])
    }
    for (const [id, tab] of this.tabs) {
      if (!entries.some(([eid]) => eid === id)) entries.push([id, tab])
    }
    this.tabs = new Map(entries)
    this.pushState()
  }

  reopenClosedTab() {
    const entry = this.closedTabs.pop()
    if (entry) {
      this.createTab(entry.url)
      this.toast('Kapatılan sekme geri açıldı')
    } else {
      this.toast('Geri açılacak sekme yok')
    }
  }

  toggleMute(id) {
    const tab = this.tabs.get(id)
    if (!tab) return
    tab.muted = !tab.muted
    /* Uyuyan sekmenin sesi uyanınca uygulanır. */
    if (tab.wc) {
      try {
        tab.wc.setAudioMuted(tab.muted)
      } catch {
        /* yoksay */
      }
    }
    this.pushState()
  }

  /* ------------------------------------------------------------------ */
  /* Sekme olayları                                                     */
  /* ------------------------------------------------------------------ */

  wireTab(tab) {
    const wc = tab.wc
    const push = () => this.pushState()

    wc.setWindowOpenHandler((details) => {
      const url = details.url || ''
      if (this.appMode && this.appScope && url && !this.inAppScope(url)) {
        /* Kapsam dışı http(s) bağlantıyı aynı pencerede normal sekmeye al;
           uygulama sekmesi kendi kapsamında kalmaya devam etsin. */
        if (/^https?:\/\//i.test(url)) this.createTab(url)
        else this.toast('Bu adres uygulama kapsamı dışında')
        return { action: 'deny' }
      }
      if (/^(?:ftp|ftpes|ftps):\/\//i.test(url)) {
        this.startFtpDownload(url, tab.wc)
        return { action: 'deny' }
      }
      if (/^(blob|data):/i.test(url)) {
        /* Bu URL'ler yeni sekmede kaynak renderer'a bağlı kalamaz;
           Edge/Chromium gibi doğrudan indirmeye yönlendiriyoruz. */
        try {
          const pending = wc.downloadURL(url)
          if (pending && typeof pending.catch === 'function') {
            pending.catch((err) => console.error('[nexora] window.open indirmesi başlatılamadı:', err.message))
          }
        } catch (err) {
          console.error('[nexora] window.open indirmesi başlatılamadı:', err.message)
        }
        return { action: 'deny' }
      }
      if (url && !/^javascript:/i.test(url)) {
        this.createTab(url, { background: details.disposition === 'background-tab' })
      }
      return { action: 'deny' }
    })

    wc.on('will-attach-webview', (event) => event.preventDefault())
    wc.on('will-prevent-unload', (event) => event.preventDefault())

    wc.on('will-navigate', (event, url) => {
      if (/^(?:ftp|ftpes|ftps):\/\//i.test(url)) {
        event.preventDefault()
        this.startFtpDownload(url, tab.wc)
        return
      }
      const blocked = this.checkSafeBrowsing(url)
      if (blocked && blocked.blocked) {
        event.preventDefault()
        this.showBlocked(tab, url, blocked)
        return
      }
      if (/^file:\/\//i.test(url) && /\.pdf(?:[?#]|$)/i.test(url)) {
        try {
          const targetPath = fileURLToPath(url)
          event.preventDefault()
          this.loadURL(tab, 'nexora://pdf?path=' + encodeURIComponent(path.resolve(targetPath)))
          return
        } catch {
          /* geçersiz file URL: varsayılan davranışa bırak */
        }
      }
      if (this.appMode && this.appScope && !this.inAppScope(url)) {
        event.preventDefault()
        if (/^https?:\/\//i.test(url)) this.createTab(url)
        else this.toast('Bu adres uygulama kapsamı dışında')
        return
      }
      if (/^(mailto|tel|magnet|steam|spotify):/i.test(url)) {
        event.preventDefault()
        shell.openExternal(url).catch(() => {})
        return
      }
      if (this.ctx.safeBrowsing && typeof this.ctx.safeBrowsing.upgrade === 'function') {
        let upgraded = null
        try {
          upgraded = this.ctx.safeBrowsing.upgrade(url, this.httpsFallbacks)
        } catch {
          upgraded = null
        }
        if (upgraded) {
          event.preventDefault()
          this.loadURL(tab, url)
        }
      }
    })

    /* Sunucu yönlendirmesiyle güvenli gezinme listesine düşen adresler de
       engellenir; yalnızca üst çerçeve yönlendirmesi sayfa olarak açılır. */
    wc.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
      if (!isMainFrame) return
      const blocked = this.checkSafeBrowsing(url)
      if (!blocked || !blocked.blocked) return
      event.preventDefault()
      setTimeout(() => {
        if (!this.destroyed && !wc.isDestroyed()) this.showBlocked(tab, url, blocked)
      }, 0)
    })

    wc.on('page-title-updated', (event, title) => {
      event.preventDefault()
      tab.title = title || titleFromURL(tab.url)
      this.touchHistoryTitle(tab.url, tab.title)
      push()
    })

    wc.on('page-favicon-updated', (_event, favicons) => {
      if (Array.isArray(favicons) && favicons.length) {
        tab.favicon = favicons.find((f) => /\.(png|ico|jpg|jpeg|webp)/i.test(f)) || favicons[0]
        push()
      }
    })

    wc.on('did-start-navigation', (_e, url, isInPlace, isMainFrame) => {
      if (!isMainFrame) return
      if (this.isCrashPage(url)) {
        tab.loading = true
        push()
        return
      }
      if (tab.crashed) {
        tab.crashed = false
        tab.crashReason = ''
        tab.crashExitCode = 0
        tab.crashPage = null
      }
      tab.url = url
      tab.findCssKey = null
      tab.readerCssKey = null
      tab.reader = false
      if (!isInPlace) tab.favicon = null
      if (!isInPlace) tab.title = titleFromURL(url)
      /* Yeni belge: önceki sayfanın çeviri durumu geçersizdir. */
      if (!isInPlace) {
        tab.translated = false
        tab.translateTarget = null
        tab.translateCount = 0
        tab.translating = false
      }
      tab.loading = true
      push()
    })

    wc.on('did-navigate', (_e, url) => {
      if (this.isCrashPage(url)) {
        tab.loading = false
        push()
        return
      }
      tab.url = url
      /* EME probu erken kurulur; sayfa isteği daha sonra reddederse
         bilgi çubuğu gösterilir. */
      if (/^https?:\/\//i.test(url)) drm.installProbe(wc, url).catch(() => {})
      tab.loading = wc.isLoading()
      /* HTTPS yüklemesi başarıyla tamamlandıysa geri dönüş kaydı gerekmez. */
      tab.pendingHttps = null
      if (!isInternalURL(url)) this.recordVisit(url, tab.title)
      push()
    })

    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame) return
      if (this.isCrashPage(url)) return
      tab.url = url
      push()
    })

    wc.on('did-start-loading', () => {
      tab.loading = true
      push()
    })

    wc.on('did-finish-load', async () => {
      /* Handler kapanmış bir WebContents'e denk gelirse tab.wc null olabilir. */
      if (!tab.wc || tab.wc !== wc) return
      if (this.isCrashPage(wc.getURL())) {
        tab.loading = false
        tab.crashed = true
        tab.title = 'Sayfa çöktü'
        push()
        return
      }
      const settings = this.store.get('settings')
      if (this.ctx.adblock && /^https?:/i.test(tab.url)) {
        const css = this.ctx.adblock.cssFor(tab.url)
        if (css) wc.insertCSS(css).catch(() => {})
      }
      if (!/^https?:\/\//i.test(tab.url)) return

      wc.executeJavaScript(buildAutofillScript(settings.passwordManager !== false), true).catch(() => {})
      drm.installProbe(wc, tab.url).catch(() => {})

      if (
        settings.pwaSuggestions !== false &&
        !tab.pwaSuggested &&
        this.ctx.pwa &&
        typeof this.ctx.pwa.suggest === 'function'
      ) {
        tab.pwaSuggested = true
        try {
          const result = await this.ctx.pwa.suggest(tab.url)
          if (result && result.ok && result.url && this.chromeWc && !this.chromeWc.isDestroyed()) {
            this.chromeWc.send('toast', {
              message: (result.name || 'Bu site') + ' uygulama olarak kurulabilir',
              action: { label: 'Yükle', channel: 'chrome:pwa-install-url', payload: result.url }
            })
          }
        } catch {
          /* öneri servisi sayfayı etkilemesin */
        }
      }
    })

    wc.on('did-stop-loading', () => {
      tab.loading = false
      tab.audible = wc.isCurrentlyAudible()
      if (this.findOpen && this.activeTab && this.activeTab.id === tab.id && tab.findText) {
        this.find(tab.findText, true, false)
      }
      push()
    })

    wc.on('did-fail-load', (_e, code, desc, validatedURL, isMainFrame) => {
      if (!isMainFrame || code === -3) return
      if (!validatedURL || /^nexora:\/\/(error|newtab|blocked|crashed)/i.test(validatedURL)) return
      /* HTTPS'e yükseltilen adres sertifika/bağlantı hatası verdiyse aynı
         adresi bir kez HTTP üzerinden dene. */
      if (this.tryHttpsFallback(tab, code, validatedURL)) return
      const target =
        'nexora://error/?url=' +
        encodeURIComponent(validatedURL) +
        '&code=' +
        code +
        '&desc=' +
        encodeURIComponent(desc || '')
      tab.url = target
      tab.title = 'Sayfa yüklenemedi'
      tab.loading = false
      wc.loadURL(target).catch(() => {})
      push()
    })

    wc.on('render-process-gone', (_e, details) => {
      if (!details || details.reason === 'clean-exit') return
      if (this.destroyed || this.closing || this.tabs.get(tab.id) !== tab) return
      const reason = details.reason || 'crashed'
      const exitCode = Number(details.exitCode) || 0
      tab.crashed = true
      tab.crashReason = reason
      tab.crashExitCode = exitCode
      tab.crashCount = Number(tab.crashCount || 0) + 1
      tab.title = 'Sayfa çöktü'
      tab.loading = false
      this.crashTotal += 1
      this.lastCrash = {
        tabId: tab.id,
        reason,
        exitCode,
        url: tab.url,
        at: Date.now()
      }
      push()
      if (this.ctx.devtools) {
        try {
          this.ctx.devtools.add({
            level: 'error',
            message: `Sekme renderer'ı çöktü: ${reason} (çıkış ${exitCode})`,
            url: tab.url,
            line: 0
          })
        } catch {
          /* yoksay */
        }
      }
      this.toast(reason === 'oom'
        ? 'Sayfa bellek yetersizliğinden çöktü — yeniden yüklemek için Ctrl+R'
        : 'Sayfa çöktü — yeniden yüklemek için Ctrl+R')
      /* Çöken renderer'ın yerine yeni bir süreç başlatılır. Sekmenin gerçek
         adresi tab.url'de korunur; çökme sayfası yalnızca görünümü doldurur. */
      const page =
        'nexora://crashed/?url=' + encodeURIComponent(tab.url || '') +
        '&reason=' + encodeURIComponent(reason) +
        '&code=' + encodeURIComponent(String(exitCode))
      tab.crashPage = page
      setTimeout(() => {
        if (this.destroyed || this.closing || this.tabs.get(tab.id) !== tab) return
        if (!wc || wc.isDestroyed()) return
        wc.loadURL(page).catch(() => {})
      }, 80)
    })

    wc.on('media-started-playing', () => {
      tab.audible = true
      push()
    })

    wc.on('media-paused', () => {
      tab.audible = wc.isCurrentlyAudible()
      push()
    })

    wc.on('context-menu', (_e, params) => this.showPageContextMenu(tab, params))

    wc.on('enter-html-full-screen', () => {
      this.htmlFullscreen = true
      this.chromeView.setVisible(false)
      const split = this.splitId ? this.tabs.get(this.splitId) : null
      if (split) split.view.setVisible(false)
      this.updateLayout()
      push()
    })

    wc.on('leave-html-full-screen', () => {
      this.htmlFullscreen = false
      this.chromeView.setVisible(!this.appMode)
      const split = this.splitId ? this.tabs.get(this.splitId) : null
      if (split && split.id !== this.activeId) split.view.setVisible(true)
      this.updateLayout()
      push()
    })

    /* Sağ paneldeki içeriğe tıklandığında paneller yer değiştirir.
       Panel ilk gösterildiğinde gelen odak olayı takas sayılmasın. */
    wc.on('focus', () => {
      if (this.splitId === tab.id && this.activeId !== tab.id && this.ignoreSplitFocus !== tab.id) {
        this.selectTab(tab.id)
      }
    })

    wc.on('zoom-changed', (_e, direction) => {
      this.zoom(direction === 'in' ? 1 : -1)
    })

    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      if (input.key === 'Escape' && this.findOpen) {
        this.closeFind()
        event.preventDefault()
      }
    })
  }

  /* ------------------------------------------------------------------ */
  /* Gezinme                                                            */
  /* ------------------------------------------------------------------ */

  navigateActive(input) {
    const tab = this.activeTab
    if (!tab) return
    const engine = this.store.get('settings').searchEngine
    const target = normalizeInput(input, engine)
    if (!target) return
    this.loadURL(tab, target)
    tab.wc.focus()
  }

  goBack() {
    const tab = this.activeTab
    if (!tab) return
    try {
      tab.wc.navigationHistory.canGoBack() ? tab.wc.navigationHistory.goBack() : tab.wc.goBack()
    } catch {
      /* yoksay */
    }
  }

  goForward() {
    const tab = this.activeTab
    if (!tab) return
    try {
      tab.wc.navigationHistory.canGoForward() ? tab.wc.navigationHistory.goForward() : tab.wc.goForward()
    } catch {
      /* yoksay */
    }
  }

  reload(ignoreCache = false) {
    const tab = this.activeTab
    if (!tab) return
    if (tab.crashed) return this.restartTab(tab)
    if (ignoreCache) tab.wc.reloadIgnoringCache()
    else tab.wc.reload()
  }

  /* Çökmüş bir sekmenin süreci yeniden başlatır; normal sekmeler yeniden
     yüklemeyle (render süreç yeniden kullanılırsa) veya doğrudan yüklenmeyle
     yeniden açılır. */
  restartTab(tab) {
    if (!tab) return false
    /* Uyuyan sekme yenileme isteğinde uyanır ve adresini yeniden yükler. */
    if (tab.sleeping) return !!this.wakeTab(tab)
    if (!tab.wc || tab.wc.isDestroyed()) return false
    if (!tab.url) return false
    if (this.isCrashPage(tab.url)) return false
    const wasCrashed = !!tab.crashed
    tab.crashed = false
    tab.crashReason = ''
    tab.crashExitCode = 0
    tab.crashPage = null
    if (tab.crashCount) tab.crashCount = 0
    if (wasCrashed) {
      /* Çökme sayfasından gerçek sayfaya dönüş */
      this.loadURL(tab, tab.url)
      return true
    }
    tab.wc.reload()
    return true
  }

  stop() {
    const tab = this.activeTab
    if (tab) tab.wc.stop()
  }

  goHome() {
    const tab = this.activeTab
    if (!tab) return
    this.loadURL(tab, this.store.get('settings').homepage || 'nexora://newtab')
  }

  focusOmnibox(searchMode = false) {
    if (!this.chromeWc || this.chromeWc.isDestroyed()) return
    this.chromeWc.focus()
    this.chromeWc.send('focus-omnibox', { search: !!searchMode })
  }

  cycleTab(direction) {
    const ids = [...this.tabs.keys()]
    if (ids.length < 2) return
    const current = ids.indexOf(this.activeId)
    for (let step = 1; step <= ids.length; step++) {
      const id = ids[(((current + direction * step) % ids.length) + ids.length) % ids.length]
      const tab = this.tabs.get(id)
      if (!tab) continue
      const group = tab.groupId ? this.groups.get(tab.groupId) : null
      if (group && group.collapsed && id !== this.activeId) continue
      this.selectTab(id)
      return
    }
  }

  /* ------------------------------------------------------------------ */
  /* Sekme grupları                                                     */
  /* ------------------------------------------------------------------ */

  newGroupId() {
    this.groupCounter = (this.groupCounter || 0) + 1
    return 'g' + Date.now().toString(36) + this.groupCounter.toString(36)
  }

  pruneGroups() {
    const used = new Set()
    for (const tab of this.tabs.values()) if (tab.groupId) used.add(tab.groupId)
    for (const id of [...this.groups.keys()]) {
      if (!used.has(id)) this.groups.delete(id)
    }
  }

  createGroup(tabId, opts = {}) {
    const tab = this.tabs.get(Number(tabId)) || this.activeTab
    if (!tab) return null
    const id = this.newGroupId()
    const color = opts.color || GROUP_COLORS[this.groups.size % GROUP_COLORS.length].key
    const group = {
      id,
      name: opts.name || `Grup ${this.groups.size + 1}`,
      color,
      collapsed: false
    }
    this.groups.set(id, group)
    tab.groupId = id
    this.pushState()
    if (!opts.silent && this.chromeWc && !this.chromeWc.isDestroyed()) {
      this.chromeWc.send('group-rename', { id, name: group.name })
    }
    return group
  }

  updateGroup(id, patch = {}) {
    const group = this.groups.get(id)
    if (!group) return
    if (typeof patch.name === 'string' && patch.name.trim()) group.name = patch.name.trim().slice(0, 32)
    if (typeof patch.color === 'string' && GROUP_COLORS.some((c) => c.key === patch.color)) group.color = patch.color
    if (typeof patch.collapsed === 'boolean') group.collapsed = patch.collapsed

    if (group.collapsed) {
      const active = this.activeTab
      if (active && active.groupId === group.id) {
        const ids = [...this.tabs.keys()]
        const start = ids.indexOf(active.id)
        let next = null
        for (let step = 1; step < ids.length; step++) {
          const cand = this.tabs.get(ids[(start + step) % ids.length])
          if (cand && cand.groupId !== group.id) {
            next = cand
            break
          }
        }
        if (next) this.selectTab(next.id)
        else this.createTab(undefined, { background: false })
      }
    }
    this.pushState()
  }

  assignTabGroup(tabId, groupId) {
    const tab = this.tabs.get(Number(tabId))
    if (!tab) return
    const gid = groupId && this.groups.has(groupId) ? groupId : null
    tab.groupId = gid
    this.pruneGroups()
    this.pushState()
  }

  removeGroup(id, closeTabs = false) {
    const group = this.groups.get(id)
    if (!group) return
    if (closeTabs) {
      for (const tab of [...this.tabs.values()]) {
        if (tab.groupId === id) this.closeTab(tab.id)
      }
    } else {
      for (const tab of this.tabs.values()) {
        if (tab.groupId === id) tab.groupId = null
      }
      this.groups.delete(id)
      this.pushState()
    }
  }

  /* ------------------------------------------------------------------ */
  /* Geçmiş & yer imleri                                                */
  /* ------------------------------------------------------------------ */

  recordVisit(url, title) {
    if (this.incognito || !/^https?:/i.test(url)) return
    const history = this.store.get('history', [])
    const now = Date.now()
    if (history[0] && history[0].url === url) {
      history[0].time = now
      history[0].visits = (history[0].visits || 1) + 1
      if (title) history[0].title = title
    } else {
      history.unshift({
        id: crypto.randomUUID(),
        url,
        title: title || prettyURL(url),
        time: now,
        visits: 1
      })
      if (history.length > 6000) history.length = 6000
    }
    this.store.set('history', history)
    this.pushState()
  }

  touchHistoryTitle(url, title) {
    if (this.incognito || !title) return
    const history = this.store.get('history', [])
    if (history[0] && history[0].url === url) {
      history[0].title = title
      this.store.save()
    }
  }

  toggleBookmark(folderId) {
    const tab = this.activeTab
    if (!tab || !tab.url || tab.url === 'about:blank') return
    if (/^nexora:\/\/(error|downloads)/i.test(tab.url)) {
      this.toast('Bu sayfa yer imlerine eklenemez')
      return
    }
    const norm = (value) => String(value || '').replace(/\/+$/, '').toLowerCase()
    const list = this.store.get('bookmarks', [])
    const idx = list.findIndex((b) => norm(b.url) === norm(tab.url))
    if (idx >= 0) {
      list.splice(idx, 1)
      this.toast('Yer imi kaldırıldı')
      this.store.set('bookmarks', list)
      this.pushState()
      return
    }
    this.addBookmarkTo(folderId)
  }

  /* Etkin sayfayı belirtilen klasöre ekler (klasör yoksa köke). */
  addBookmarkTo(folderId) {
    const tab = this.activeTab
    if (!tab || !tab.url || tab.url === 'about:blank') return false
    if (/^nexora:\/\/(error|downloads)/i.test(tab.url)) {
      this.toast('Bu sayfa yer imlerine eklenemez')
      return false
    }
    const norm = (value) => String(value || '').replace(/\/+$/, '').toLowerCase()
    const list = this.store.get('bookmarks', [])
    if (list.some((b) => norm(b.url) === norm(tab.url))) {
      this.toast('Sayfa zaten yer imlerinde')
      return false
    }
    const folders = bookmarkTree.sanitizeFolders(this.store.get('bookmarkFolders', []))
    const folder = bookmarkTree.folderById(folders, folderId)
    list.unshift({
      id: crypto.randomUUID(),
      url: tab.url,
      title: tab.title || prettyURL(tab.url),
      time: Date.now(),
      folderId: folder ? folder.id : null
    })
    this.store.set('bookmarks', list)
    this.pushState()
    this.toast(folder
      ? `Yer imlerine eklendi · ${bookmarkTree.folderPath(folders, folder.id).join(' / ')}`
      : 'Yer imlerine eklendi')
    return true
  }

  /* Var olan yer imini başka klasöre taşır. */
  setBookmarkFolder(folderId) {
    const tab = this.activeTab
    if (!tab || !tab.url) return false
    const norm = (value) => String(value || '').replace(/\/+$/, '').toLowerCase()
    const folders = bookmarkTree.sanitizeFolders(this.store.get('bookmarkFolders', []))
    const folder = bookmarkTree.folderById(folders, folderId)
    const result = bookmarkTree.moveBookmark(
      this.store.get('bookmarks', []),
      (this.store.get('bookmarks', []).find((b) => norm(b.url) === norm(tab.url)) || {}).id,
      folder ? folder.id : null,
      folders
    )
    if (!result.ok) {
      this.toast('Yer imi taşınamadı')
      return false
    }
    this.store.set('bookmarks', result.bookmarks)
    this.pushState()
    this.toast(folder
      ? `Yer imi taşındı · ${bookmarkTree.folderPath(folders, folder.id).join(' / ')}`
      : 'Yer imi çubuğuna taşındı')
    return true
  }

  /* Yer imi menülerinde kullanılacak klasör listesi (düz, yol etiketli). */
  bookmarkFolderMenu(onPick) {
    const folders = bookmarkTree.sortedFolders(this.store.get('bookmarkFolders', []))
    const items = [{ label: 'Yer imi çubuğu', click: () => onPick(null) }]
    if (folders.length) items.push({ type: 'separator' })
    for (const folder of folders.slice(0, 40)) {
      items.push({
        label: bookmarkTree.folderPath(folders, folder.id).join(' / '),
        click: () => onPick(folder.id)
      })
    }
    return items
  }

  /* ------------------------------------------------------------------ */
  /* Bul / yakınlaştırma / yazdırma                                     */
  /* ------------------------------------------------------------------ */

  openFind() {
    this.findOpen = true
    this.pushState()
    try {
      this.chromeWc.focus()
    } catch {}
    this.chromeWc.send('find-open')
  }

  closeFind() {
    const tab = this.activeTab
    if (tab) {
      this.clearFind(tab)
      try {
        tab.wc.stopFindInPage('clearSelection')
      } catch {}
    }
    this.findOpen = false
    this.pushState()
    if (tab && !this.destroyed) {
      try {
        tab.wc.focus()
      } catch {}
    }
  }

  sendFindResult(matches, active) {
    if (!this.chromeWc.isDestroyed()) {
      this.chromeWc.send('find-result', { matches, active, finalUpdate: true })
    }
  }

  async ensureFindCss(tab) {
    if (!tab || tab.findCssKey) return
    try {
      // Not: ::highlight() kuralları yalnızca yazar (author) kaynağında geçerlidir;
      // cssOrigin:'user' ile enjekte edilirse eşleşmeler vurgulanmaz.
      tab.findCssKey = await tab.wc.insertCSS(FIND_CSS)
    } catch {
      /* sayfa CSS enjeksiyonunu reddederse sessizce devam et */
    }
  }

  clearFind(tab) {
    if (!tab) return
    tab.wc
      .executeJavaScript(
        `(() => { if (window.__nexoraFindClear) { window.__nexoraFindClear(); return true } return false })()`,
        true
      )
      .catch(() => {})
  }

  find(text, forward = true, findNext = false) {
    const tab = this.activeTab
    if (!tab) return
    this.findToken = (this.findToken || 0) + 1
    const token = this.findToken
    tab.findText = text || ''

    if (!text) {
      this.clearFind(tab)
      this.sendFindResult(0, 0)
      return
    }

    this.ensureFindCss(tab)
      .then(() => {
        if (token !== this.findToken || this.destroyed) return null
        return tab.wc.executeJavaScript(buildFindScript(text, forward ? 'next' : 'prev', !findNext), true)
      })
      .then((res) => {
        if (!res || token !== this.findToken) return
        this.sendFindResult(res.matches || 0, res.active || 0)
      })
      .catch(() => {})
  }

  zoom(delta) {
    const tab = this.activeTab
    if (!tab) return
    if (delta === 0) {
      tab.zoom = 0
      tab.wc.setZoomLevel(0)
      this.toast('Yakınlaştırma: %100')
    } else {
      const next = Math.min(5, Math.max(-3, tab.zoom + delta))
      tab.zoom = next
      tab.wc.setZoomLevel(next)
      this.toast('Yakınlaştırma: %' + Math.round(1.2 ** next * 100))
    }
    this.pushState()
  }

  async print() {
    const tab = this.activeTab
    if (!tab) return
    try {
      await tab.wc.print({})
    } catch (err) {
      this.toast('Yazdırma başarısız: ' + err.message)
    }
  }

  async savePage() {
    const tab = this.activeTab
    if (!tab) return
    const suggested = (tab.title || 'sayfa').replace(/[<>:"/\\|?*]/g, '_').slice(0, 80) + '.html'
    const { canceled, filePath } = await dialog.showSaveDialog(this.base, {
      title: 'Sayfayı farklı kaydet',
      defaultPath: path.join(app.getPath('downloads'), suggested),
      filters: [
        { name: 'Web sayfası (tam)', extensions: ['html'] },
        { name: 'Tüm dosyalar', extensions: ['*'] }
      ]
    })
    if (canceled || !filePath) return
    try {
      await tab.wc.savePage(filePath, 'HTMLComplete')
      this.toast('Sayfa kaydedildi')
    } catch (err) {
      this.toast('Kaydedilemedi: ' + err.message)
    }
  }

  openPrinters() {
    shell.openExternal('ms-settings:printers').catch((err) => {
      this.toast('Yazıcı ayarları açılamadı: ' + err.message)
    })
  }

  async savePagePDF() {
    const tab = this.activeTab
    if (!tab) return
    const suggested = (tab.title || 'sayfa').replace(/[<>:"/\\|?*]/g, '_').slice(0, 80) + '.pdf'
    const { canceled, filePath } = await dialog.showSaveDialog(this.base, {
      title: 'PDF olarak kaydet',
      defaultPath: path.join(app.getPath('downloads'), suggested),
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    })
    if (canceled || !filePath) return
    try {
      const data = await tab.wc.printToPDF({ printBackground: true, pageSize: 'A4' })
      await fs.promises.writeFile(filePath, data)
      this.toast('PDF kaydedildi')
      shell.showItemInFolder(filePath)
    } catch (err) {
      this.toast('PDF oluşturulamadı: ' + err.message)
    }
  }

  /* ------------------------------------------------------------------ */
  /* Okuyucu modu, yazdırma önizlemesi, oturumlar                       */
  /* ------------------------------------------------------------------ */

  async toggleReader() {
    const tab = this.activeTab
    if (!tab || !tab.wc || tab.wc.isDestroyed()) {
      this.toast('Okuyucu modu için açık sekme yok')
      return false
    }
    const enable = !tab.reader
    if (enable) {
      try {
        tab.readerCssKey = await tab.wc.insertCSS(READER_CSS)
      } catch (err) {
        this.toast('Okuyucu modu açılamadı: ' + err.message)
        return false
      }
    } else if (tab.readerCssKey) {
      try {
        await tab.wc.removeInsertedCSS(tab.readerCssKey)
      } catch {
        /* sayfa yeniden yüklenmiş olabilir */
      }
      tab.readerCssKey = null
    }

    try {
      await tab.wc.executeJavaScript(
        `(() => { document.documentElement.classList.toggle('nexora-reader', ${enable ? 'true' : 'false'}); return document.documentElement.classList.contains('nexora-reader') })()`,
        true
      )
      if (enable) {
        await tab.wc.executeJavaScript(READER_BAR_SCRIPT, true)
      } else {
        await tab.wc.executeJavaScript(READER_TEARDOWN_SCRIPT, true)
      }
    } catch (err) {
      this.toast('Okuyucu modu değiştirilemedi: ' + err.message)
      return false
    }
    tab.reader = enable
    this.pushState()
    this.toast(enable ? 'Okuyucu modu açıldı; çubuktan sesli okuyabilirsiniz' : 'Okuyucu modu kapatıldı')
    return enable
  }

  /* Okuyucu çubuğundaki sesli okuma denetimini klavye/menüden tetikler. */
  async readerTts(action = 'toggle', options = {}) {
    const tab = this.activeTab
    if (!tab || !tab.wc || tab.wc.isDestroyed() || !tab.reader) {
      this.toast('Sesli okuma için okuyucu modunu açın (Ctrl+Alt+R)')
      return { ok: false, reason: 'reader-off' }
    }
    try {
      const result = await tab.wc.executeJavaScript(readerTtsScript(action, options), true)
      if (!result || result.ok === false) {
        this.toast(result && result.reason === 'empty' ? 'Sayfada okunacak metin bulunamadı' : 'Sesli okuma kullanılamıyor')
      }
      return result || { ok: false }
    } catch (err) {
      this.toast('Sesli okuma hatası: ' + err.message)
      return { ok: false, error: err.message }
    }
  }

  /* Etkin web sayfasını yerinde çevirir. Metinler toplanır, çeviri servisine
     (yoksa yerel sözlüğe) gönderilir ve sayfaya uygulanır. Özgün metinler
     geri yükleme için sayfada saklanır. */
  async translatePage(target) {
    const tab = this.activeTab
    if (!tab || !tab.wc || tab.wc.isDestroyed()) {
      this.toast('Çevrilecek açık sayfa yok')
      return false
    }
    if (!/^https?:\/\//i.test(tab.url)) {
      this.toast('Yalnızca web sayfaları çevrilebilir')
      return false
    }
    if (!this.ctx.translator || typeof this.ctx.translator.translateBatch !== 'function') {
      this.toast('Çeviri servisi kullanılamıyor')
      return false
    }
    if (tab.translating) {
      this.toast('Sayfa çevirisi zaten sürüyor')
      return false
    }
    if (tab.loading) {
      this.toast('Sayfa yüklenirken çevrilemez')
      return false
    }
    const settings = this.store.get('settings')
    const lang = normalizeTarget(target || settings.pageTranslateTarget)

    /* Hedef dil değiştiyse önce özgün metinler geri getirilir. */
    if (tab.translated) await this.restorePageTranslation({ quiet: true })

    tab.translating = true
    this.pushState()
    try {
      const collected = await tab.wc.executeJavaScript(pageTranslate.COLLECT_SCRIPT, true)
      const result = await pageTranslate.translateCollected(this.ctx.translator, collected, lang)
      if (!result.ok) {
        this.toast(result.error || 'Sayfa çevrilemedi')
        return false
      }
      if (!result.items.length && !result.title) {
        this.toast('Bu sayfada çevrilecek metin bulunamadı')
        return false
      }
      const applied = await tab.wc.executeJavaScript(pageTranslate.buildApplyScript(result, lang), true)
      const count = Number(applied) || 0
      if (!count) {
        this.toast('Çeviri uygulanamadı')
        return false
      }
      tab.translated = true
      tab.translateTarget = lang
      tab.translateCount = count
      if (settings.pageTranslateTarget !== lang) this.setSetting('pageTranslateTarget', lang)
      this.toast(`Sayfa çevrildi · ${count} metin` + (result.provider ? ` · ${result.provider}` : ''))
      return true
    } catch (err) {
      this.toast('Sayfa çevrilemedi: ' + ((err && err.message) || 'bilinmeyen hata'))
      return false
    } finally {
      tab.translating = false
      this.pushState()
    }
  }

  /* Çevrilmiş sayfayı özgün metinlerine döndürür. */
  async restorePageTranslation(opts = {}) {
    const tab = this.activeTab
    if (!tab || !tab.wc || tab.wc.isDestroyed() || !tab.translated) {
      if (!opts.quiet) this.toast('Gösterilecek özgün sayfa yok')
      return false
    }
    try {
      await tab.wc.executeJavaScript(pageTranslate.RESTORE_SCRIPT, true)
    } catch (err) {
      if (!opts.quiet) this.toast('Özgün sayfa geri yüklenemedi: ' + ((err && err.message) || 'hata'))
      return false
    }
    tab.translated = false
    tab.translateTarget = null
    tab.translateCount = 0
    this.pushState()
    if (!opts.quiet) this.toast('Özgün sayfa gösteriliyor')
    return true
  }

  async printPreview() {
    const tab = this.activeTab
    if (!tab || !tab.wc || tab.wc.isDestroyed()) {
      this.toast('Önizleme için açık sekme yok')
      return false
    }
    try {
      const data = await tab.wc.printToPDF({ printBackground: true, pageSize: 'A4' })
      const filePath = path.join(app.getPath('temp'), 'nexora-print-preview-' + Date.now() + '.pdf')
      await fs.promises.writeFile(filePath, data)
      this.openLocalFile(filePath, true)
      return true
    } catch (err) {
      this.toast('Yazdırma önizlemesi oluşturulamadı: ' + err.message)
      return false
    }
  }

  sessionTabsPayload() {
    return [...this.tabs.values()]
      .filter((tab) => tab.url && tab.url !== 'about:blank')
      .map((tab) => ({
        url: tab.url,
        title: tab.title || titleFromURL(tab.url),
        groupId: tab.groupId || null,
        pinned: !!tab.pinned
      }))
  }

  sessionGroupsPayload() {
    return [...this.groups.values()].map((group) => ({
      id: group.id,
      name: group.name,
      color: group.color,
      collapsed: !!group.collapsed
    }))
  }

  allowedSessionUrl(value) {
    const raw = typeof value === 'string' ? value.trim().slice(0, 4096) : ''
    if (!raw) return null
    try {
      const url = new URL(raw)
      if (!['http:', 'https:', 'nexora:', 'file:'].includes(url.protocol)) return null
      return raw
    } catch {
      return null
    }
  }

  async saveWorkspace() {
    if (!this.ctx.sessions || typeof this.ctx.sessions.save !== 'function') {
      this.toast('Oturum yöneticisi hazır değil')
      return null
    }
    let record
    try {
      record = await this.ctx.sessions.save(
        'Çalışma alanı',
        { tabs: this.sessionTabsPayload(), groups: this.sessionGroupsPayload() },
        { workspace: true }
      )
    } catch (err) {
      this.toast('Çalışma alanı kaydedilemedi: ' + err.message)
      return null
    }
    this.toast(record ? 'Çalışma alanı kaydedildi' : 'Çalışma alanı kaydedilemedi')
    return record || null
  }

  /** Bir pencereyi oturum kaydındaki sekmelerle yeniden doldurur. */
  restoreSessionWindow(win, data, groups) {
    const entries = (Array.isArray(data && data.tabs) ? data.tabs : [])
      .map((entry) => ({
        url: win.allowedSessionUrl(entry && entry.url),
        title: String((entry && entry.title) || '').slice(0, 200),
        groupId: entry && entry.groupId ? String(entry.groupId) : null,
        pinned: !!(entry && entry.pinned)
      }))
      .filter((entry) => entry.url)
      .slice(0, 100)
    if (!entries.length) return false

    win.groups.clear()
    for (const group of [...(Array.isArray(groups) ? groups : []), ...(Array.isArray(data && data.groups) ? data.groups : [])]) {
      if (!group || typeof group !== 'object') continue
      const gid = group.id == null ? '' : String(group.id)
      if (!gid) continue
      win.groups.set(gid, {
        id: gid,
        name: String(group.name || 'Grup').slice(0, 32),
        color: GROUP_COLORS.some((c) => c.key === group.color) ? group.color : 'blue',
        collapsed: !!group.collapsed
      })
    }

    for (const tabId of [...win.tabs.keys()]) win.closeTab(tabId)

    const created = []
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]
      const groupId = win.groups.has(entry.groupId) ? entry.groupId : null
      let tab = null
      if (index === 0 && win.tabs.size === 1) {
        const only = win.activeTab
        if (only && (!only.url || /^nexora:\/\/newtab\/?$/i.test(only.url))) {
          tab = only
          win.loadURL(tab, entry.url)
          tab.groupId = groupId
          tab.pinned = entry.pinned
        }
      }
      if (!tab) tab = win.createTab(entry.url, { background: true, groupId, pinned: entry.pinned })
      if (!tab) continue
      if (entry.title) tab.title = entry.title
      created.push(tab)
    }
    if (!created.length) return false

    const requested = Number(data && data.activeIndex) || 0
    const active = created[Math.min(Math.max(0, requested), created.length - 1)]
    win.selectTab(active.id)
    win.pruneGroups()
    win.pushState(true)
    return true
  }

  async openSavedSession(id) {
    if (!this.ctx.sessions || typeof this.ctx.sessions.open !== 'function') {
      this.toast('Oturum yöneticisi hazır değil')
      return false
    }
    let record
    try {
      record = await this.ctx.sessions.open(id)
    } catch (err) {
      this.toast('Oturum açılamadı: ' + err.message)
      return false
    }
    if (!record || !Array.isArray(record.tabs)) {
      this.toast('Oturum bulunamadı')
      return false
    }

    const canOpenWindows = typeof this.ctx.createWindow === 'function'
    const windows = canOpenWindows && Array.isArray(record.windows) && record.windows.length
      ? record.windows.slice(0, 10)
      : [{ tabs: record.tabs, activeIndex: record.activeIndex || 0 }]
    let opened = 0
    for (let index = 0; index < windows.length; index += 1) {
      const target = index === 0 ? this : this.ctx.createWindow()
      if (target && this.restoreSessionWindow(target, windows[index], record.groups)) opened += 1
    }
    if (!opened) {
      this.toast('Oturumda açılabilir sekme yok')
      return false
    }
    this.toast('Oturum açıldı: ' + String(record.name || 'Oturum').slice(0, 32))
    return true
  }

  openUrlsInTabs(urls) {
    if (!Array.isArray(urls) || !urls.length) {
      this.toast('Açılacak adres yok')
      return []
    }
    const opened = []
    let first = true
    for (const value of urls.slice(0, 50)) {
      const url = this.allowedSessionUrl(value)
      if (!url) continue
      const tab = this.createTab(url, { background: !first })
      if (tab) {
        opened.push(tab)
        first = false
      }
    }
    this.toast(opened.length ? opened.length + ' sekme açıldı' : 'Geçerli adres yok')
    return opened
  }

  /* ------------------------------------------------------------------ */
  /* Eklentiler ve PWA                                                  */
  /* ------------------------------------------------------------------ */

  async installExtension() {
    if (!this.ctx.extensions || typeof this.ctx.extensions.installFromFile !== 'function') {
      this.toast('Eklenti yöneticisi hazır değil')
      return null
    }
    const { canceled, filePaths } = await dialog.showOpenDialog(this.base, {
      title: 'Eklenti dosyasını seç',
      properties: ['openFile'],
      filters: [{ name: 'CRX/ZIP eklenti', extensions: ['crx', 'zip'] }]
    })
    if (canceled || !filePaths || !filePaths.length) return null
    const pickedPath = filePaths[0]
    try {
      const result = await this.ctx.extensions.installFromFile(pickedPath)
      if (result && result.ok) this.toast('Eklenti kuruldu: ' + (result.name || result.id || 'Eklenti'))
      else this.toast('Eklenti kurulamadı: ' + ((result && result.error) || 'bilinmeyen hata'))
      return result
    } catch (err) {
      this.toast('Eklenti kurulamadı: ' + err.message)
      return null
    }
  }

  /* chrome.* runtime API eşdeğeri: manifest, URL, tema ve background bilgisi. */
  getExtensionManifest(id) {
    const ext = this.ctx.extensions
    if (!ext || typeof ext.getManifest !== 'function') return { ok: false, error: 'Eklenti yöneticisi hazır değil' }
    return ext.getManifest(id)
  }

  getExtensionURL(id, path) {
    const ext = this.ctx.extensions
    if (!ext || typeof ext.getURL !== 'function') return { ok: false, error: 'Eklenti yöneticisi hazır değil' }
    return ext.getURL(id, path)
  }

  getExtensionTheme(id) {
    const ext = this.ctx.extensions
    if (!ext || typeof ext.getTheme !== 'function') return { ok: false, error: 'Eklenti yöneticisi hazır değil' }
    return ext.getTheme(id)
  }

  getExtensionBackground(id) {
    const ext = this.ctx.extensions
    if (!ext || typeof ext.getBackground !== 'function') return { ok: false, error: 'Eklenti yöneticisi hazır değil' }
    return ext.getBackground(id)
  }

  async checkExtensionUpdates() {
    if (!this.ctx.extensions || typeof this.ctx.extensions.checkUpdates !== 'function') {
      this.toast('Eklenti yöneticisi hazır değil')
      return null
    }
    try {
      const result = await this.ctx.extensions.checkUpdates()
      const list = Array.isArray(result) ? result : (result && Array.isArray(result.updates) ? result.updates : [])
      const error = result && (result.error || (Array.isArray(result.errors) && result.errors.join(', ')))
      if (error) this.toast('Eklenti güncellemeleri denetlenemedi: ' + error)
      else if (list.length) this.toast(list.length + ' eklenti güncellemesi bulundu')
      else this.toast('Eklenti güncellemesi yok')
      return result
    } catch (err) {
      this.toast('Eklenti güncellemeleri denetlenemedi: ' + err.message)
      return null
    }
  }

  pwaAppFor(id) {
    const apps = this.ctx.pwa && typeof this.ctx.pwa.list === 'function' ? this.ctx.pwa.list() : []
    if (id) {
      const found = apps.find((app) => app && String(app.id) === String(id))
      return found || { id }
    }
    const url = this.activeTab ? this.activeTab.url : ''
    if (!/^https?:\/\//i.test(url)) {
      this.toast('Bu sekme bir PWA uygulaması değil')
      return null
    }
    const match = apps.find((app) => {
      try {
        const start = new URL(app.startUrl)
        const current = new URL(url)
        if (start.origin !== current.origin) return false
        const base = start.pathname.replace(/\/+$/, '')
        return current.pathname === base || current.pathname === base + '/' || current.pathname.startsWith(base + '/')
      } catch {
        return false
      }
    })
    if (!match) {
      this.toast('Bu sekme için yüklü bir PWA bulunamadı')
      return null
    }
    return match
  }

  async checkPwaUpdates(id) {
    if (!this.ctx.pwa || typeof this.ctx.pwa.checkUpdates !== 'function') {
      this.toast('PWA yöneticisi hazır değil')
      return null
    }
    const app = this.pwaAppFor(id)
    if (!app) return null
    try {
      const result = await this.ctx.pwa.checkUpdates(app.id)
      const errors = result && Array.isArray(result.errors) ? result.errors.filter(Boolean) : []
      if (result && result.error) this.toast('PWA güncellemesi denetlenemedi: ' + result.error)
      else if (errors.length) this.toast('PWA güncellemesi denetlenemedi: ' + errors.join(', '))
      else if (Array.isArray(result) && result.length) this.toast(result.length + ' PWA güncellemesi bulundu')
      else if (result && Array.isArray(result.updated) && result.updated.length) {
        this.toast(result.updated.length + ' PWA güncellemesi yapıldı')
      } else if (result && result.ok === false) this.toast('PWA güncellemesi denetlenemedi')
      else this.toast('PWA güncellemesi yok')
      return result
    } catch (err) {
      this.toast('PWA güncellemesi denetlenemedi: ' + err.message)
      return null
    }
  }

  async precachePwa(id) {
    if (!this.ctx.pwa || typeof this.ctx.pwa.precache !== 'function') {
      this.toast('PWA yöneticisi hazır değil')
      return null
    }
    const app = this.pwaAppFor(id)
    if (!app) return null
    try {
      const result = await this.ctx.pwa.precache(app.id)
      const errors = result && Array.isArray(result.errors) ? result.errors.filter(Boolean) : []
      if (result && result.error) this.toast('PWA önbelleği oluşturulamadı: ' + result.error)
      else if (errors.length) this.toast('PWA önbelleği oluşturulamadı: ' + errors.join(', '))
      else if (result && result.ok === false) this.toast('PWA önbelleği oluşturulamadı')
      else if (result && Array.isArray(result.cached) && result.cached.length) {
        this.toast(result.cached.length + ' dosya çevrimdışı önbelleğe alındı')
      } else this.toast('PWA çevrimdışı önbelleği hazır')
      return result
    } catch (err) {
      this.toast('PWA önbelleği oluşturulamadı: ' + err.message)
      return null
    }
  }

  viewSource() {
    const tab = this.activeTab
    if (!tab) return
    const url = tab.url
    if (!/^https?:/i.test(url)) {
      this.toast('Kaynak görüntülenemiyor')
      return
    }
    const view = this.createTab('view-source:' + url)
    if (view) view.wc.focus()
  }

  toggleDevTools() {
    const tab = this.activeTab
    if (!tab) return
    if (tab.wc.isDevToolsOpened()) tab.wc.closeDevTools()
    else tab.wc.openDevTools({ mode: 'detach' })
  }

  /* ------------------------------------------------------------------ */
  /* Öneriler                                                           */
  /* ------------------------------------------------------------------ */

  localSuggestions(text) {
    const q = text.trim().toLowerCase()
    if (!q) return []
    const out = []
    const seen = new Set()
    const bookmarks = this.store.get('bookmarks', [])
    const history = this.store.get('history', [])

    for (const b of bookmarks) {
      if (out.length >= 3) break
      const hay = (b.title + ' ' + b.url).toLowerCase()
      if (hay.includes(q) && !seen.has(b.url)) {
        seen.add(b.url)
        out.push({ type: 'bookmark', title: b.title || prettyURL(b.url), url: b.url, host: hostOf(b.url) })
      }
    }
    for (const h of history) {
      if (out.length >= 6) break
      const hay = (h.title + ' ' + h.url).toLowerCase()
      if (hay.includes(q) && !seen.has(h.url)) {
        seen.add(h.url)
        out.push({ type: 'history', title: h.title || prettyURL(h.url), url: h.url, host: hostOf(h.url) })
      }
    }
    return out
  }

  async fetchSuggestions(text) {
    const settings = this.store.get('settings')
    if (!settings.suggestions) return []
    const engine = engineInfo(settings.searchEngine)
    if (!engine.suggest) return []
    try {
      const { net } = require('electron')
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 2500)
      const res = await net.fetch(engine.suggest.replace('%s', encodeURIComponent(text)), {
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0' }
      })
      clearTimeout(timer)
      if (!res.ok) return []
      const body = await res.text()
      let json
      try {
        json = JSON.parse(body)
      } catch {
        return []
      }
      return extractSuggestions(json, text)
    } catch {
      return []
    }
  }

  async querySuggestions(text, rect) {
    this.suggestRect = rect
    const token = ++this.suggestToken
    const trimmed = text.trim()

    if (!trimmed) {
      this.hideSuggestions()
      return
    }

    const local = this.localSuggestions(trimmed)
    const engine = this.store.get('settings').searchEngine
    const direct = normalizeInput(trimmed, engine)
    const isSearch = direct && direct.includes(encodeURIComponent(trimmed))
    const items = []

    if (direct && (!isSearch || trimmed.includes('/') || trimmed.includes('.'))) {
      items.push({
        type: 'url',
        title: direct.replace(/^https?:\/\//, ''),
        url: direct,
        host: direct.includes('/') ? hostOf(direct) : 'adres'
      })
    }

    if (isSearch) {
      items.push({ type: 'search', title: trimmed, url: direct, host: engineInfo(engine).name })
    }

    for (const l of local) items.push(l)

    const remote = await this.fetchSuggestions(trimmed)
    if (token !== this.suggestToken) return
    for (const s of remote) {
      if (items.length >= 9) break
      if (!items.some((i) => i.title.toLowerCase() === s.toLowerCase())) {
        items.push({
          type: 'suggest',
          title: s,
          url: buildSearchURL(s, engine),
          host: engineInfo(engine).name
        })
      }
    }

    if (!items.length) {
      this.hideSuggestions()
      return
    }

    this.suggestions = items
    this.showSuggestions()
    if (!this.chromeWc.isDestroyed()) this.chromeWc.send('suggestions', { items })
  }

  ensureSuggestWindow() {
    if (this.suggestWindow && !this.suggestWindow.isDestroyed()) return this.suggestWindow
    this.suggestWindow = new BrowserWindow({
      parent: this.base,
      frame: false,
      show: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      backgroundColor: '#15161d',
      webPreferences: {
        preload: SUGGEST_PRELOAD,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false
      }
    })
    this.suggestWindow.setMenu(null)
    this.suggestWindow.loadFile(SUGGEST_HTML).catch(() => {})
    this.suggestWindow.on('closed', () => {
      this.suggestWindow = null
    })
    return this.suggestWindow
  }

  showSuggestions() {
    if (!this.suggestRect) return
    const popup = this.ensureSuggestWindow()
    const rect = this.suggestRect
    const rowH = 44
    const height = Math.min(420, Math.max(56, this.suggestions.length * rowH + 10))
    const bounds = this.base.getContentBounds()
    const x = Math.round(bounds.x + rect.left)
    const y = Math.round(bounds.y + rect.bottom + 6)
    const width = Math.round(Math.max(320, rect.width))
    try {
      popup.setBounds({ x, y, width, height })
      popup.webContents.send('render', { items: this.suggestions, selected: -1 })
      if (!popup.isVisible()) popup.showInactive()
    } catch {
      /* yoksay */
    }
  }

  hideSuggestions() {
    this.suggestions = []
    this.suggestToken++
    if (this.suggestWindow && !this.suggestWindow.isDestroyed() && this.suggestWindow.isVisible()) {
      this.suggestWindow.hide()
    }
    if (this.chromeWc && !this.chromeWc.isDestroyed()) this.chromeWc.send('suggestions', { items: [] })
  }

  selectSuggestion(index) {
    if (this.suggestWindow && !this.suggestWindow.isDestroyed()) {
      this.suggestWindow.webContents.send('select', index)
    }
  }

  acceptSuggestion(index) {
    const item = this.suggestions[index]
    if (!item) {
      this.submitOmniboxText()
      return
    }
    this.hideSuggestions()
    this.navigateActive(item.url)
  }

  submitOmniboxText() {
    if (!this.chromeWc.isDestroyed()) this.chromeWc.send('request-url')
  }

  /* ------------------------------------------------------------------ */
  /* Menüler                                                            */
  /* ------------------------------------------------------------------ */

  popupMenu(template, options = {}) {
    const menu = Menu.buildFromTemplate(template)
    if (!this._menus) this._menus = new Set()
    this._menus.add(menu)
    const release = () => {
      setTimeout(() => {
        if (this._menus) this._menus.delete(menu)
      }, 5000)
    }
    menu.once('menu-will-close', release)
    menu.popup(options)
    return menu
  }

  isBookmarked(url) {
    const norm = (value) => String(value || '').replace(/\/+$/, '').toLowerCase()
    return this.store.get('bookmarks', []).some((bookmark) => norm(bookmark.url) === norm(url))
  }

  menuText(value, max = 54) {
    const text = String(value || '').replace(/\s+/g, ' ').trim()
    if (!text) return 'Adsız sekme'
    return text.length > max ? text.slice(0, max - 1) + '…' : text
  }

  showMenu(rect) {
    const settings = this.store.get('settings')
    const bounds = this.base.getContentBounds()
    /* Menü genişliği içeriğe göre değiştiği için sağ kenarı düğmeye hizalıyoruz;
       tahmini genişlikle ekran çalışma alanının dışına taşmayı önlüyoruz. */
    const MENU_WIDTH = 304
    const work = screen.getDisplayMatching(bounds).workArea
    const minX = work.x + 8
    const maxX = Math.max(minX, work.x + work.width - 8 - MENU_WIDTH)
    const anchorRight = rect ? bounds.x + rect.left + rect.width : bounds.x + bounds.width - 8
    const x = Math.round(Math.max(minX, Math.min(anchorRight - MENU_WIDTH, maxX)))
    let y = rect ? Math.round(bounds.y + rect.top) : undefined
    const tab = this.activeTab
    const url = tab ? tab.url : ''
    const isInternal = !!url && isInternalURL(url)
    const hasPage = !!url && !isInternal && url !== 'about:blank'
    const canBookmark = !!url && url !== 'about:blank' && !/^nexora:\/\/(error|downloads)/i.test(url)
    const canFind = !!url && url !== 'about:blank'
    const canTranslate = !!url && /^https?:\/\//i.test(url)
    const languages = this.ctx.translator && typeof this.ctx.translator.languages === 'function'
      ? this.ctx.translator.languages()
      : []
    const pageTarget = settings.pageTranslateTarget || 'tr'
    const starred = canBookmark && this.isBookmarked(url)
    const zoomPct = Math.round(1.2 ** ((tab && tab.zoom) || 0) * 100)
    const fullscreen = this.base.isFullScreen()
    const theme = settings.theme || 'system'
    const recent = this.closedTabs.slice(-8).reverse()

    const recentSubmenu = recent.map((entry) => ({
      label: this.menuText(entry.title || hostOf(entry.url) || entry.url),
      toolTip: entry.url,
      click: () => this.createTab(entry.url)
    }))
    if (recentSubmenu.length) {
      recentSubmenu.push(
        { type: 'separator' },
        {
          label: 'Listeyi temizle',
          click: () => {
            this.closedTabs.length = 0
            this.toast('Son kapatılan sekmeler temizlendi')
          }
        }
      )
    }

    const splitSubmenu = [...this.tabs.values()]
      .filter((entry) => entry.id !== this.activeId)
      .map((entry) => ({
        label: this.menuText(entry.title || hostOf(entry.url) || entry.url),
        type: 'checkbox',
        checked: this.splitId === entry.id,
        click: () => (this.splitId === entry.id ? this.clearSplit() : this.setSplit(entry.id))
      }))
    if (!splitSubmenu.length) splitSubmenu.push({ label: 'Başka sekme yok — yeni sekme açılacak', enabled: false })

    const template = [
      { label: 'Yeni sekme', accelerator: 'Ctrl+T', click: () => this.createTab() },
      { label: 'Yeni pencere', accelerator: 'Ctrl+N', click: () => this.ctx.createWindow() },
      { label: 'Gizli pencere', accelerator: 'Ctrl+Shift+N', click: () => this.ctx.createWindow({ incognito: true }) },
      { type: 'separator' },
      {
        label: 'Sekmeyi yeniden aç',
        accelerator: 'Ctrl+Shift+T',
        enabled: recent.length > 0,
        click: () => this.reopenClosedTab()
      },
      {
        label: 'Son kapatılan sekmeler',
        enabled: recent.length > 0,
        submenu: recentSubmenu.length ? recentSubmenu : [{ label: 'Kayıt yok', enabled: false }]
      },
      { label: 'Sekmeyi çoğalt', enabled: !!tab, click: () => tab && this.duplicateTab(tab.id) },
      {
        label: this.splitId ? 'Bölünmüş ekran (açık)' : 'Bölünmüş ekran',
        submenu: [
          {
            label: this.splitId ? 'Bölünmüş ekranı kapat (Ctrl+Shift+S)' : 'Bölünmüş ekranı aç (Ctrl+Shift+S)',
            click: () => this.toggleSplit()
          },
          { type: 'separator' },
          ...splitSubmenu
        ]
      },
      starred
        ? {
          label: 'Yer iminden çıkar',
          accelerator: 'Ctrl+D',
          enabled: canBookmark,
          click: () => this.toggleBookmark()
        }
        : {
          label: 'Sayfayı yer imlerine ekle',
          accelerator: 'Ctrl+D',
          enabled: canBookmark,
          submenu: this.bookmarkFolderMenu((folderId) => this.addBookmarkTo(folderId))
        },
      ...(starred
        ? [{
          label: 'Yer imi klasörü',
          enabled: canBookmark,
          submenu: this.bookmarkFolderMenu((folderId) => this.setBookmarkFolder(folderId))
        }]
        : []),
      {
        label: 'Adresi kopyala',
        enabled: !!url && url !== 'about:blank',
        click: () => {
          clipboard.writeText(url)
          this.toast('Adres kopyalandı')
        }
      },
      { type: 'separator' },
      { label: 'Geçmiş', accelerator: 'Ctrl+H', click: () => this.openInternal('history') },
      { label: 'Yer imleri', accelerator: 'Ctrl+Shift+O', click: () => this.openInternal('bookmarks') },
      { label: 'İndirmeler', accelerator: 'Ctrl+J', click: () => this.openInternal('downloads') },
      { label: 'Arşivler', accelerator: 'Ctrl+Shift+A', click: () => this.openInternal('archives') },
      {
        label: 'Oturumlar ve çalışma alanları',
        submenu: [
          { label: 'Oturumları yönet', click: () => this.openInternal('sessions') },
          { label: 'Çalışma alanını kaydet', accelerator: 'Ctrl+Shift+W', click: () => this.saveWorkspace() },
          { type: 'separator' },
          { label: 'Son oturumları aç', click: () => this.openInternal('sessions') }
        ]
      },
      { type: 'separator' },
      { label: 'Profiller', accelerator: 'Ctrl+Shift+P', click: () => this.openInternal('profiles') },
      { label: 'İlk kurulum ve geçiş', click: () => this.openInternal('baslangic') },
      { label: 'İçe aktar', accelerator: 'Ctrl+Alt+U', click: () => this.openInternal('import') },
      { label: 'Şifreler', accelerator: 'Ctrl+Alt+K', click: () => this.openInternal('passwords') },
      { label: 'İzinler', accelerator: 'Ctrl+Alt+M', click: () => this.openInternal('permissions') },
      { label: 'Oturumlar', accelerator: 'Ctrl+Alt+S', click: () => this.openInternal('sessions') },
      { label: 'Kısayollar', accelerator: 'Ctrl+Alt+H', click: () => this.openInternal('shortcuts') },
      { type: 'separator' },
      { label: 'Reklam engelleyici', click: () => this.openInternal('adblock') },
      { label: 'AI Asistanı', click: () => this.openInternal('ai') },
      { label: 'Bulut senkronizasyonu', accelerator: 'Ctrl+Alt+Y', click: () => this.openInternal('sync') },
      {
        label: 'PWA',
        submenu: [
          { label: 'PWA uygulamaları', click: () => this.openInternal('apps') },
          { label: 'PWA güncellemelerini denetle', accelerator: 'Ctrl+Alt+O', click: () => this.checkPwaUpdates() },
          { label: 'PWA çevrimdışı önbelleği', accelerator: 'Ctrl+Alt+C', click: () => this.precachePwa() }
        ]
      },
      { label: 'Çoklu işlem ve güvenlik', click: () => this.openInternal('processes') },
      { label: 'Geliştirici paneli', click: () => this.openInternal('devtools') },
      { type: 'separator' },
      {
        label: `Yakınlaştır (%${zoomPct})`,
        submenu: [
          { label: 'Yakınlaştır', accelerator: 'Ctrl+Plus', click: () => this.zoom(1) },
          { label: 'Uzaklaştır', accelerator: 'Ctrl+-', click: () => this.zoom(-1) },
          { type: 'separator' },
          { label: 'Normale dön', accelerator: 'Ctrl+0', enabled: zoomPct !== 100, click: () => this.zoom(0) }
        ]
      },
      {
        label: 'Tam ekran',
        type: 'checkbox',
        checked: fullscreen,
        accelerator: 'F11',
        click: () => this.base.setFullScreen(!fullscreen)
      },
      {
        label: 'Yer imi çubuğu',
        type: 'checkbox',
        checked: !!settings.bookmarkBar,
        accelerator: 'Ctrl+Shift+B',
        click: () => this.setSetting('bookmarkBar', !settings.bookmarkBar)
      },
      {
        label: 'Dikey sekmeler',
        type: 'checkbox',
        checked: !!settings.verticalTabs,
        accelerator: 'Ctrl+Alt+Shift+V',
        click: () => this.setSetting('verticalTabs', !settings.verticalTabs)
      },
      {
        label: 'Tema',
        submenu: [
          { label: 'Sistem', type: 'radio', checked: theme === 'system', click: () => this.setSetting('theme', 'system') },
          { label: 'Açık', type: 'radio', checked: theme === 'light', click: () => this.setSetting('theme', 'light') },
          { label: 'Koyu', type: 'radio', checked: theme === 'dark', click: () => this.setSetting('theme', 'dark') }
        ]
      },
      {
        label: 'Arama motoru',
        submenu: Object.entries(SEARCH_ENGINES).map(([key, engine]) => ({
          label: engine.name,
          type: 'radio',
          checked: settings.searchEngine === key,
          click: () => this.setSetting('searchEngine', key)
        }))
      },
      { type: 'separator' },
      { label: 'Sayfada bul', accelerator: 'Ctrl+F', enabled: canFind, click: () => this.openFind() },
      { label: 'Sayfayı yazdır…', accelerator: 'Ctrl+P', enabled: hasPage, click: () => this.print() },
      { label: 'Yazdırma önizlemesi', accelerator: 'Ctrl+Alt+V', enabled: !!tab, click: () => this.printPreview() },
      { label: 'Okuyucu modu', accelerator: 'Ctrl+Alt+R', enabled: /^https?:\/\//i.test(url), click: () => this.toggleReader() },
      {
        label: 'Sesli oku / duraklat',
        accelerator: 'Ctrl+Alt+Shift+R',
        enabled: !!(tab && tab.reader),
        click: () => this.readerTts('toggle')
      },
      { label: 'Sesli okumayı durdur', enabled: !!(tab && tab.reader), click: () => this.readerTts('stop') },
      {
        label: httpsFirst.isExcepted(hostOf(url), this.getHttpsExceptions(), Date.now())
          ? 'Bu site için HTTPS kullan'
          : 'Bu site için HTTP kullan (7 gün)',
        enabled: /^https?:\/\//i.test(url) && !!httpsFirst.normalizeHost(url),
        click: () => this.toggleHttpsExceptionForActive()
      },
      { label: 'Çevir', accelerator: 'Ctrl+Alt+T', enabled: /^https?:\/\//i.test(url), click: () => this.openInternal('translate') },
      {
        label: 'Sayfayı çevir',
        accelerator: 'Ctrl+Alt+Shift+T',
        enabled: canTranslate && !(tab && tab.translating),
        click: () => this.translatePage()
      },
      {
        label: 'Sayfa çeviri dili',
        enabled: canTranslate && languages.length > 0,
        submenu: languages.length
          ? languages.map((lang) => ({
            label: lang.name || lang.code,
            type: 'radio',
            checked: pageTarget === lang.code,
            click: () => this.setSetting('pageTranslateTarget', lang.code)
          }))
          : [{ label: 'Dil listesi yüklenemedi', enabled: false }]
      },
      { label: 'Özgün sayfayı göster', enabled: !!(tab && tab.translated), click: () => this.restorePageTranslation() },
      {
        label: 'Araçlar',
        submenu: [
          { label: 'PDF dosyası aç…', click: () => this.openPdfDialog() },
          { label: 'PDF olarak kaydet…', enabled: hasPage, click: () => this.savePagePDF() },
          { label: 'Yazıcıları yönet…', click: () => this.openPrinters() },
          { label: 'Sıkıştırılmış dosya aç…', click: () => this.openArchiveDialog() },
          { label: 'Bellek tasarrufu: arka plan sekmelerini şimdi uyut', click: () => this.sleepAllEligible() },
          { label: 'Bellek tasarrufu: uyuyan sekmeleri uyandır', click: () => this.wakeAllSleeping() },
          { label: 'Sayfayı farklı kaydet', accelerator: 'Ctrl+S', enabled: hasPage, click: () => this.savePage() },
          {
            label: 'Sayfa kaynağını görüntüle',
            accelerator: 'Ctrl+U',
            enabled: /^https?:/i.test(url),
            click: () => this.viewSource()
          },
          { type: 'separator' },
          { label: 'Geliştirici araçları', accelerator: 'F12', enabled: !!tab, click: () => this.toggleDevTools() }
        ]
      },
      { type: 'separator' },
      {
        label: 'Eklentiler',
        submenu: [
          { label: 'Eklenti mağazası (Ctrl+Shift+E)', click: () => this.openInternal('store') },
          { label: 'Eklentileri yönet (Ctrl+E)', click: () => this.openInternal('extensions') },
          { type: 'separator' },
          { label: 'Eklentiyi dosyadan kur', accelerator: 'Ctrl+Alt+E', click: () => this.installExtension() },
          { label: 'Eklenti güncellemelerini denetle', accelerator: 'Ctrl+Alt+G', click: () => this.checkExtensionUpdates() }
        ]
      },
      { label: 'Ayarlar', accelerator: 'Ctrl+,', click: () => this.openInternal('settings') },
      { label: 'Güncellemeleri denetle', click: () => require('./updater').check(true) },
      { label: 'Nexora hakkında', click: () => this.openInternal('about') },
      { type: 'separator' },
      { label: 'Çıkış', accelerator: 'Alt+F4', click: () => app.quit() }
    ]

    /* Menü içeriğine göre yüksekliği tahmin et; ekranın altına taşarsa yukarı kaydır. */
    const rows = template.filter((item) => item.type !== 'separator').length
    const seps = template.length - rows
    const estimated = rows * 30 + seps * 10 + 16
    const maxY = Math.max(work.y + 8, work.y + work.height - 8 - estimated)
    if (y !== undefined) y = Math.round(Math.min(Math.max(y, work.y + 8), maxY))

    this.popupMenu(template, { x, y })
  }

  showTabMenu(id, rect) {
    const tab = this.tabs.get(id)
    if (!tab) return
    const bounds = this.base.getContentBounds()
    const groups = [...this.groups.values()]
    const groupSubmenu = groups.map((group) => ({
      label: group.name,
      type: 'checkbox',
      checked: tab.groupId === group.id,
      click: () => this.assignTabGroup(id, tab.groupId === group.id ? null : group.id)
    }))
    if (groups.length) groupSubmenu.push({ type: 'separator' })
    groupSubmenu.push({ label: 'Yeni grup…', click: () => this.createGroup(id) })
    if (tab.groupId) groupSubmenu.push({ label: 'Gruptan çıkar', click: () => this.assignTabGroup(id, null) })

    const template = [
      { label: 'Sekmeyi yenile', click: () => this.restartTab(tab) },
      { label: 'Sekmeyi çoğalt', click: () => this.duplicateTab(id) },
      {
        label: this.splitId === id ? 'Bölünmüş ekranı kapat' : 'Bölünmüş ekranda aç',
        enabled: id !== this.activeId || this.splitId === id,
        click: () => (this.splitId === id ? this.clearSplit() : this.setSplit(id))
      },
      { label: 'Gruba ekle', submenu: groupSubmenu },
      { type: 'separator' },
      { label: tab.muted ? 'Sesi aç' : 'Sesi kapat', click: () => this.toggleMute(id) },
      { label: 'Sekmeyi yer imlerine ekle', click: () => { this.selectTab(id); this.toggleBookmark() } },
      { type: 'separator' },
      { label: 'Diğer sekmeleri kapat', click: () => this.closeOtherTabs(id) },
      { label: 'Sekmeyi kapat', accelerator: 'Ctrl+W', click: () => this.closeTab(id) }
    ]
    this.popupMenu(template, {
      x: rect ? Math.round(bounds.x + rect.left) : undefined,
      y: rect ? Math.round(bounds.y + rect.bottom) : undefined
    })
  }

  showGroupMenu(id, rect) {
    const group = this.groups.get(id)
    if (!group) return
    const bounds = this.base.getContentBounds()
    const template = [
      { label: 'Yeniden adlandır', click: () => this.chromeWc.send('group-rename', { id, name: group.name }) },
      {
        label: 'Renk',
        submenu: GROUP_COLORS.map((color) => ({
          label: color.label,
          type: 'radio',
          checked: group.color === color.key,
          click: () => this.updateGroup(id, { color: color.key })
        }))
      },
      { type: 'separator' },
      {
        label: group.collapsed ? 'Grubu genişlet' : 'Grubu daralt',
        click: () => this.updateGroup(id, { collapsed: !group.collapsed })
      },
      { label: 'Gruptaki sekmeleri kapat', click: () => this.removeGroup(id, true) },
      { label: 'Gruptan çıkar', click: () => this.removeGroup(id, false) }
    ]
    try {
      this.popupMenu(template, {
        x: rect ? Math.round(bounds.x + rect.left) : undefined,
        y: rect ? Math.round(bounds.y + rect.bottom) : undefined
      })
    } catch (err) {
      console.error('[nexora] grup menüsü açılamadı:', err.message)
    }
  }

  showPageContextMenu(tab, params) {
    if (!this.activeTab || this.activeTab.id !== tab.id) this.selectTab(tab.id)
    const template = []
    const engine = this.store.get('settings').searchEngine
    const sep = () => ({ type: 'separator' })

    if (params.linkURL) {
      template.push(
        { label: 'Bağlantıyı yeni sekmede aç', click: () => this.createTab(params.linkURL) },
        { label: 'Bağlantıyı gizli pencerede aç', click: () => this.ctx.createWindow({ incognito: true, url: params.linkURL }) },
        { label: 'Bağlantı adresini kopyala', click: () => clipboard.writeText(params.linkURL) },
        { label: 'Bağlantıyı farklı kaydet', click: () => /^(?:ftp|ftpes|ftps):\/\//i.test(params.linkURL) ? this.startFtpDownload(params.linkURL, tab.wc) : tab.wc.downloadURL(params.linkURL) },
        sep()
      )
    }

    if (params.mediaType === 'image' && params.srcURL) {
      template.push(
        { label: 'Resmi yeni sekmede aç', click: () => this.createTab(params.srcURL) },
        { label: 'Resmi farklı kaydet', click: () => /^(?:ftp|ftpes|ftps):\/\//i.test(params.srcURL) ? this.startFtpDownload(params.srcURL, tab.wc) : tab.wc.downloadURL(params.srcURL) },
        { label: 'Resmi kopyala', click: () => tab.wc.copyImageAt(params.x, params.y) },
        { label: 'Resim adresini kopyala', click: () => clipboard.writeText(params.srcURL) },
        sep()
      )
    }

    if (params.isEditable) {
      template.push(
        { role: 'undo', label: 'Geri al' },
        { role: 'redo', label: 'Yinele' },
        sep(),
        { role: 'cut', label: 'Kes' },
        { role: 'copy', label: 'Kopyala' },
        { role: 'paste', label: 'Yapıştır' },
        { role: 'pasteAndMatchStyle', label: 'Biçimsiz yapıştır' },
        { role: 'selectAll', label: 'Tümünü seç' },
        sep()
      )
    } else if (params.selectionText && params.selectionText.trim()) {
      const text = params.selectionText.trim().slice(0, 120)
      template.push(
        { role: 'copy', label: 'Kopyala' },
        { label: `“${text.length > 48 ? text.slice(0, 48) + '…' : text}” için ara`, click: () => this.createTab(buildSearchURL(text, engine)) },
        sep()
      )
    }

    if (/^https?:\/\//i.test(tab.url)) {
      const settings = this.store.get('settings')
      const languages = this.ctx.translator && typeof this.ctx.translator.languages === 'function'
        ? this.ctx.translator.languages()
        : []
      const pageTarget = settings.pageTranslateTarget || 'tr'
      template.push(
        { label: 'Okuyucu modu', accelerator: 'Ctrl+Alt+R', click: () => this.toggleReader() },
        { label: 'Çevir', accelerator: 'Ctrl+Alt+T', click: () => this.openInternal('translate') },
        { label: 'Sayfayı çevir', accelerator: 'Ctrl+Alt+Shift+T', enabled: !tab.translating, click: () => this.translatePage() },
        {
          label: 'Sayfa çeviri dili',
          submenu: languages.length
            ? languages.map((lang) => ({
              label: lang.name || lang.code,
              type: 'radio',
              checked: pageTarget === lang.code,
              click: () => this.setSetting('pageTranslateTarget', lang.code)
            }))
            : [{ label: 'Dil listesi yüklenemedi', enabled: false }]
        },
        { label: 'Özgün sayfayı göster', enabled: !!tab.translated, click: () => this.restorePageTranslation() },
        sep()
      )
    }

    template.push(
      { label: 'Geri', enabled: navState(tab.wc).back, click: () => this.goBack() },
      { label: 'İleri', enabled: navState(tab.wc).forward, click: () => this.goForward() },
      { label: 'Yenile', click: () => this.restartTab(tab) },
      sep(),
      { label: 'Sayfayı farklı kaydet', click: () => this.savePage() },
      { label: 'Yazdır', click: () => this.print() },
      { label: 'Sayfa kaynağını görüntüle', click: () => this.viewSource() },
      { type: 'separator' },
      { label: 'Öğeyi incele', click: () => tab.wc.inspectElement(params.x, params.y) }
    )

    try {
      this.popupMenu(template)
    } catch (err) {
      console.error('[nexora] bağlam menüsü açılamadı:', err.message)
    }
  }

  /* ------------------------------------------------------------------ */
  /* Yardımcılar                                                        */
  /* ------------------------------------------------------------------ */

  openInternal(host) {
    const tab = this.activeTab
    const url = 'nexora://' + host
    if (tab) this.loadURL(tab, url)
    else this.createTab(url)
  }

  openArchive(filePath, newTab = false) {
    const url = 'nexora://archives?path=' + encodeURIComponent(filePath)
    if (newTab || !this.activeTab) this.createTab(url)
    else this.loadURL(this.activeTab, url)
  }

  openLocalFile(filePath, newTab = false) {
    const resolved = path.resolve(filePath)
    /* PDF'ler Chromium'un çıplak görüntüleyicisi yerine Nexora PDF
       görüntüleyicisinde (ek açıklama + form katmanı) açılır. */
    const url = /\.pdf$/i.test(resolved)
      ? 'nexora://pdf?path=' + encodeURIComponent(resolved)
      : pathToFileURL(resolved).href
    if (newTab || !this.activeTab) this.createTab(url)
    else this.loadURL(this.activeTab, url)
  }

  openFileInfo(filePath, newTab = false) {
    const url = 'nexora://file?path=' + encodeURIComponent(path.resolve(filePath))
    if (newTab || !this.activeTab) this.createTab(url)
    else this.loadURL(this.activeTab, url)
  }

  async openArchiveDialog() {
    const result = await this.ctx.archives.open(this.base)
    if (result.ok) this.openArchive(result.info.path)
    else if (result.error) this.toast('Arşiv açılamadı: ' + result.error)
  }

  async openPdfDialog() {
    const result = await dialog.showOpenDialog(this.base, {
      title: 'PDF dosyası aç',
      properties: ['openFile'],
      filters: [{ name: 'PDF belgesi', extensions: ['pdf'] }]
    })
    if (result.canceled || !result.filePaths.length) return
    this.openLocalFile(result.filePaths[0], true)
  }

  setSetting(key, value) {
    const settings = this.store.get('settings')
    settings[key] = value
    this.store.set('settings', settings)
    if (key === 'theme') {
      nativeTheme.themeSource = value === 'system' ? 'system' : value
    }
    if (key === 'adBlock' && this.ctx.adblock) {
      this.ctx.adblock.emit('changed', this.ctx.adblock.status())
    }
    if (/^ai/.test(key) && this.ctx.ai) {
      this.ctx.ai.emit('changed', this.ctx.ai.status())
    }
    if (/^sync/.test(key) && this.ctx.sync) {
      this.ctx.sync.restartTimer()
      this.ctx.sync.emit('changed', this.ctx.sync.status())
    }
    if (/^telemetry/.test(key) && this.ctx.telemetry) {
      this.ctx.telemetry.configure(settings)
    }
    if (key === 'httpsUpgrade') {
      this.httpsFallbacks.clear()
      this.httpsFallbackNotified.clear()
    }
    if (key === 'tabSleep' && value === false) this.wakeAllSleeping()
    if (key === 'dohProvider' || key === 'dohServers') {
      require('./doh').applyDoh(app, settings)
    }
    if ((key === 'safeBrowsing' || key === 'httpsUpgrade' || key === 'safeBrowsingListUrl') && this.ctx.safeBrowsing) {
      this.ctx.safeBrowsing.configure()
    }
    this.ctx.broadcastSettings()
    this.pushState()
  }

  toast(message) {
    if (this.chromeWc && !this.chromeWc.isDestroyed()) this.chromeWc.send('toast', { message })
  }

  pushState(force = false) {
    if (this.destroyed || !this.chromeWc || this.chromeWc.isDestroyed()) return
    if (this._pushTimer && !force) return
    this._pushTimer = setTimeout(() => {
      this._pushTimer = null
      this.sendState()
    }, 16)
    if (force) {
      clearTimeout(this._pushTimer)
      this._pushTimer = null
      this.sendState()
    }
  }

  statePayload() {
    const tabs = []
    for (const tab of this.tabs.values()) {
      /* Uyuyan sekmenin geri/ileri durumu uyumadan önceki son durumdur. */
      const nav = tab.sleeping
        ? { back: !!tab.sleepBack, forward: !!tab.sleepForward }
        : navState(tab.wc)
      let audible = !!tab.audible
      if (!tab.sleeping) {
        try {
          audible = audible || tab.wc.isCurrentlyAudible()
        } catch {
          /* yoksay */
        }
      }
      tabs.push({
        id: tab.id,
        title: tab.title || titleFromURL(tab.url),
        url: tab.url,
        favicon: tab.favicon,
        loading: tab.loading,
        audible,
        muted: tab.muted,
        crashed: !!tab.crashed,
        crashReason: typeof tab.crashReason === 'string' ? tab.crashReason : '',
        crashCount: Number(tab.crashCount || 0),
        active: tab.id === this.activeId,
        groupId: tab.groupId || null,
        pinned: !!tab.pinned,
        split: tab.id === this.splitId,
        sleeping: !!tab.sleeping,
        translated: !!tab.translated,
        translateTarget: tab.translateTarget || null,
        translateCount: Number(tab.translateCount || 0),
        translating: !!tab.translating,
        canGoBack: nav.back,
        canGoForward: nav.forward,
        internal: isInternalURL(tab.url)
      })
    }
    const active = this.activeTab
    const activeNav = active && active.wc ? navState(active.wc) : { back: false, forward: false }
    const settings = this.store.get('settings')
    const downloads = this.ctx.downloads.progress()
    const groups = [...this.groups.values()].map((group) => ({
      id: group.id,
      name: group.name,
      color: group.color,
      colorHex: groupColor(group.color).value,
      collapsed: !!group.collapsed
    }))
    return {
      tabs,
      groups,
      activeId: this.activeId,
      canGoBack: activeNav.back,
      canGoForward: activeNav.forward,
      loading: active ? active.loading : false,
      incognito: this.incognito,
      splitId: this.splitId,
      maximized: this.base.isMaximized(),
      fullscreen: this.base.isFullScreen(),
      bookmarkBar: !!settings.bookmarkBar,
      bookmarks: this.store.get('bookmarks', []).map((b) => ({
        id: b.id,
        title: b.title,
        url: b.url,
        folderId: b.folderId || null
      })),
      bookmarkFolders: bookmarkTree.sanitizeFolders(this.store.get('bookmarkFolders', []))
        .map((folder) => ({ id: folder.id, name: folder.name, parentId: folder.parentId || null })),
      downloads,
      adblock: this.ctx.adblock
        ? { enabled: !!this.ctx.adblock.enabled, blocked: this.ctx.adblock.status().blocked }
        : { enabled: false, blocked: 0 },
      findOpen: !!this.findOpen,
      zoom: active ? active.zoom : 0,
      theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
    }
  }

  sendState() {
    if (this.destroyed || !this.chromeWc || this.chromeWc.isDestroyed()) return
    this.chromeWc.send('state', this.statePayload())
  }
}

/* Chromium `validatedURL` ile kaydettiğimiz hedef arasında sondaki eğik
   çizgi veya URL normalizasyonu farkı olabilir. */
function sameNavigation(left, right) {
  const a = String(left == null ? '' : left)
  const b = String(right == null ? '' : right)
  if (!a || !b) return false
  if (a === b) return true
  try {
    const ua = new URL(a)
    const ub = new URL(b)
    return ua.origin === ub.origin &&
      ua.pathname === ub.pathname &&
      ua.search === ub.search &&
      ua.hash === ub.hash
  } catch {
    return false
  }
}

module.exports = { NexoraWindow, navState }
