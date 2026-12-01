'use strict'

const i18n = window.NexoraI18n || {
  t: (_key, fallback) => fallback || '',
  apply: () => {},
  language: () => 'tr'
}
// api pages.js tarafından tanımlanır; burada yeniden tanımlama SyntaxError verir.

function tr(key, fallback) {
  return i18n.t(key, fallback)
}

function applyI18n() {
  if (i18n.apply) i18n.apply(document)
}

$('#top').innerHTML = topbar(tr('baslangic', 'Hoş geldiniz'))
$('#pageTitle').textContent = tr('setup.title', 'Tek adımda geçiş')
$('#pageDesc').textContent = tr('setup.desc', "Oturumunu, yer imlerini ve site tercihlerini tek onayla Nexora'ya taşı.")

const statusEl = $('#status')
const providerSeg = $('#providerSeg')
const refreshBtn = $('#refreshBtn')
const profileSelect = $('#profileSelect')
const profileHint = $('#profileHint')
const previewEl = $('#preview')
const applyBtn = $('#applyBtn')
const laterBtn = $('#laterBtn')
const applyMeta = $('#applyMeta')
const setupForm = $('#setupForm')
const setupDone = $('#setupDone')
const doneIntro = $('#doneIntro')
const doneSummary = $('#doneSummary')
const doneWarnings = $('#doneWarnings')
const syncFolder = $('#syncFolder')
const pickFolderBtn = $('#pickFolderBtn')

let provider = 'chrome'
let profilePath = ''
let plan = null
let statusTimer = null
const options = {
  openSession: true,
  fileAssociations: false,
  telemetryEnabled: false,
  syncFolder: ''
}

function setupCall(name, ...args) {
  if (!api.setup || typeof api.setup[name] !== 'function') {
    throw new Error("İlk kurulum API'si kullanılamıyor")
  }
  return api.setup[name](...args)
}

function showStatus(message, kind = '') {
  statusEl.textContent = message
  statusEl.className = kind ? `notice ${kind}` : 'notice'
  statusEl.hidden = !message
  clearTimeout(statusTimer)
  if (message) statusTimer = setTimeout(() => { statusEl.hidden = true }, 12000)
}

function countLabel(value, single, plural) {
  const n = Number(value) || 0
  return n ? `${n} ${n === 1 ? single : plural}` : 'Bulunamadı'
}

function previewRow(title, detail, icon) {
  return `<div class="row"><div class="row-icon">${icon}</div><div class="row-main">` +
    `<div class="row-title">${esc(title)}</div><div class="row-sub">${esc(detail)}</div></div></div>`
}

function renderPreview() {
  if (!plan || !plan.ok) {
    previewEl.innerHTML = ''
    applyBtn.disabled = true
    return
  }
  const items = plan.items || {}
  const sessions = items.sessions || {}
  const rows = [
    previewRow('Oturum', sessions.available
      ? `${countLabel(sessions.windows, 'pencere', 'pencere')} · ${countLabel(sessions.tabs, 'sekme', 'sekme')}`
      : 'Açık oturum dosyası bulunamadı', ICONS.globe),
    previewRow('Yer imleri', countLabel(items.bookmarks && items.bookmarks.count, 'bağlantı', 'bağlantı'), ICONS.bookmark),
    previewRow('Geçmiş', countLabel(items.history && items.history.count, 'adres', 'adres'), ICONS.clock),
    previewRow('Site izinleri', countLabel(items.permissions && items.permissions.count, 'kayıt', 'kayıt'), ICONS.shield),
    previewRow('PWA uygulamaları', countLabel(items.pwa && items.pwa.count, 'uygulama', 'uygulama'), ICONS.puzzle)
  ]
  previewEl.innerHTML = rows.join('')
  applyBtn.disabled = !plan.profile
  applyI18n()
}

function renderProfiles() {
  const profiles = (plan && plan.profiles) || []
  if (!profiles.length) {
    profileSelect.innerHTML = '<option value="">Profil bulunamadı</option>'
    profileHint.textContent = 'Bu tarayıcı için profil algılanamadı.'
    return
  }
  profileSelect.innerHTML = profiles.map((item) =>
    `<option value="${esc(item.path)}">${esc(item.name || item.path)}</option>`
  ).join('')
  if (profilePath && profiles.some((item) => item.path === profilePath)) {
    profileSelect.value = profilePath
  } else {
    profilePath = profileSelect.value
  }
  profileHint.textContent = plan && plan.profile ? plan.profile.path : ''
  applyI18n()
}

async function refreshPlan(message) {
  refreshBtn.disabled = true
  try {
    plan = await setupCall('plan', { provider, profilePath })
    renderProfiles()
    renderPreview()
    if (message) showStatus(message, 'done')
    else if (plan && plan.warnings && plan.warnings.length) showStatus(plan.warnings.join(' · '), 'warn')
    else showStatus('')
  } catch (err) {
    showStatus('Profil önizlemesi alınamadı: ' + err.message, 'fail')
  } finally {
    refreshBtn.disabled = false
    applyI18n()
  }
}

providerSeg.addEventListener('click', (event) => {
  const button = event.target.closest('[data-provider]')
  if (!button) return
  provider = button.dataset.provider === 'edge' ? 'edge' : 'chrome'
  profilePath = ''
  $$('[data-provider]', providerSeg).forEach((item) => item.classList.toggle('on', item === button))
  refreshPlan((provider === 'edge' ? 'Edge' : 'Chrome') + ' seçildi')
})

refreshBtn.addEventListener('click', () => refreshPlan('Profiller yenilendi'))

