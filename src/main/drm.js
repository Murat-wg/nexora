'use strict'

/* DRM / EME durumu ve sistem tarayıcısında açma.

   Widevine CDM resmi Electron dağıtımında bulunmadığından EME gerektiren
   içerik (Netflix, Spotify, Prime Video vb.) Nexora'da oynatılamaz. Nexora
   bunu gizlemez: sayfa EME isteğini reddettiğinde ana süreç sayfaya Türkçe
   bir bilgi çubuğu gösterir; kullanıcı isterse sayfayı sistem tarayıcısında
   açar.

   Bu modül hiçbir ağ çağrısı yapmaz; CDM taraması yerel dosya kontrolüdür.
   `openInSystemBrowser` yalnızca http(s) adresleri kabul eder. */

const fs = require('node:fs')
const path = require('node:path')
const { execFile } = require('node:child_process')

const CDM_FILES = {
  win32: ['widevinecdm.dll'],
  linux: ['libwidevinecdm.so'],
  darwin: ['widevinecdm.dylib', 'libwidevinecdm.dylib']
}

const DRM_SYSTEMS = [
  'com.widevine.alpha',
  'com.microsoft.playready',
  'com.apple.fps',
  'com.apple.fps.1_0',
  'com.apple.fps.2_0',
  'com.apple.fps.3_0',
  'com.adobe.primetime'
]

const MAX_OPENS_PER_URL = 3

function isDrmKeySystem(value) {
  const ks = String(value || '').trim().toLowerCase()
  if (!ks) return false
  if (DRM_SYSTEMS.includes(ks)) return true
  if (/^com\.apple\.fps(\.|$)/.test(ks)) return true
  return /widevine|playready|fairplay|primetime/.test(ks)
}

function defaultRoots() {
  const roots = []
  try {
    if (process.execPath) roots.push(path.dirname(process.execPath))
  } catch {
    /* yok say */
  }
  try {
    if (process.resourcesPath) roots.push(process.resourcesPath)
  } catch {
    /* yok say */
  }
  return roots
}

/* Kök dizinde ve bir sekiye kadar alt dizinlerde CDM dosyasını arar. */
function locateCdm(root, files) {
  for (const file of files) {
    const direct = path.join(root, file)
    try {
      if (fs.statSync(direct).isFile()) return direct
    } catch {
      /* yok say */
    }
  }
  let entries = []
  try {
    entries = fs.readdirSync(root, { withFileTypes: true }).slice(0, 64)
  } catch {
    return null
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    for (const file of files) {
      const candidate = path.join(root, entry.name, file)
      try {
        if (fs.statSync(candidate).isFile()) return candidate
      } catch {
        /* yok say */
      }
    }
  }
  return null
}

/** Widevine CDM varlığını yerel olarak tarar (ağ çağrısı yok). */
function widevineStatus(roots, platform) {
  const dirs = (roots || defaultRoots()).filter(Boolean)
  const files = CDM_FILES[platform || process.platform] || CDM_FILES.win32
  for (const root of dirs) {
    const found = locateCdm(root, files)
    if (found) return { available: true, path: found, root }
  }
  return { available: false, path: null, roots: dirs }
}

/* ------------------------------------------------------------------ */
/* Sayfa dünyasına enjekte edilen betikler                           */
/* ------------------------------------------------------------------ */

/* EME isteğini yakalar; istek reddedildiğinde preload köprüsü üzerinden
   ana sürece bildirir. `did-navigate` ve `did-finish-load` sırasında
   çalıştırılır; bayrak çift kurulumu engeller. */
function buildEmeProbeScript() {
  return `(() => {
  const FLAG = Symbol.for('nexora.emeProbe');
  if (window[FLAG]) return;
  window[FLAG] = true;
  const report = (keySystem) => {
    try {
      const bridge = window.nexoraWeb && window.nexoraWeb.drm;
      if (bridge && typeof bridge.report === 'function') bridge.report(String(keySystem || ''));
    } catch { /* yok say */ }
  };
  try {
    const proto = Navigator.prototype;
    const orig = proto.requestMediaKeySystemAccess;
    if (typeof orig !== 'function') return;
    proto.requestMediaKeySystemAccess = function (keySystem, configs) {
      let result;
      try {
        result = orig.call(this, keySystem, configs);
      } catch (err) {
        report(keySystem);
        throw err;
      }
      try {
        Promise.resolve(result).catch(() => { report(keySystem); });
      } catch { /* yok say */ }
      return result;
    };
  } catch { /* yok say */ }
})()`
}

