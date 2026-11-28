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

$('#top').innerHTML = topbar(tr('apps', 'PWA uygulamaları'))

const countEl = $('#appCount')
const statusEl = $('#status')
const formEl = $('#installForm')
const urlInput = $('#urlInput')
const installBtn = $('#installBtn')
const listEl = $('#list')

let apps = []
let statusTimer = null

function showStatus(message, kind = '') {
  statusEl.textContent = message
  statusEl.className = kind ? `notice ${kind}` : 'notice'
  statusEl.hidden = !message
  clearTimeout(statusTimer)
  if (message) statusTimer = setTimeout(() => { statusEl.hidden = true }, 5000)
}

function appCall(name, ...args) {
  if (!api.apps || typeof api.apps[name] !== 'function') throw new Error('Uygulama API\'si kullanılamıyor')
  return api.apps[name](...args)
}

/* Manifest tema rengi yalnızca güvenli bir renk ise stilde kullanılır. */
function safeColor(value) {
  const color = String(value || '').trim()
  if (/^#[0-9a-f]{3,8}$/i.test(color)) return color
  if (/^(rgb|hsl)a?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*(,\s*[\d.]+\s*)?\)$/i.test(color)) return color
  return ''
}

function cardFor(app) {
  const color = safeColor(app.themeColor)
  const icon = app.iconUrl
    ? `<img src="${esc(app.iconUrl)}" alt="" />`
    : ICONS.globe
  const dot = color ? `<span class="theme-dot" style="background:${esc(color)}"></span>` : ''
  const installed = app.installedAt ? `${dayLabel(app.installedAt)} ${timeStr(app.installedAt)}` : '—'

  return `<div class="app-card" data-id="${esc(app.id)}">
    <div class="app-top">
      <div class="app-icon"${color ? ` style="color:${esc(color)}"` : ''}>${icon}</div>
      <div class="app-info" data-no-i18n>
        <div class="app-name" title="${esc(app.name)}">${esc(app.name)}</div>
        <div class="app-url" title="${esc(app.startUrl)}">${esc(prettyURL(app.startUrl))}</div>
      </div>
    </div>
    <dl class="kv app-meta" data-no-i18n>
      <dt>Adres</dt><dd title="${esc(app.startUrl)}">${esc(hostOf(app.startUrl) || app.startUrl || '—')}</dd>
      <dt>Kapsam</dt><dd>${esc(app.scope || '—')}</dd>
      <dt>Tema rengi</dt><dd>${dot}${esc(color || 'Yok')}</dd>
      <dt>Kurulum</dt><dd>${esc(installed)}</dd>
    </dl>
    <div class="app-actions" style="flex-wrap:wrap">
      <button class="btn primary" type="button" data-action="launch">${ICONS.open} Aç</button>
      <button class="btn" type="button" data-action="check-update">Güncellemeleri denetle</button>
      <button class="btn" type="button" data-action="precache">Çevrimdışı önbelleği hazırla</button>
      <button class="btn danger" type="button" data-action="remove">${ICONS.trash} Kaldır</button>
    </div>
    <div class="app-extra-status" data-no-i18n style="margin-top:8px;font-size:12px;color:var(--muted)"></div>
  </div>`
}

function render() {
  countEl.textContent = apps.length ? `${apps.length} uygulama` : 'Uygulama yok'
  listEl.innerHTML = apps.length
    ? apps.map(cardFor).join('')
    : emptyState('globe', 'Yüklü uygulama yok', 'Bir site adresi girerek ilk PWA uygulamanızı yükleyin.')
  applyI18n()
}

async function refresh() {
  apps = (await appCall('list')) || []
  render()
}

formEl.addEventListener('submit', async (event) => {
  event.preventDefault()
  const url = urlInput.value.trim()
  if (!url) {
    showStatus('Lütfen bir site adresi girin', 'warn')
    return
  }

  const label = installBtn.dataset.label || installBtn.textContent
  installBtn.dataset.label = label
  installBtn.disabled = true
  installBtn.textContent = 'Yükleniyor…'
  try {
    const result = await appCall('install', url)
    if (result && result.ok) {
      urlInput.value = ''
      await refresh()
      showStatus('Uygulama yüklendi: ' + ((result.app && result.app.name) || url), 'done')
    } else {
      showStatus('Uygulama yüklenemedi: ' + ((result && result.error) || 'bilinmeyen hata'), 'fail')
    }
  } catch (err) {
    showStatus('Uygulama yüklenemedi: ' + err.message, 'fail')
  } finally {
    installBtn.disabled = false
    installBtn.textContent = label
  }
})

