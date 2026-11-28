'use strict'

/* pages.js: api, $, $$, esc, topbar, ICONS, emptyState
 * i18n.js:  NexoraI18n.apply / t                                   */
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
  $('#top h1').textContent = tr('profiles', 'Profiller')
  $('#pageTitle').textContent = tr('profiles.title', 'Profiller')
  $('#pageDesc').textContent = tr('profiles.desc', '')
}

$('#top').innerHTML = topbar(tr('profiles', 'Profiller'))
setHeadings()

const statusEl = $('#status')
const listEl = $('#list')
const nameInput = $('#newName')
let profiles = []
let statusTimer = null

function showStatus(message, kind = '') {
  statusEl.textContent = message
  statusEl.className = kind ? `notice ${kind}` : 'notice'
  statusEl.hidden = !message
  clearTimeout(statusTimer)
  if (message) statusTimer = setTimeout(() => { statusEl.hidden = true }, 6000)
}

function profileCall(name, ...args) {
  if (!api.profiles || typeof api.profiles[name] !== 'function') {
    throw new Error('Profil API\'si kullanılamıyor')
  }
  return api.profiles[name](...args)
}

function rowFor(profile) {
  const active = !!profile.active
  const detail = profile.storeFile || profile.partition || '—'
  return `<div class="row" data-id="${esc(profile.id)}">
    <div class="row-icon">${ICONS.globe}</div>
    <div class="row-main" data-no-i18n>
      <div class="row-title">${esc(profile.name || 'Adsız profil')}${active ? ' <span class="badge-state done">Etkin</span>' : ''}</div>
      <div class="row-sub" title="${esc(detail)}">${esc(detail)}</div>
    </div>
    <div class="row-actions">
      ${active ? '' : '<button class="btn" type="button" data-action="activate">Etkinleştir</button>'}
      <button class="btn" type="button" data-action="rename">Yeniden adlandır</button>
      <button class="btn danger" type="button" data-action="remove">Kaldır</button>
    </div>
  </div>`
}

function render() {
  listEl.innerHTML = profiles.length
    ? profiles.map(rowFor).join('')
    : emptyState('globe', 'Profil yok', 'Yeni profil oluşturarak başlayın.')
  applyI18n()
}

async function refresh() {
  try {
    profiles = (await profileCall('list')) || []
    render()
  } catch (err) {
    showStatus('Profiller okunamadı: ' + err.message, 'fail')
  }
}

$('#createBtn').addEventListener('click', async () => {
  const name = nameInput.value.trim()
  if (!name) {
    nameInput.focus()
    showStatus('Lütfen bir profil adı girin', 'warn')
    return
  }
  const button = $('#createBtn')
  button.disabled = true
  try {
    await profileCall('create', name)
    nameInput.value = ''
    await refresh()
    showStatus('Profil oluşturuldu: ' + name, 'done')
  } catch (err) {
    showStatus('Profil oluşturulamadı: ' + err.message, 'fail')
  } finally {
    button.disabled = false
  }
})

nameInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') $('#createBtn').click()
})

$('#refreshBtn').addEventListener('click', () => refresh())

listEl.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]')
  if (!button || button.disabled) return
  const row = button.closest('.row')
  const id = row && row.dataset.id
  if (!id) return
  const profile = profiles.find((item) => item.id === id)
  if (!profile) return
  const action = button.dataset.action

  if (action === 'activate') {
    const ok = window.confirm(
      'Bu profili etkinleştirmek Nexora\'yı yeniden başlatır. Açık sekmeler kapanacak. Devam edilsin mi?'
    )
    if (!ok) return
    button.disabled = true
    try {
      await profileCall('activate', id)
      showStatus('Profil değiştirildi. Nexora yeniden başlatılıyor…', 'done')
    } catch (err) {
      showStatus('Profil etkinleştirilemedi: ' + err.message, 'fail')
      button.disabled = false
    }
    return
  }

  if (action === 'rename') {
    const next = window.prompt('Yeni profil adı', profile.name || '')
    if (next == null) return
    const name = next.trim()
    if (!name || name === profile.name) return
    try {
      await profileCall('rename', id, name)
      await refresh()
      showStatus('Profil yeniden adlandırıldı', 'done')
    } catch (err) {
      showStatus('Profil yeniden adlandırılamadı: ' + err.message, 'fail')
    }
    return
  }

  if (action !== 'remove') return

  if (button.dataset.armed !== '1') {
    button.dataset.armed = '1'
    button.dataset.label = button.textContent
    button.textContent = 'Emin misiniz?'
    setTimeout(() => {
      if (button.dataset.armed === '1') {
        button.dataset.armed = '0'
        button.textContent = button.dataset.label || 'Kaldır'
      }
    }, 4000)
    return
  }

  const label = button.dataset.label || 'Kaldır'
  button.disabled = true
  try {
    await profileCall('remove', id)
    await refresh()
    showStatus('Profil kaldırıldı', 'done')
  } catch (err) {
    showStatus('Profil kaldırılamadı: ' + err.message, 'fail')
    button.dataset.armed = '0'
    button.textContent = label
    button.disabled = false
  }
})

async function init() {
  let lang = 'tr'
  try {
    const settings = await api.settings.get()
    if (settings && settings.language) lang = settings.language
  } catch { /* Ayarlar okunamazsa Türkçe kalır */ }
  if (i18n.apply) i18n.apply(document, lang)
  setHeadings()
  await refresh()
}

init()
