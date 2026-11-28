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

$('#top').innerHTML = topbar(tr('extensions', 'Eklentiler'))

const listEl = $('#list')
const countEl = $('#count')
const statusEl = $('#status')
const updatesCard = $('#updatesCard')
const updatesHint = $('#updatesHint')
const updatesList = $('#updatesList')
let items = []
let updates = []
let statusTimer = null

function extCall(name, ...args) {
  if (!api.extensions || typeof api.extensions[name] !== 'function') {
    throw new Error('Eklenti API\'si kullanılamıyor')
  }
  return api.extensions[name](...args)
}

function showStatus(message, kind = '') {
  statusEl.textContent = message
  statusEl.className = kind ? `notice ${kind}` : 'notice'
  statusEl.hidden = !message
  clearTimeout(statusTimer)
  if (message) statusTimer = setTimeout(() => { statusEl.hidden = true }, 5000)
}

function rowFor(item) {
  const state = item.enabled ? 'Etkin' : item.error ? 'Hatalı' : 'Devre dışı'
  const stateClass = item.enabled ? 'done' : item.error ? 'fail' : ''
  const sub = item.error
    ? esc(item.error)
    : esc(item.description || displayPath(item.path))
  return `<div class="row" data-id="${esc(item.id)}">
    <div class="row-icon">${ICONS.puzzle || ICONS.settings}</div>
    <div class="row-main" data-no-i18n>
      <div class="row-title">${esc(item.name)} <span class="badge-state ${stateClass}">${state}</span></div>
      <div class="row-sub" title="${esc(item.path)}">${sub} · v${esc(item.version)}</div>
    </div>
    <div class="row-actions">
      <button class="iconbtn" data-action="reload" title="Yeniden yükle">${ICONS.clock}</button>
      <button class="iconbtn" data-action="reveal" title="Klasörde göster">${ICONS.folder}</button>
      <button class="iconbtn" data-action="remove" title="Kaldır">${ICONS.trash}</button>
      <button class="switch ${item.enabled ? 'on' : ''}" data-action="toggle" role="switch"
        aria-checked="${item.enabled}" aria-label="Eklentiyi aç/kapat"></button>
    </div>
  </div>`
}

function displayPath(value) {
  return String(value || '').replace(/\\/g, '›').split('›').slice(-3).join(' › ')
}

function render() {
  const active = items.filter((item) => item.enabled).length
  countEl.textContent = items.length
    ? `${items.length} eklenti · ${active} etkin`
    : 'Henüz eklenti yüklenmedi'
  listEl.innerHTML = items.length
    ? items.map(rowFor).join('')
    : emptyState('settings', 'Eklenti yok', 'Klasörden yükle ile sıkıştırılmamış bir eklenti ekleyin.')
  applyI18n()
}

async function refresh() {
  items = (await extCall('list')) || []
  render()
}

$('#addBtn').addEventListener('click', async () => {
  try {
    const result = await extCall('add')
    if (!result || result.canceled) return
    if (result.error) showStatus('Eklenti yüklenemedi: ' + result.error, 'fail')
    else {
      items = result.items || []
      render()
      showStatus('Eklenti yüklendi', 'done')
    }
  } catch (err) {
    showStatus('Eklenti yüklenemedi: ' + err.message, 'fail')
  }
})

$('#installFileBtn').addEventListener('click', async () => {
  const button = $('#installFileBtn')
  button.disabled = true
  try {
    const result = await extCall('installFile')
    if (!result || result.cancelled || result.canceled) {
      showStatus('Kurulum iptal edildi')
      return
    }
    if (result.error) {
      showStatus('Eklenti kurulamadı: ' + result.error, 'fail')
      return
    }
    await refresh()
    showStatus('Eklenti kuruldu' + (result.name ? ': ' + result.name : ''), 'done')
  } catch (err) {
    showStatus('Eklenti kurulamadı: ' + err.message, 'fail')
  } finally {
    button.disabled = false
    applyI18n()
  }
})

