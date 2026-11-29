'use strict'

const i18n = window.NexoraI18n || {
  t: (_key, fallback) => fallback || '',
  apply: () => {}
}

function tr(key, fallback) {
  return i18n.t(key, fallback)
}

function applyI18n() {
  if (i18n.apply) i18n.apply(document)
}

$('#top').innerHTML = topbar(tr('sync', 'Bulut senkronizasyonu'))

const statusEl = $('#status')
const badgeEl = $('#stateBadge')
const stateLineEl = $('#stateLine')
const kvEl = $('#statusKV')
const errorEl = $('#errorNotice')
const providerSegEl = $('#providerSeg')
const folderFieldEl = $('#folderField')
const webdavFieldsEl = $('#webdavFields')
const folderInput = $('#folderInput')
const urlInput = $('#urlInput')
const userInput = $('#userInput')
const passInput = $('#passInput')
const passHintEl = $('#passHint')
const enabledSwitch = $('#enabledSwitch')
const autoSwitch = $('#autoSwitch')
const intervalSelect = $('#intervalSelect')
const saveBtn = $('#saveBtn')
const pickFolderBtn = $('#pickFolderBtn')
const runBtn = $('#runBtn')
const exportBtn = $('#exportBtn')
const importBtn = $('#importBtn')
const conflictListEl = $('#conflictList')
const conflictHintEl = $('#conflictHint')
const refreshConflictsBtn = $('#refreshConflictsBtn')
const backupPassInput = $('#backupPassInput')
const exportEncryptedBtn = $('#exportEncryptedBtn')
const importEncryptedBtn = $('#importEncryptedBtn')
const backupNoticeEl = $('#backupNotice')

const controls = [saveBtn, pickFolderBtn, runBtn, exportBtn, importBtn]
controls.forEach((button) => { button.dataset.label = button.textContent })

const STATE_LABELS = {
  idle: 'Bekliyor',
  syncing: 'Senkronize ediliyor',
  error: 'Hata',
  ok: 'Güncel'
}
const STATE_CLASSES = { idle: '', syncing: '', error: 'fail', ok: 'done' }
const PROVIDER_LABELS = { folder: 'Yerel klasör', webdav: 'WebDAV' }
const INTERVALS = [5, 15, 30, 60]

let status = {}
let conflicts = []
let statusTimer = null
let backupTimer = null
let busy = false

function showStatus(message, kind = '') {
  statusEl.textContent = message
  statusEl.className = kind ? `notice ${kind}` : 'notice'
  statusEl.hidden = !message
  clearTimeout(statusTimer)
  if (message) statusTimer = setTimeout(() => { statusEl.hidden = true }, 5000)
}

function syncCall(name, ...args) {
  if (!api.sync || typeof api.sync[name] !== 'function') throw new Error('Senkronizasyon API\'si kullanılamıyor')
  return api.sync[name](...args)
}

function providerOf(value) {
  return value && value.provider === 'webdav' ? 'webdav' : 'folder'
}

function lastSyncText(ts) {
  if (!ts) return 'Henüz senkronize edilmedi'
  return `${dayLabel(ts)} ${timeStr(ts)}`
}

function renderStatus(value) {
  const state = value.state || 'idle'
  const label = STATE_LABELS[state] || state
  badgeEl.textContent = label
  badgeEl.className = `badge-state ${STATE_CLASSES[state] || ''}`
  stateLineEl.textContent = value.enabled === false
    ? 'Senkronizasyon kapalı'
    : state === 'syncing'
      ? 'Veriler gönderiliyor…'
      : 'Son bilgiler aşağıda listelenir'

  kvEl.setAttribute('data-no-i18n', '')
  kvEl.innerHTML = `
    <dt>Durum</dt><dd>${esc(label)}</dd>
    <dt>Sağlayıcı</dt><dd>${esc(PROVIDER_LABELS[providerOf(value)])}</dd>
    <dt>Son senkronizasyon</dt><dd>${esc(lastSyncText(value.lastSync))}</dd>
    <dt>Profil</dt><dd>${esc((value.profile && value.profile.name) || 'Varsayılan')}</dd>
    <dt>Cihaz ID</dt><dd>${esc(value.deviceId || '—')}</dd>
    <dt>Son yazan cihaz</dt><dd>${esc(value.remoteDeviceId || '—')}</dd>
    <dt>Yeniden deneme</dt><dd>${esc(value.retryAttempt ? `${value.retryAttempt}/4 · ${Math.round((value.retryInMs || 0) / 1000)} sn` : 'Yok')}</dd>
    <dt>Otomatik senkron</dt><dd>${esc(value.auto ? `Açık · ${value.interval || 15} dakika` : 'Kapalı')}</dd>
  `

  errorEl.textContent = value.lastError || ''
  errorEl.hidden = !value.lastError
}

