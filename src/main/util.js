'use strict'

const path = require('node:path')

/**
 * Ortak yardımcılar: arama motorları, adres çözümleme, öneriler.
 */

const SEARCH_ENGINES = {
  google: {
    name: 'Google',
    search: 'https://www.google.com/search?q=%s',
    suggest: 'https://suggestqueries.google.com/complete/search?client=firefox&q=%s'
  },
  bing: {
    name: 'Bing',
    search: 'https://www.bing.com/search?q=%s',
    suggest: 'https://www.bing.com/osjson.aspx?query=%s'
  },
  duckduckgo: {
    name: 'DuckDuckGo',
    search: 'https://duckduckgo.com/?q=%s',
    suggest: 'https://duckduckgo.com/ac/?q=%s&type=list'
  },
  yandex: {
    name: 'Yandex',
    search: 'https://yandex.com.tr/search/?text=%s',
    suggest: 'https://suggest.yandex.com.tr/suggest-ff.cgi?part=%s'
  },
  brave: {
    name: 'Brave',
    search: 'https://search.brave.com/search?q=%s',
    suggest: 'https://search.brave.com/api/suggest?q=%s&source=web'
  },
  ecosia: {
    name: 'Ecosia',
    search: 'https://www.ecosia.org/search?q=%s',
    suggest: 'https://ac.ecosia.org/autocomplete?q=%s&type=list'
  }
}

const INTERNAL_HOSTS = new Set([
  'baslangic',
  'newtab',
  'settings',
  'history',
  'bookmarks',
  'downloads',
  'extensions',
  'store',
  'archives',
  'file',
  'pdf',
  'adblock',
  'blocked',
  'httpwarning',
  'crashed',
  'ai',
  'sync',
  'apps',
  'devtools',
  'processes',
  'error',
  'about',
  'profiles',
  'import',
  'passwords',
  'permissions',
  'sessions',
  'translate',
  'shortcuts',
  'diagnostics'
])

function engineInfo(key) {
  return SEARCH_ENGINES[key] || SEARCH_ENGINES.google
}

function buildSearchURL(query, engineKey) {
  const engine = engineInfo(engineKey)
  return engine.search.replace('%s', encodeURIComponent(query))
}

function isInternalURL(url) {
  if (typeof url !== 'string') return false
  if (!url.startsWith('nexora://')) return false
  try {
    return INTERNAL_HOSTS.has(new URL(url).hostname)
  } catch {
    return false
  }
}

/* Dahili host adını servis edilecek HTML sayfasına çevirir.
   'baslangic' kullanıcıya görünen eski ad; dosya adı setup.html. */
function internalPageName(host) {
  const value = String(host == null ? '' : host).toLowerCase()
  if (value === 'baslangic') return 'setup'
  return INTERNAL_HOSTS.has(value) ? value : 'newtab'
}