listEl.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]')
  if (!button || button.disabled) return
  const card = button.closest('.app-card')
  const id = card && card.dataset.id
  if (!id) return

  if (button.dataset.action === 'launch') {
    try {
      const opened = await appCall('launch', id)
      showStatus(opened ? 'Uygulama açılıyor…' : 'Uygulama açılamadı', opened ? 'done' : 'fail')
    } catch (err) {
      showStatus('Uygulama açılamadı: ' + err.message, 'fail')
    }
    return
  }

  const extraEl = card && card.querySelector('.app-extra-status')

  if (button.dataset.action === 'check-update') {
    button.disabled = true
    button.textContent = 'Denetleniyor…'
    try {
      const result = await appCall('checkUpdates', id)
      if (!result || result.ok === false || result.error) {
        const message = 'Güncelleme denetimi başarısız: ' + ((result && result.error) || 'bilinmeyen hata')
        if (extraEl) extraEl.textContent = message
        showStatus(message, 'fail')
        return
      }
      const name = result.name || (apps.find((app) => app.id === id) || {}).name || 'Uygulama'
      const message = result.available
        ? `${name}: güncelleme var (v${result.current || '?'} → v${result.latest || '?'})`
        : `${name}: güncel (v${result.current || result.latest || '?'})`
      if (extraEl) extraEl.textContent = message
      showStatus(message, result.available ? 'warn' : 'done')
    } catch (err) {
      const message = 'Güncelleme denetimi başarısız: ' + err.message
      if (extraEl) extraEl.textContent = message
      showStatus(message, 'fail')
    } finally {
      button.disabled = false
      button.textContent = 'Güncellemeleri denetle'
      applyI18n()
    }
    return
  }

  if (button.dataset.action === 'precache') {
    button.disabled = true
    button.textContent = 'Hazırlanıyor…'
    try {
      const result = await appCall('precache', id)
      if (!result || result.ok === false || result.error) {
        const message = 'Önbellek hazırlanamadı: ' + ((result && result.error) || 'bilinmeyen hata')
        if (extraEl) extraEl.textContent = message
        showStatus(message, 'fail')
        return
      }
      const cached = Number(result.cached) || 0
      const message = `Çevrimdışı önbellek hazır: ${cached} dosya`
      if (extraEl) extraEl.textContent = message
      showStatus(message, 'done')
    } catch (err) {
      const message = 'Önbellek hazırlanamadı: ' + err.message
      if (extraEl) extraEl.textContent = message
      showStatus(message, 'fail')
    } finally {
      button.disabled = false
      button.textContent = 'Çevrimdışı önbelleği hazırla'
      applyI18n()
    }
    return
  }

  if (button.dataset.action !== 'remove') return

  if (button.dataset.armed !== '1') {
    button.dataset.armed = '1'
    button.dataset.label = button.textContent
    button.textContent = 'Emin misiniz?'
    setTimeout(() => {
      if (button.dataset.armed === '1') {
        button.dataset.armed = '0'
        button.textContent = button.dataset.label
      }
    }, 4000)
    return
  }

  button.disabled = true
  const resetButton = () => {
    button.dataset.armed = '0'
    button.textContent = button.dataset.label || 'Kaldır'
    button.disabled = false
  }
  try {
    const result = await appCall('remove', id)
    if (Array.isArray(result)) apps = result
    else if (result === true) await refresh()
    else {
      showStatus('Uygulama kaldırılamadı', 'fail')
      resetButton()
      return
    }
    render()
    showStatus('Uygulama kaldırıldı', 'done')
  } catch (err) {
    showStatus('Uygulama kaldırılamadı: ' + err.message, 'fail')
    resetButton()
  }
})

if (typeof api.onApps === 'function') {
  api.onApps((next) => {
    apps = next || []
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
  if ($('#top h1')) $('#top h1').textContent = tr('apps', 'PWA uygulamaları')
  await refresh()
}

init().catch((err) => {
  showStatus('Uygulamalar okunamadı: ' + err.message, 'fail')
})