const EME_NOTICE_CSS = `
#nexora-drm-notice {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 2147483647;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  box-sizing: border-box;
  background: #14161d;
  color: #e8eaf0;
  font: 13px/1.45 system-ui, -apple-system, 'Segoe UI', sans-serif;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.45);
}
#nexora-drm-notice .nexora-drm-text {
  flex: 1;
  min-width: 0;
}
#nexora-drm-notice button {
  border: 0;
  border-radius: 6px;
  padding: 7px 12px;
  cursor: pointer;
  font: 600 12.5px/1 system-ui, -apple-system, 'Segoe UI', sans-serif;
}
#nexora-drm-notice .nexora-drm-open {
  background: #4c8dff;
  color: #ffffff;
}
#nexora-drm-notice .nexora-drm-close {
  background: transparent;
  color: #9aa0ad;
}
`

/* Bilgi çubuğunu kurar. Kapatma seçimi sessionStorage'da tutulur; aynı
   sekmede yeniden yüklemelerde çubuk tekrar gösterilmez. */
function buildEmeNoticeScript(opts = {}) {
  const target = JSON.stringify(String(opts.url || ''))
  const keySystem = JSON.stringify(String(opts.keySystem || ''))
  return `(() => {
  try {
    if (sessionStorage.getItem('nexoraDrmDismissed') === '1') return;
    if (document.getElementById('nexora-drm-notice')) return;
    const TARGET = ${target};
    const bar = document.createElement('div');
    bar.id = 'nexora-drm-notice';
    bar.setAttribute('role', 'alert');
    bar.setAttribute('data-key-system', ${keySystem});
    const text = document.createElement('span');
    text.className = 'nexora-drm-text';
    text.textContent = 'Bu sayfa DRM (Widevine) gerektiriyor; Nexora bu içeriği oynatamıyor. İzlemek için sayfayı sistem tarayıcısında açabilirsiniz.';
    const open = document.createElement('button');
    open.className = 'nexora-drm-open';
    open.type = 'button';
    open.textContent = 'Sistem tarayıcısında aç';
    open.addEventListener('click', () => {
      try {
        const bridge = window.nexoraWeb && window.nexoraWeb.drm;
        if (bridge && typeof bridge.openExternal === 'function') bridge.openExternal(TARGET);
      } catch { /* yok say */ }
    });
    const close = document.createElement('button');
    close.className = 'nexora-drm-close';
    close.type = 'button';
    close.textContent = 'Kapat';
    close.addEventListener('click', () => {
      try { sessionStorage.setItem('nexoraDrmDismissed', '1'); } catch { /* yok say */ }
      try { bar.remove(); } catch { /* yok say */ }
    });
    bar.appendChild(text);
    bar.appendChild(open);
    bar.appendChild(close);
    const host = document.documentElement || document.body;
    if (host) host.appendChild(bar);
  } catch { /* yok say */ }
})()`
}

/* ------------------------------------------------------------------ */
/* webContents başına durum                                          */
/* ------------------------------------------------------------------ */

const cssKeys = new WeakMap()
const notifiedUrls = new WeakMap()
const openCounts = new WeakMap()
const stats = { reports: 0, notices: 0, opens: 0 }

function statsSnapshot() {
  return { ...stats }
}

function recordReport() {
  stats.reports += 1
}

/** EME reddi için bu adreste daha önce bildirim yapılmadıysa true döner. */
function shouldNotify(wc, url) {
  const key = String(url || '')
  if (notifiedUrls.get(wc) === key) return false
  notifiedUrls.set(wc, key)
  return true
}

function hasNoticed(wc, url) {
  return notifiedUrls.get(wc) === String(url || '')
}

/* Bilgi çubuğunu sayfaya enjekte eder. */
async function showNotice(wc, opts = {}) {
  try {
    if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return false
    let key = null
    try {
      key = await wc.insertCSS(EME_NOTICE_CSS)
    } catch {
      /* çubuk stilsiz de çalışır */
    }
    const old = cssKeys.get(wc)
    cssKeys.set(wc, key)
    if (old && typeof wc.removeInsertedCSS === 'function') {
      try {
        await wc.removeInsertedCSS(old)
      } catch {
        /* yok say */
      }
    }
    await wc.executeJavaScript(buildEmeNoticeScript(opts), true)
    stats.notices += 1
    return true
  } catch {
    return false
  }
}

