'use strict'

const fs = require('fs')
const path = require('path')
const { app } = require('electron')
const { safeFeedURL } = require('./feed-url')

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

/* safeFeedURL() ortak feed-url.js içinde: HTTPS veya yerel sunucu,
   .example/.ornek yer tutucuları ve kullanıcı bilgisi reddedilir. */

/* electron-updater feed'i app-update.yml içinden gelir; ortam değişkeni
   olmasa bile paketlenmiş adresi doğrulamamız gerekir. v6'da getFeedURL()
   "Deprecated. Do not use it." döndürdüğü için dosyayı doğrudan okuyoruz. */
function configuredFeedURL() {
  try {
    const resources = process.resourcesPath || path.dirname(app.getAppPath())
    for (const name of ['app-update.yml', 'app-update.yaml']) {
      const file = path.join(resources, name)
      if (!fs.existsSync(file)) continue
      const text = fs.readFileSync(file, 'utf8')
      const match = /^\s*url:\s*(.+?)\s*$/m.exec(text)
      if (match) return match[1].replace(/^['"]|['"]$/g, '')
    }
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

  /* Yapılandırma hataları yalnızca loglanır; açılışta kullanıcıya güncelleme
     hatası gösterilmez. Elle denetimde check() aynı hatayı bildirir. */
  let feedError = ''
  const feed = process.env.NEXORA_UPDATE_URL
  if (feed) {
    const safe = safeFeedURL(feed)
    if (!safe) {
      feedError = 'Güncelleme adresi güvensiz: yalnızca HTTPS veya yerel sunucu'
      console.error('[nexora] güvensiz veya placeholder güncelleme adresi yoksayıldı')
    } else {
      try {
        autoUpdater.setFeedURL({ provider: 'generic', url: safe })
        status.feed = safe
      } catch (err) {
        feedError = 'Güncelleme adresi geçersiz: ' + err.message
        console.error('[nexora] güncelleme adresi ayarlanamadı:', err.message)
      }
    }
  }

  /* Ortam değişkeni yoksa electron-updater adresi app-update.yml'den okur.
     Paketlenmiş build bir yer tutucu (.example/.ornek) ile dağıtılmış olabilir;
     bu durumda hiçbir ağ isteği yapmadan güncellemeleri devre dışı bırakırız. */
  /* Geçerli bir ortam değişkeni paketlenmiş adresi geçersiz kılar; placeholder
     app-update.yml yeniden denetlenmez. Aksi hâlde yerel test ve kurumsal
     feed override'ı paketlenmiş placeholder yüzünden çalışmazdı. */
  if (!feedError && !status.feed && app.isPackaged) {
    const configured = configuredFeedURL()
    if (configured) {
      const safe = safeFeedURL(configured)
      if (!safe) {
        feedError = 'Paketlenmiş güncelleme adresi güvensiz veya yer tutucu (.example/.ornek)'
        console.error('[nexora] paketlenmiş güncelleme adresi reddedildi:', configured)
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
