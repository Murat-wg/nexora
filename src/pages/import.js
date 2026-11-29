'use strict'

const i18n = window.NexoraI18n || {
  t: (_key, fallback) => fallback || '',
  apply: () => {},
  language: () => 'tr'
}

function tr(key, fallback) {
  return i18n.t(key, fallback)
}

function applyI18n() {
  if (i18n.apply) i18n.apply(document)
}

function setHeadings() {
  $('#top h1').textContent = tr('import', 'İçe aktarma')
  $('#pageTitle').textContent = tr('import.title', 'İçe aktarma')
  $('#pageDesc').textContent = tr('import.desc', '')
}

$('#top').innerHTML = topbar(tr('import', 'İçe aktarma'))
setHeadings()

const statusEl = $('#status')
const providerSegEl = $('#providerSeg')
const detectBtn = $('#detectBtn')
const profileSelect = $('#profileSelect')
const profileHint = $('#profileHint')
const previewEl = $('#sessionPreview')
const applySessionsBtn = $('#applySessionsBtn')
const openSessionBtn = $('#openSessionBtn')

let provider = 'chrome'
let detected = []
let sessionUrls = []
let sessionData = null
let statusTimer = null

function showStatus(message, kind = '') {
  statusEl.textContent = message
  statusEl.className = kind ? `notice ${kind}` : 'notice'
  statusEl.hidden = !message
  clearTimeout(statusTimer)
  if (message) statusTimer = setTimeout(() => { statusEl.hidden = true }, 6000)
}

function importCall(name, ...args) {
  if (!api.import || typeof api.import[name] !== 'function') {
    throw new Error('İçe aktarma API\'si kullanılamıyor')
  }
  return api.import[name](...args)
}

function urlText(value) {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  return value.url || value.title || value.href || ''
}

function countText(result) {
  if (!result) return ''
  const added = Number(result.added) || 0
  if (result.session && Array.isArray(result.session.windows)) {
    const windows = result.session.windows.length || 1
    return `${added} sekme · ${windows} pencere`
  }
  const urls = Number(result.urls) || 0
  return urls ? `${added} öğe · ${urls} adres` : `${added} öğe`
}

function tabRow(tab) {
  const url = urlText(tab)
  const title = tab && typeof tab === 'object' ? trText(tab.title) : ''
  const label = title || url
  const pinned = tab && tab.pinned ? ' <span class="row-meta">· sabitli</span>' : ''
  return `<div class="row"><div class="row-icon">${ICONS.globe}</div><div class="row-main"><div class="row-sub">${esc(label)}${pinned}</div><div class="row-sub">${esc(url)}</div></div></div>`
}

function trText(value) {
  return typeof value === 'string' ? value.slice(0, 200) : ''
}

function renderPreview() {
  if (!sessionUrls.length) {
    previewEl.innerHTML = ''
    applySessionsBtn.disabled = true
    openSessionBtn.disabled = true
    return
  }
  let html = ''
  if (sessionData && Array.isArray(sessionData.windows) && sessionData.windows.length) {
    let shown = 0
    for (let index = 0; index < sessionData.windows.length && shown < 100; index += 1) {
      const window = sessionData.windows[index]
      const tabs = Array.isArray(window.tabs) ? window.tabs : []
      if (!tabs.length) continue
      html += `<div class="row-title" style="margin-top:${index ? '12px' : '0'}">Pencere ${index + 1} · ${tabs.length} sekme</div>`
      for (const tab of tabs.slice(0, 100 - shown)) {
        html += tabRow(tab)
        shown += 1
      }
    }
  } else {
    html = sessionUrls.slice(0, 100).map((url) => tabRow({ url })).join('')
  }
  const more = sessionUrls.length > 100 ? `<p class="hint">İlk 100 sekme gösteriliyor (toplam ${sessionUrls.length}).</p>` : ''
  previewEl.innerHTML = `<div class="list">${html}</div>${more}`
  applySessionsBtn.disabled = false
  openSessionBtn.disabled = !sessionData
  applyI18n()
}

providerSegEl.addEventListener('click', (event) => {
  const button = event.target.closest('[data-provider]')
  if (!button) return
  provider = button.dataset.provider
  $$('[data-provider]', providerSegEl).forEach((item) => item.classList.toggle('on', item === button))
  detected = []
  sessionUrls = []
  sessionData = null
  profileSelect.innerHTML = '<option value="">Varsayılan profil</option>'
  profileHint.textContent = ''
  $('#bookmarksCount').textContent = ''
  $('#historyCount').textContent = ''
  $('#sessionsCount').textContent = ''
  $('#applyCount').textContent = ''
  renderPreview()
  applyI18n()
  showStatus((provider === 'edge' ? 'Edge' : 'Chrome') + ' seçildi')
})

