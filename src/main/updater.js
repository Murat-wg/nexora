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

/* Yalnızca güvenli bir HTTPS feed'e izin verir. Yerel güncelleme sunucusu
   için localhost HTTP istisnası vardır; .example placeholder'ı reddedilir. */
function safeFeedURL(raw) {
  try {
    const u = new URL(String(raw == null ? '' : raw).trim())
    if (u.username || u.password) return null
    if (u.protocol === 'https:') {
      const host = u.hostname.toLowerCase()
      if (host === 'example' || host.endsWith('.example')) return null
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

  const feed = process.env.NEXORA_UPDATE_URL
  if (feed) {
    const safe = safeFeedURL(feed)
    if (!safe) {
      console.error('[nexora] güvensiz veya placeholder güncelleme adresi yoksayıldı')
      broadcast({ state: 'error', message: 'Güncelleme adresi güvensiz: yalnızca HTTPS veya yerel sunucu' })
    } else {
      try {
        autoUpdater.setFeedURL({ provider: 'generic', url: safe })
        status.feed = safe
      } catch (err) {
        broadcast({ state: 'error', message: 'Güncelleme adresi geçersiz: ' + err.message })
      }
    }
  }

  if (app.isPackaged) {
    setTimeout(() => {
      check(false)
    }, 12000)
  }
}

async function check(manual) {
  lastCheckManual = !!manual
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
  getStatus: () => status
}
