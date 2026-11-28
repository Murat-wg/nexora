'use strict'

const { app } = require('electron')

/* electron-updater isteğe bağlı: paketlenmemiş ortamda ya da bağımlılık
   yoksa uygulama yine de sorunsuz açılmalı. */
let autoUpdater = null
try {
  autoUpdater = require('electron-updater').autoUpdater
} catch (err) {
  autoUpdater = null
}

let ctx = null
let wired = false
let status = { state: 'idle' }
let lastCheckManual = false
let feedErrorState = ''

function isPlaceholderHost(host) {
  const value = String(host || '').toLowerCase()
  return value === 'example' || value.endsWith('.example') ||
    value === 'example.com' || value.endsWith('.example.com')
}

/* Yalnızca güvenli bir HTTPS feed'e izin verir. Yerel güncelleme sunucusu
   için localhost HTTP istisnası vardır; .example placeholder'ı reddedilir. */
function safeFeedURL(raw) {
  try {
    const u = new URL(String(raw == null ? '' : raw).trim())
    if (u.username || u.password) return null
    if (u.protocol === 'https:') {
      if (isPlaceholderHost(u.hostname)) return null
      return u.href
    }
    if (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname.toLowerCase())) {
      return u.href
    }
    return null
  } catch {
    return null
  }
}

/* electron-updater feed'i app-update.yml içinden gelir; ortam değişkeni
   olmasa bile paketlenmiş adresi doğrulamamız gerekir. */
function configuredFeedURL() {
  try {
    const feed = autoUpdater && typeof autoUpdater.getFeedURL === 'function'
      ? autoUpdater.getFeedURL()
      : null
    if (typeof feed === 'string') return feed
    if (feed && typeof feed.url === 'string') return feed.url
  } catch {
    /* yoksay */
  }
  return ''
}

function broadcast(patch) {
  status = { ...status, ...patch }
  if (!ctx) return
  for (const win of ctx.windows) {
    if (win.destroyed) continue
    try {
      if (win.chromeWc && !win.chromeWc.isDestroyed()) {
        win.chromeWc.send('update-status', status)
      }
    } catch {
      /* yoksay */
    }
  }
}

function toastAll(message) {
  if (!ctx) return
  for (const win of ctx.windows) {
    try {
      win.toast(message)
    } catch {
      /* yoksay */
    }
  }
}

function wire() {
  if (wired || !autoUpdater) return
  wired = true

  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('checking-for-update', () => {
    broadcast({ state: 'checking', message: 'Güncelleme denetleniyor…' })
  })

  autoUpdater.on('update-available', (info) => {
    broadcast({
      state: 'available',
      version: info && info.version,
      message: `Nexora ${info && info.version ? info.version : ''} hazır`
    })
    toastAll('Yeni Nexora sürümü bulundu')
  })

  autoUpdater.on('update-not-available', () => {
    broadcast({ state: 'none', message: 'Nexora güncel' })
    toastAll('Nexora güncel')
  })

  autoUpdater.on('download-progress', (p) => {
    const percent = Math.round(p && p.percent ? p.percent : 0)
    broadcast({ state: 'downloading', percent, message: `İndiriliyor… %${percent}` })
  })

  autoUpdater.on('update-downloaded', (info) => {
    broadcast({
      state: 'downloaded',
      version: info && info.version,
      percent: 100,
      message: 'Güncelleme indirildi — yeniden başlatınca kurulacak'
    })
    toastAll('Güncelleme indirildi, yeniden başlatabilirsiniz')
  })

  autoUpdater.on('error', (err) => {
    const message = err && err.message ? err.message : String(err)
    console.error('[nexora] güncelleme hatası:', message)
    /* Arka plan denetimlerinde kullanıcıyı rahatsız etme; yalnızca elle
       denetimde ve indirme sırasında hata bildir. */
    if (!lastCheckManual && status.state !== 'downloading') return
    broadcast({ state: 'error', message: 'Güncelleme hatası: ' + message })
  })
}