function looksLikeHost(text) {
  if (/\s/.test(text)) return false
  if (/^localhost(:\d{1,5})?([/?#].*)?$/i.test(text)) return true
  if (/^\d{1,3}(\.\d{1,3}){3}(:\d{1,5})?([/?#].*)?$/.test(text)) return true
  // en az bir nokta + geçerli TLD benzeri bitiş
  return /^[^\s/?#@]+\.[a-z]{2,}(:\d{1,5})?([/?#].*)?$/i.test(text)
}

/**
 * Kullanıcının adres çubuğuna yazdığını gerçek bir URL'ye dönüştürür.
 */
function normalizeInput(raw, engineKey) {
  const text = String(raw || '').trim()
  if (!text) return null

  if (/^nexora:\/\//i.test(text)) {
    try {
      const u = new URL(text)
      if (!INTERNAL_HOSTS.has(u.hostname)) return 'nexora://newtab'
      return text
    } catch {
      return 'nexora://newtab'
    }
  }
  if (/^(https?|file|ftp|mailto|tel):/i.test(text)) return text
  if (/^about:blank$/i.test(text)) return 'about:blank'

  if (looksLikeHost(text)) return 'https://' + text

  return buildSearchURL(text, engineKey)
}

function hostOf(url) {
  try {
    const u = new URL(url)
    if (u.protocol === 'nexora:') return 'nexora'
    if (u.protocol === 'file:') return 'dosya'
    return u.hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

function prettyURL(url) {
  if (!url) return ''
  if (isInternalURL(url)) {
    try {
      const u = new URL(url)
      return 'nexora://' + u.hostname
    } catch {
      return url
    }
  }
  let out = url.replace(/^https?:\/\//i, '').replace(/\/$/, '')
  return out
}

function displayPath(url) {
  try {
    const u = new URL(url)
    const p = decodeURIComponent(u.pathname || '/')
    return p === '/' ? '' : p
  } catch {
    return ''
  }
}

/** Farklı motorların autocomplete yanıtlarından önerileri çıkarır. */
function extractSuggestions(payload, query) {
  const out = []
  const seen = new Set()
  const q = String(query || '').toLowerCase()

  const walk = (node, depth) => {
    if (out.length >= 10 || depth > 6 || node == null) return
    if (typeof node === 'string') {
      const s = node.trim()
      if (s && s.toLowerCase() !== q && !/^https?:/i.test(s) && s.length < 140) {
        const key = s.toLowerCase()
        if (!seen.has(key)) {
          seen.add(key)
          out.push(s)
        }
      }
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1)
      return
    }
    if (typeof node === 'object') {
      if (typeof node.phrase === 'string') {
        walk(node.phrase, depth + 1)
        return
      }
      for (const key of ['suggestions', 'results', 'data', 'items', 'queries']) {
        if (node[key]) walk(node[key], depth + 1)
      }
      if (!out.length) {
        for (const v of Object.values(node)) {
          if (typeof v === 'string' || Array.isArray(v)) walk(v, depth + 1)
        }
      }
    }
  }

  try {
    walk(payload, 0)
  } catch {
    /* yoksay */
  }
  return out.slice(0, 8)
}

/* Varsayılan gizlilik ilkesi: arayüz uzak favicon isteği yapmaz.
   Yerel rozetler renderer tarafında data-URI ile üretilir. */
function faviconURLFor() {
  return null
}

/* Windows ShellExecute ile çalıştırılabilecek uzantılar. Bunlar indirme
   listesinden veya güvenli dosya sayfasından asla sistem uygulamasına
   verilmemelidir. */
const EXECUTABLE_EXT = new Set([
  'exe', 'bat', 'cmd', 'com', 'scr', 'msi', 'msp', 'mst', 'hta', 'ps1',
  'psm1', 'pif', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'scf', 'lnk',
  'appref-ms', 'gadget', 'cpl', 'sys', 'drv', 'ocx'
])

function extensionOf(filePath) {
  return path.extname(String(filePath || '')).toLowerCase().replace(/^\./, '')
}

function isExecutableFile(filePath) {
  return EXECUTABLE_EXT.has(extensionOf(filePath))
}

/* WebDAV kimlik bilgileri yalnızca HTTPS veya yerel geri döngü üzerinden
   gönderilebilir; düz HTTP uzak sunucu şifreyi açık iletir. */
function safeWebDAVURL(raw) {
  let url
  try {
    url = new URL(String(raw == null ? '' : raw).trim())
  } catch {
    return null
  }
  if (url.protocol === 'https:') return url.toString()
  if (url.protocol === 'http:') {
    const host = url.hostname.toLowerCase()
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return url.toString()
  }
  return null
}

module.exports = {
  SEARCH_ENGINES,
  INTERNAL_HOSTS,
  engineInfo,
  buildSearchURL,
  normalizeInput,
  isInternalURL,
  internalPageName,
  hostOf,
  prettyURL,
  displayPath,
  extractSuggestions,
  faviconURLFor,
  looksLikeHost,
  isExecutableFile,
  safeWebDAVURL
}