function renderUpdates() {
  if (!updates.length) {
    updatesHint.textContent = 'Güncelleme bulunamadı.'
    updatesList.innerHTML = ''
    updatesCard.hidden = false
    applyI18n()
    return
  }
  updatesHint.textContent = `${updates.length} eklenti için güncelleme bulundu`
  updatesList.innerHTML = updates.map((update) => `<div class="row" data-update-id="${esc(update.id)}">
    <div class="row-icon">${ICONS.puzzle || ICONS.settings}</div>
    <div class="row-main" data-no-i18n>
      <div class="row-title">${esc(update.name || update.id)}</div>
      <div class="row-sub">v${esc(update.current || '?')} → v${esc(update.available || '?')}${update.updateUrl ? ' · ' + esc(prettyURL(update.updateUrl)) : ''}</div>
    </div>
    <div class="row-actions">
      <button class="btn" type="button" data-action="install-update">Güncelle</button>
    </div>
  </div>`).join('')
  updatesCard.hidden = false
  applyI18n()
}

$('#checkUpdatesBtn').addEventListener('click', async () => {
  const button = $('#checkUpdatesBtn')
  button.disabled = true
  button.textContent = 'Denetleniyor…'
  try {
    updates = (await extCall('checkUpdates')) || []
    renderUpdates()
    showStatus(updates.length ? `${updates.length} güncelleme bulundu` : 'Güncellemeler denetlendi; güncelleme yok', updates.length ? 'done' : '')
  } catch (err) {
    showStatus('Güncellemeler denetlenemedi: ' + err.message, 'fail')
  } finally {
    button.disabled = false
    button.textContent = 'Güncellemeleri denetle'
    applyI18n()
  }
})

updatesList.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action="install-update"]')
  if (!button || button.disabled) return
  const row = button.closest('[data-update-id]')
  const id = row && row.dataset.updateId
  if (!id) return
  button.disabled = true
  button.textContent = 'Güncelleniyor…'
  try {
    const result = await extCall('installUpdate', id)
    if (!result || result.ok === false || result.error) {
      showStatus('Güncelleme kurulamadı: ' + ((result && result.error) || 'bilinmeyen hata'), 'fail')
      button.disabled = false
      button.textContent = 'Güncelle'
      return
    }
    updates = updates.filter((update) => update.id !== id)
    renderUpdates()
    await refresh()
    showStatus('Eklenti güncellendi', 'done')
  } catch (err) {
    showStatus('Güncelleme kurulamadı: ' + err.message, 'fail')
    button.disabled = false
    button.textContent = 'Güncelle'
  } finally {
    applyI18n()
  }
})

$('#reloadAllBtn').addEventListener('click', async () => {
  try {
    for (const item of items) await extCall('reload', item.id)
    await refresh()
    showStatus('Eklentiler yeniden yüklendi')
  } catch (err) {
    showStatus('Eklentiler yeniden yüklenemedi: ' + err.message, 'fail')
  }
})

listEl.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]')
  if (!button) return
  const row = button.closest('.row')
  const id = row && row.dataset.id
  if (!id) return
  const action = button.dataset.action
  try {
    if (action === 'toggle') {
      const item = items.find((entry) => entry.id === id)
      items = (await extCall('toggle', id, !(item && item.enabled))) || []
    } else if (action === 'reload') {
      items = (await extCall('reload', id)) || []
    } else if (action === 'remove') {
      items = (await extCall('remove', id)) || []
    } else if (action === 'reveal') {
      await extCall('reveal', id)
      return
    }
    render()
  } catch (err) {
    showStatus('İşlem başarısız: ' + err.message, 'fail')
  }
})

if (typeof api.onExtensions === 'function') {
  api.onExtensions((next) => {
    items = next || []
    render()
  })
}

async function init() {
  let lang = 'tr'
  try {
    const settings = await api.settings.get()
    if (settings && settings.language) lang = settings.language
  } catch { /* Varsayılan dil Türkçe */ }
  if (i18n.apply) i18n.apply(document, lang)
  if ($('#top h1')) $('#top h1').textContent = tr('extensions', 'Eklentiler')
  await refresh()
}

init().catch((err) => {
  showStatus('Eklentiler okunamadı: ' + err.message, 'fail')
})