/** EME bildirim akışı: yalnızca bir kez, yalnızca http(s) sayfada. */
async function notify(wc, url, keySystem) {
  if (!/^https?:\/\//i.test(String(url || ''))) return false
  if (!shouldNotify(wc, url)) return false
  return showNotice(wc, { url, keySystem })
}

function canOpen(wc, url) {
  const key = String(url || '')
  if (!hasNoticed(wc, key)) return false
  const counts = openCounts.get(wc) || {}
  return (counts[key] || 0) < MAX_OPENS_PER_URL
}

function noteOpen(wc, url) {
  const key = String(url || '')
  const counts = openCounts.get(wc) || {}
  counts[key] = (counts[key] || 0) + 1
  openCounts.set(wc, counts)
  stats.opens += 1
}

/** EME probunu http(s) sayfaya kurar (did-navigate / did-finish-load). */
async function installProbe(wc, url) {
  try {
    if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return false
    if (!/^https?:\/\//i.test(String(url || ''))) return false
    await wc.executeJavaScript(buildEmeProbeScript(), true)
    return true
  } catch {
    return false
  }
}

/* ------------------------------------------------------------------ */
/* Sistem tarayıcısında açma                                         */
/* ------------------------------------------------------------------ */

/* Nexora varsayılan seçildiğinde `shell.openExternal` kendisini açar;
   bu durumda bilinen tarayıcı kurulumları doğrudan çalıştırılır. */
function systemBrowserCandidates(env = process.env, platform = process.platform) {
  if (platform !== 'win32') return []
  const pf86 = env['ProgramFiles(x86)'] || ''
  const pf = env['ProgramFiles'] || ''
  const local = env.LOCALAPPDATA || ''
  const dirs = [
    pf86 && path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    pf && path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    local && path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf && path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    local && path.join(local, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    pf && path.join(pf, 'Mozilla Firefox', 'firefox.exe'),
    pf86 && path.join(pf86, 'Mozilla Firefox', 'firefox.exe')
  ]
  return dirs.filter(Boolean)
}

function defaultOpenExternal(url) {
  const { shell } = require('electron')
  return shell.openExternal(url)
}

/**
 * Sayfayı sistem (varsayılan) tarayıcısında açar.
 * `isDefault` doğruysa ve Nexora varsayılan ise önce bilinen tarayıcı
 * kurulumları denenir; bulunamazsa `shell.openExternal` kullanılır.
 */
async function openInSystemBrowser(url, deps = {}) {
  const target = String(url || '')
  if (!/^https?:\/\//i.test(target)) {
    return { ok: false, reason: 'Yalnızca http(s) adresleri açılabilir' }
  }
  const platform = deps.platform || process.platform
  const env = deps.env || process.env
  const exists = deps.existsSync || fs.existsSync
  const isDefault = typeof deps.isDefault === 'function' ? deps.isDefault() : !!deps.isDefault

  if (platform === 'win32' && isDefault) {
    const candidates = deps.candidates || systemBrowserCandidates(env, platform)
    for (const exe of candidates) {
      try {
        if (!exists(exe)) continue
        const spawn = deps.spawn || execFile
        const child = spawn(exe, [target], { windowsHide: true, detached: true, stdio: 'ignore' })
        if (child && typeof child.unref === 'function') child.unref()
        /* Adaylar Windows yolu olduğundan path.win32 kullanılır; Linux CI'da
           da doğru dosya adı döner. */
        return { ok: true, browser: path.win32.basename(exe) }
      } catch {
        /* sıradaki kurulum denenir */
      }
    }
  }

  const open = deps.openExternal || defaultOpenExternal
  try {
    await open(target)
    return { ok: true, browser: 'varsayılan tarayıcı' }
  } catch (err) {
    return { ok: false, reason: err && err.message ? err.message : 'Açılamadı' }
  }
}

module.exports = {
  CDM_FILES,
  DRM_SYSTEMS,
  EME_NOTICE_CSS,
  isDrmKeySystem,
  widevineStatus,
  buildEmeProbeScript,
  buildEmeNoticeScript,
  installProbe,
  notify,
  shouldNotify,
  hasNoticed,
  showNotice,
  canOpen,
  noteOpen,
  recordReport,
  statsSnapshot,
  systemBrowserCandidates,
  openInSystemBrowser
}