function init(context) {
  ctx = context
  if (!autoUpdater) {
    status = { state: 'unavailable', message: 'Güncelleyici bulunamadı' }
    return
  }
  wire()

  let feedError = ''
  const feed = process.env.NEXORA_UPDATE_URL
  if (feed) {
    const safe = safeFeedURL(feed)
    if (!safe) {
      feedError = 'Güncelleme adresi güvensiz: yalnızca HTTPS veya yerel sunucu'
      console.error('[nexora] güvensiz veya placeholder güncelleme adresi yoksayıldı')
      broadcast({ state: 'error', message: feedError })
    } else {
      try {
        autoUpdater.setFeedURL({ provider: 'generic', url: safe })
        status.feed = safe
      } catch (err) {
        feedError = 'Güncelleme adresi geçersiz: ' + err.message
        broadcast({ state: 'error', message: feedError })
      }
    }
  }

  /* Ortam değişkeni yoksa electron-updater adresi app-update.yml'den okur.
     Paketlenmiş build bir yer tutucu (.example) ile dağıtılmış olabilir;
     bu durumda hiçbir ağ isteği yapmadan güncellemeleri devre dışı bırakırız. */
  if (!feedError && app.isPackaged) {
    const configured = configuredFeedURL()
    if (configured) {
      const safe = safeFeedURL(configured)
      if (!safe) {
        feedError = 'Paketlenmiş güncelleme adresi güvensiz veya yer tutucu (.example)'
        console.error('[nexora] paketlenmiş güncelleme adresi reddedildi:', configured)
        broadcast({ state: 'error', message: feedError })
      } else if (!status.feed) {
        status.feed = safe
      }
    }
  }
  feedErrorState = feedError

  if (app.isPackaged && !feedErrorState) {
    setTimeout(() => {
      check(false)
    }, 12000)
  }
}

async function check(manual) {
  lastCheckManual = !!manual
  if (feedErrorState) {
    broadcast({ state: 'error', message: feedErrorState })
    if (manual) toastAll('Güncelleme adresi geçersiz')
    return status
  }
  if (!app.isPackaged) {
    broadcast({ state: 'dev', message: 'Güncellemeler yalnızca kurulu sürümde denetlenir' })
    if (manual) toastAll('Güncelleme yalnızca kurulu sürümde denetlenir')
    return status
  }
  if (!autoUpdater) {
    broadcast({ state: 'unavailable', message: 'Güncelleyici bulunamadı' })
    return status
  }
  wire()
  try {
    broadcast({ state: 'checking', message: 'Güncelleme denetleniyor…' })
    await autoUpdater.checkForUpdates()
  } catch (err) {
    broadcast({
      state: 'error',
      message: 'Güncelleme denetlenemedi: ' + (err && err.message ? err.message : String(err))
    })
    if (manual) toastAll('Güncelleme denetlenemedi')
  }
  return status
}

async function download() {
  if (feedErrorState) {
    broadcast({ state: 'error', message: feedErrorState })
    return status
  }
  if (!app.isPackaged || !autoUpdater) {
    broadcast({ state: 'dev', message: 'Güncelleme indirme yalnızca kurulu sürümde çalışır' })
    return status
  }
  if (status.state === 'downloading' || status.state === 'downloaded') return status
  try {
    await autoUpdater.downloadUpdate()
  } catch (err) {
    broadcast({
      state: 'error',
      message: 'Güncelleme indirilemedi: ' + (err && err.message ? err.message : String(err))
    })
  }
  return status
}

function install() {
  if (feedErrorState) {
    broadcast({ state: 'error', message: feedErrorState })
    return false
  }
  if (!app.isPackaged || !autoUpdater) {
    broadcast({ state: 'dev', message: 'Güncelleme kurulumu yalnızca kurulu sürümde çalışır' })
    return false
  }
  if (status.state !== 'downloaded') {
    broadcast({ state: 'error', message: 'Önce güncellemeyi indirin' })
    return false
  }
  setImmediate(() => {
    try {
      autoUpdater.quitAndInstall(false, true)
    } catch (err) {
      broadcast({ state: 'error', message: 'Kurulum başlatılamadı: ' + err.message })
    }
  })
  return true
}

module.exports = {
  init,
  check,
  download,
  install,
  safeFeedURL,
  getStatus: () => status
}