function renderForm(value) {
  const provider = providerOf(value)
  $$('[data-provider]', providerSegEl).forEach((button) => {
    button.classList.toggle('on', button.dataset.provider === provider)
  })

  const isFolder = provider === 'folder'
  folderFieldEl.hidden = !isFolder
  webdavFieldsEl.hidden = isFolder

  folderInput.value = value.folder || ''
  urlInput.value = value.url || ''
  userInput.value = value.user || ''
  passInput.value = ''
  passHintEl.textContent = value.hasPass
    ? 'Parola kayıtlı; değiştirmek için yeni bir parola yazın.'
    : 'Henüz parola kayıtlı değil.'

  enabledSwitch.classList.toggle('on', !!value.enabled)
  enabledSwitch.setAttribute('aria-checked', String(!!value.enabled))
  autoSwitch.classList.toggle('on', !!value.auto)
  autoSwitch.setAttribute('aria-checked', String(!!value.auto))
  intervalSelect.value = INTERVALS.includes(Number(value.interval)) ? String(value.interval) : '15'
}

function applyStatus(next) {
  status = next || {}
  renderStatus(status)
  renderForm(status)
}

function setBusy(value, activeButton, label) {
  busy = value
  controls.forEach((button) => {
    button.disabled = value
    button.textContent = button.dataset.label
  })
  if (value && activeButton) activeButton.textContent = label || activeButton.dataset.label
}

async function savePatch(patch, message) {
  try {
    applyStatus(await syncCall('configure', patch))
    showStatus(message, 'done')
    return true
  } catch (err) {
    showStatus('Ayarlar kaydedilemedi: ' + err.message, 'fail')
    return false
  }
}

providerSegEl.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-provider]')
  if (busy || !button) return
  const provider = button.dataset.provider
  if (provider === providerOf(status)) return
  await savePatch({ provider }, provider === 'webdav' ? 'WebDAV seçildi' : 'Yerel klasör seçildi')
})

pickFolderBtn.addEventListener('click', async () => {
  if (busy) return
  try {
    const folder = await syncCall('pickFolder')
    if (!folder) return
    folderInput.value = folder
    await savePatch({ folder }, 'Senkronizasyon klasörü güncellendi')
  } catch (err) {
    showStatus('Klasör seçilemedi: ' + err.message, 'fail')
  }
})

saveBtn.addEventListener('click', async () => {
  if (busy) return
  const patch = { provider: providerOf(status) }
  if (patch.provider === 'folder') {
    patch.folder = folderInput.value.trim()
  } else {
    patch.url = urlInput.value.trim()
    patch.user = userInput.value.trim()
    if (passInput.value) patch.pass = passInput.value
  }
  await savePatch(patch, 'Bağlantı ayarları kaydedildi')
})

enabledSwitch.addEventListener('click', () => {
  if (busy) return
  savePatch({ enabled: !status.enabled }, status.enabled ? 'Senkronizasyon kapatıldı' : 'Senkronizasyon açıldı')
})

autoSwitch.addEventListener('click', () => {
  if (busy) return
  savePatch({ auto: !status.auto }, status.auto ? 'Otomatik senkron kapatıldı' : 'Otomatik senkron açıldı')
})

intervalSelect.addEventListener('change', () => {
  if (busy) return
  savePatch({ interval: Number(intervalSelect.value) }, 'Senkronizasyon aralığı güncellendi')
})

runBtn.addEventListener('click', async () => {
  if (busy) return
  setBusy(true, runBtn, 'Senkronize ediliyor…')
  showStatus('Senkronizasyon başlatıldı…')
  try {
    applyStatus(await syncCall('run'))
    if (status.lastError || status.state === 'error') {
      showStatus('Senkronizasyon başarısız: ' + (status.lastError || 'bilinmeyen hata'), 'fail')
    } else {
      showStatus('Senkronizasyon tamamlandı', 'done')
    }
    refreshConflicts()
  } catch (err) {
    showStatus('Senkronizasyon başarısız: ' + err.message, 'fail')
  } finally {
    setBusy(false)
  }
})

exportBtn.addEventListener('click', async () => {
  if (busy) return
  setBusy(true, exportBtn, 'Dışa aktarılıyor…')
  try {
    const result = await syncCall('export')
    if (result && result.canceled) showStatus('Dışa aktarma iptal edildi')
    else if (!result || !result.path) showStatus('Yedek dosyası oluşturulamadı', 'fail')
    else showStatus('Yedek dışa aktarıldı: ' + result.path, 'done')
  } catch (err) {
    showStatus('Dışa aktarma başarısız: ' + err.message, 'fail')
  } finally {
    setBusy(false)
  }
})

importBtn.addEventListener('click', async () => {
  if (busy) return
  setBusy(true, importBtn, 'İçe aktarılıyor…')
  try {
    const result = await syncCall('import')
    if (result && result.ok) {
      showStatus('Yedek içe aktarıldı', 'done')
      applyStatus(await syncCall('status'))
      refreshConflicts()
    } else {
      showStatus('İçe aktarma başarısız: ' + ((result && result.error) || 'bilinmeyen hata'), 'fail')
    }
  } catch (err) {
    showStatus('İçe aktarma başarısız: ' + err.message, 'fail')
  } finally {
    setBusy(false)
  }
})