profileSelect.addEventListener('change', () => {
  profilePath = profileSelect.value
  refreshPlan()
})

$$('[data-opt]').forEach((button) => {
  button.addEventListener('click', () => {
    const key = button.dataset.opt
    options[key] = !options[key]
    button.classList.toggle('on', options[key])
    button.setAttribute('aria-pressed', String(options[key]))
  })
})

pickFolderBtn.addEventListener('click', async () => {
  if (!api.pickFolder) return
  pickFolderBtn.disabled = true
  try {
    const folder = await api.pickFolder()
    if (folder) {
      options.syncFolder = folder
      syncFolder.value = folder
    }
  } catch (err) {
    showStatus('Klasör seçilemedi: ' + err.message, 'fail')
  } finally {
    pickFolderBtn.disabled = false
  }
})

syncFolder.addEventListener('input', () => {
  options.syncFolder = syncFolder.value.trim()
})

function renderDone(result) {
  const summary = result.summary || {}
  const session = summary.session
  const rows = [
    ['Oturum', session
      ? `${session.tabs} sekme · ${session.windows} pencere · ${summary.sessionOpened ? 'açıldı' : 'kaydedildi'}`
      : 'Aktarılmadı'],
    ['Yer imleri', `${Number(summary.bookmarks) || 0} yeni bağlantı`],
    ['Geçmiş', `${Number(summary.history) || 0} yeni adres`],
    ['Site izinleri', `${Number(summary.permissions) || 0} kayıt`],
    ['PWA uygulamaları', `${Number(summary.pwa) || 0} uygulama`],
    ['Senkron klasörü', summary.sync ? 'Bağlandı' : 'Kullanılmadı'],
    ['Tanılama', summary.telemetryEnabled ? 'Açık' : 'Kapalı'],
    ['Dosya ilişkilendirme', summary.fileAssociations && summary.fileAssociations.ok
      ? 'Birlikte aç listesine eklendi'
      : 'Değiştirilmedi']
  ]
  doneSummary.innerHTML = rows.map(([key, value]) => `<dt>${esc(key)}</dt><dd>${esc(value)}</dd>`).join('')
  const warnings = (result.warnings || []).concat(result.error ? [result.error] : [])
  const skippedTotal = Number(result.skipped && result.skipped.total) || 0
  if (skippedTotal) warnings.push(`${skippedTotal} öğe geri kurulamadı; nedenleri İçe aktarma sayfasındaki “Ne geri kurulamadı?” raporunda görebilirsin.`)
  doneWarnings.textContent = warnings.join(' · ')
  doneWarnings.hidden = !warnings.length
  doneIntro.textContent = result.ok === false
    ? 'Bazı adımlar tamamlanamadı; aşağıdaki ayrıntıları kontrol edebilirsin.'
    : 'Verilerin Nexora’ya kopyalandı. Ayrıntılar aşağıda.'
  setupForm.hidden = true
  setupDone.hidden = false
  applyI18n()
}

applyBtn.addEventListener('click', async () => {
  applyBtn.disabled = true
  laterBtn.disabled = true
  applyMeta.textContent = 'Geçiş uygulanıyor…'
  showStatus('Veriler kopyalanıyor; lütfen bekleyin')
  try {
    const result = await setupCall('apply', {
      provider,
      profilePath,
      selection: {
        bookmarks: true,
        history: true,
        sessions: true,
        permissions: true,
        pwa: true,
        openSession: options.openSession
      },
      options: {
        telemetryEnabled: options.telemetryEnabled,
        fileAssociations: options.fileAssociations,
        syncFolder: options.syncFolder
      }
    })
    renderDone(result || {})
    showStatus('İlk kurulum tamamlandı', 'done')
  } catch (err) {
    applyBtn.disabled = false
    laterBtn.disabled = false
    applyMeta.textContent = ''
    showStatus('Geçiş tamamlanamadı: ' + err.message, 'fail')
  } finally {
    applyI18n()
  }
})

laterBtn.addEventListener('click', async () => {
  laterBtn.disabled = true
  applyBtn.disabled = true
  try {
    await setupCall('skip')
    if (api.open) api.open('nexora://newtab')
  } catch (err) {
    showStatus('İlk kurulum atlanamadı: ' + err.message, 'fail')
    laterBtn.disabled = false
    applyBtn.disabled = false
  }
})

startBtn.addEventListener('click', () => {
  if (api.open) api.open('nexora://newtab')
})

async function init() {
  let lang = 'tr'
  try {
    const settings = api.settings ? await api.settings.get() : null
    if (settings && settings.language) lang = settings.language
  } catch { /* Varsayılan dil Türkçe */ }
  if (i18n.apply) i18n.apply(document, lang)
  $('#pageTitle').textContent = tr('setup.title', 'Tek adımda geçiş')
  $('#pageDesc').textContent = tr('setup.desc', "Oturumunu, yer imlerini ve site tercihlerini tek onayla Nexora'ya taşı.")
  try {
    const status = await setupCall('status')
    if (status && status.completed) {
      showStatus('İlk kurulum zaten tamamlanmış; bu ekranı menüden yeniden açabilirsin.')
    }
    if (status && status.syncFolder) {
      options.syncFolder = status.syncFolder
      syncFolder.value = status.syncFolder
    }
    for (const key of ['telemetryEnabled', 'fileAssociations']) {
      if (status && status[key]) {
        options[key] = true
        const button = $(`[data-opt="${key}"]`)
        if (button) {
          button.classList.add('on')
          button.setAttribute('aria-pressed', 'true')
        }
      }
    }
  } catch { /* durum okunamadı; önizleme yine çalışır */ }
  await refreshPlan()
}

init()