detectBtn.addEventListener('click', async () => {
  detectBtn.disabled = true
  detectBtn.textContent = 'Algılanıyor…'
  try {
    detected = (await importCall('detect', provider)) || []
    profileSelect.innerHTML = '<option value="">Varsayılan profil</option>' +
      detected.map((item, index) => `<option value="${esc(index)}">${esc(item.name || item.path || 'Profil ' + (index + 1))}</option>`).join('')
    profileHint.textContent = detected.length
      ? detected.map((item) => item.name || item.path || '').filter(Boolean).join(' · ')
      : ''
    showStatus(detected.length ? `${detected.length} profil algılandı` : 'Profil bulunamadı; varsayılan profil kullanılacak', detected.length ? 'done' : 'warn')
  } catch (err) {
    showStatus('Profiller algılanamadı: ' + err.message, 'fail')
  } finally {
    detectBtn.disabled = false
    detectBtn.textContent = 'Profilleri algıla'
    applyI18n()
  }
})

async function runImport(kind, buttonId, countId) {
  const button = $(buttonId)
  button.disabled = true
  try {
    const result = await importCall(kind, provider)
    if (result && result.cancelled) {
      showStatus('İçe aktarma iptal edildi')
      return
    }
    if (!result || result.ok === false || result.error) {
      showStatus('İçe aktarma başarısız: ' + ((result && result.error) || 'bilinmeyen hata'), 'fail')
      return
    }
    $(countId).textContent = countText(result)
    showStatus(kind === 'bookmarks' ? 'Yer imleri içe aktarıldı' : 'Geçmiş içe aktarıldı', 'done')
  } catch (err) {
    showStatus('İçe aktarma başarısız: ' + err.message, 'fail')
  } finally {
    button.disabled = false
    applyI18n()
  }
}

$('#bookmarksBtn').addEventListener('click', () => runImport('bookmarks', '#bookmarksBtn', '#bookmarksCount'))
$('#historyBtn').addEventListener('click', () => runImport('history', '#historyBtn', '#historyCount'))

$('#sessionsBtn').addEventListener('click', async () => {
  const button = $('#sessionsBtn')
  button.disabled = true
  try {
    const result = await importCall('sessions', provider)
    if (result && result.cancelled) {
      showStatus('Oturum algılama iptal edildi')
      return
    }
    if (!result || result.ok === false || result.error) {
      showStatus('Oturumlar algılanamadı: ' + ((result && result.error) || 'bilinmeyen hata'), 'fail')
      return
    }
    sessionUrls = Array.isArray(result.urls) ? result.urls : []
    sessionData = result.session || null
    $('#sessionsCount').textContent = countText(result)
    $('#applyCount').textContent = ''
    renderPreview()
    const source = result.stats && result.stats.fallback ? 'URL taraması' : 'yapılandırılmış oturum'
    showStatus(sessionUrls.length ? `${sessionUrls.length} sekme bulundu (${source})` : 'Açık sekme bulunamadı', sessionUrls.length ? 'done' : 'warn')
  } catch (err) {
    showStatus('Oturumlar algılanamadı: ' + err.message, 'fail')
  } finally {
    button.disabled = false
    applyI18n()
  }
})

openSessionBtn.addEventListener('click', async () => {
  if (!sessionData || !sessionUrls.length) return
  openSessionBtn.disabled = true
  try {
    const result = await importCall('applySession', sessionData, true)
    if (!result || result.ok === false || result.error) {
      showStatus('Oturum geri kurulamadı: ' + ((result && result.error) || 'bilinmeyen hata'), 'fail')
      openSessionBtn.disabled = false
      return
    }
    $('#applyCount').textContent = result.opened
      ? 'Oturum kaydedildi ve açıldı'
      : 'Oturum kaydedildi; açmak için Oturumlar sayfasını kullanın'
    showStatus('Oturum geri kuruldu', 'done')
  } catch (err) {
    showStatus('Oturum geri kurulamadı: ' + err.message, 'fail')
    openSessionBtn.disabled = false
  } finally {
    applyI18n()
  }
})

applySessionsBtn.addEventListener('click', async () => {
  if (!sessionUrls.length) return
  applySessionsBtn.disabled = true
  try {
    const result = await importCall('applySessions', sessionUrls)
    if (!result || result.ok === false || result.error) {
      showStatus('Yer imlerine eklenemedi: ' + ((result && result.error) || 'bilinmeyen hata'), 'fail')
      applySessionsBtn.disabled = false
      return
    }
    $('#applyCount').textContent = `${Number(result.added) || 0} yer imi eklendi`
    showStatus('Açık sekmeler yer imlerine eklendi', 'done')
  } catch (err) {
    showStatus('Yer imlerine eklenemedi: ' + err.message, 'fail')
    applySessionsBtn.disabled = false
  } finally {
    applyI18n()
  }
})

async function init() {
  let lang = 'tr'
  try {
    const settings = await api.settings.get()
    if (settings && settings.language) lang = settings.language
  } catch { /* Varsayılan dil Türkçe */ }
  if (i18n.apply) i18n.apply(document, lang)
  setHeadings()
}

init()