function showBackupStatus(message, kind = '') {
  backupNoticeEl.textContent = message
  backupNoticeEl.className = kind ? `notice ${kind}` : 'notice'
  backupNoticeEl.hidden = !message
  clearTimeout(backupTimer)
  if (message) backupTimer = setTimeout(() => { backupNoticeEl.hidden = true }, 8000)
}

function conflictValue(value) {
  const text = typeof value === 'string' ? value : value == null ? '—' : JSON.stringify(value)
  return text.length > 140 ? text.slice(0, 140) + '…' : text
}

function deviceLabel(value) {
  return value ? String(value).slice(0, 8) : '—'
}

function renderConflicts() {
  conflictHintEl.textContent = conflicts.length
    ? `${conflicts.length} çakışma bulundu`
    : 'Çakışma bulunamadı'
  conflictListEl.innerHTML = conflicts.length
    ? conflicts.map((item) => `<div class="row" data-conflict-id="${esc(item.id)}" style="flex-wrap:wrap;cursor:default">
        <div class="row-main" data-no-i18n>
          <div class="row-title">${esc(item.key || item.id || '—')}</div>
          <div class="row-sub">Yerel [${esc(deviceLabel(item.localDevice))}]: ${esc(conflictValue(item.local))} (${esc(item.localTime || '—')}) · Uzak [${esc(deviceLabel(item.remoteDevice))}]: ${esc(conflictValue(item.remote))} (${esc(item.remoteTime || '—')})</div>
        </div>
        <div class="row-actions" style="opacity:1">
          <button class="btn" type="button" data-resolve="local">Yerel</button>
          <button class="btn" type="button" data-resolve="remote">Uzak</button>
        </div>
      </div>`).join('')
    : '<p class="muted">Çakışma bulunamadı.</p>'
  applyI18n()
}

async function refreshConflicts() {
  try {
    conflicts = (await syncCall('conflicts')) || []
    renderConflicts()
  } catch (err) {
    conflictHintEl.textContent = 'Çakışmalar okunamadı: ' + err.message
  }
}

conflictListEl.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-resolve]')
  if (!button || button.disabled) return
  const row = button.closest('[data-conflict-id]')
  const id = row && row.dataset.conflictId
  if (!id) return
  button.disabled = true
  try {
    const result = await syncCall('resolve', id, button.dataset.resolve)
    if (!result || result.ok === false || result.error) {
      showStatus('Çakışma çözülemedi: ' + ((result && result.error) || 'bilinmeyen hata'), 'fail')
      button.disabled = false
      return
    }
    showStatus('Çakışma çözüldü', 'done')
    await refreshConflicts()
    applyStatus(await syncCall('status'))
  } catch (err) {
    showStatus('Çakışma çözülemedi: ' + err.message, 'fail')
    button.disabled = false
  }
})

refreshConflictsBtn.addEventListener('click', () => refreshConflicts())

async function encryptedBackup(kind) {
  const password = backupPassInput.value
  if (!password) {
    showBackupStatus('Lütfen bir yedek parolası girin', 'warn')
    backupPassInput.focus()
    return
  }
  const button = kind === 'export' ? exportEncryptedBtn : importEncryptedBtn
  button.disabled = true
  try {
    /* Parola yalnızca bu çağrıya geçirilir; konsola veya duruma yazılmaz. */
    const result = await syncCall(kind === 'export' ? 'exportEncrypted' : 'importEncrypted', password)
    if (!result || result.cancelled || result.canceled) {
      showBackupStatus('İşlem iptal edildi')
      return
    }
    if (result.ok === false || result.error) {
      showBackupStatus('İşlem başarısız: ' + (result.error || 'bilinmeyen hata'), 'fail')
      return
    }
    showBackupStatus(kind === 'export'
      ? 'Şifreli yedek oluşturuldu' + (result.path ? ': ' + result.path : '')
      : 'Şifreli yedek içe aktarıldı', 'done')
    if (kind === 'import') {
      applyStatus(await syncCall('status'))
      await refreshConflicts()
    }
  } catch (err) {
    showBackupStatus('İşlem başarısız: ' + err.message, 'fail')
  } finally {
    backupPassInput.value = ''
    button.disabled = false
  }
}

exportEncryptedBtn.addEventListener('click', () => encryptedBackup('export'))
importEncryptedBtn.addEventListener('click', () => encryptedBackup('import'))

if (typeof api.onSync === 'function') {
  api.onSync((next) => applyStatus(next))
}

async function init() {
  let lang = 'tr'
  try {
    const settings = await api.settings.get()
    if (settings && settings.language) lang = settings.language
  } catch { /* Varsayılan dil Türkçe */ }
  if (i18n.apply) i18n.apply(document, lang)
  if ($('#top h1')) $('#top h1').textContent = tr('sync', 'Bulut senkronizasyonu')
  try {
    applyStatus(await syncCall('status'))
  } catch (err) {
    applyStatus({})
    showStatus('Senkronizasyon durumu okunamadı: ' + err.message, 'fail')
  }
  await refreshConflicts()
}

init()
