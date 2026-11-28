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
  $('#top h1').textContent = tr('permissions', 'İzinler')
  $('#pageTitle').textContent = tr('permissions.title', 'İzinler')
  $('#pageDesc').textContent = tr('permissions.desc', '')
}

$('#top').innerHTML = topbar(tr('permissions', 'İzinler'))
setHeadings()

const TYPES = [
  ['camera', 'Kamera'],
  ['microphone', 'Mikrofon'],
  ['notifications', 'Bildirimler'],
  ['geolocation', 'Konum']
]

const statusEl = $('#status')
const listEl = $('#list')
const clearBtn = $('#clearBtn')
let entries = []
let statusTimer = null

function showStatus(message, kind = '') {
  statusEl.textContent = message
  statusEl.className = kind ? `notice ${kind}` : 'notice'
  statusEl.hidden = !message
  clearTimeout(statusTimer)
  if (message) statusTimer = setTimeout(() => { statusEl.hidden = true }, 6000)
}

function permissionCall(name, ...args) {
  if (!api.permissions || typeof api.permissions[name] !== 'function') {
    throw new Error('İzin API\'si kullanılamıyor')
  }
  return api.permissions[name](...args)
}

function rowFor(entry) {
  const origin = entry.origin || ''
  const columns = TYPES.map(([type, label]) => {
    const value = entry[type] === 'allow' || entry[type] === 'block' ? entry[type] : ''
    return `<div>
      <div class="row-sub" style="margin-bottom:5px">${label}</div>
      <div class="segmented" role="group" aria-label="${esc(origin)} — ${label}">
        <button type="button" data-type="${type}" data-value="allow" class="${value === 'allow' ? 'on' : ''}">İzin ver</button>
        <button type="button" data-type="${type}" data-value="block" class="${value === 'block' ? 'on' : ''}">Engelle</button>
      </div>
    </div>`
  }).join('')

  return `<div class="row" data-origin="${esc(origin)}" style="flex-wrap:wrap;cursor:default">
    <div class="row-icon">${ICONS.shield || ICONS.globe}</div>
    <div class="row-main" data-no-i18n>
      <div class="row-title">${esc(origin || '—')}</div>
    </div>
    <div class="row-actions" style="opacity:1">
      <button class="btn danger" type="button" data-action="remove-origin">Kaldır</button>
    </div>
    <div style="display:grid;grid-template-columns:repeat(4,minmax(160px,1fr));gap:12px;width:100%;margin-top:4px">
      ${columns}
    </div>
  </div>`
}

function render() {
  listEl.innerHTML = entries.length
    ? entries.map(rowFor).join('')
    : emptyState('shield', 'Kayıtlı izin yok', 'Siteler izin istediğinde kararlarınız burada listelenir.')
  applyI18n()
}

async function refresh() {
  try {
    entries = (await permissionCall('list')) || []
    render()
  } catch (err) {
    showStatus('İzinler okunamadı: ' + err.message, 'fail')
  }
}

listEl.addEventListener('click', async (event) => {
  const button = event.target.closest('button')
  if (!button || button.disabled) return
  const row = button.closest('.row')
  if (!row) return
  const origin = row.dataset.origin
  if (!origin) return

  if (button.dataset.type) {
    const type = button.dataset.type
    const value = button.dataset.value
    if (button.classList.contains('on')) return
    try {
      await permissionCall('set', { origin, type, value })
      await refresh()
      showStatus(`${origin} · ${value === 'allow' ? 'İzin verildi' : 'Engellendi'}`, 'done')
    } catch (err) {
      showStatus('İzin kaydedilemedi: ' + err.message, 'fail')
    }
    return
  }

  if (button.dataset.action !== 'remove-origin') return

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

  button.disabled = true
  try {
    for (const [type] of TYPES) {
      await permissionCall('remove', { origin, type })
    }
    await refresh()
    showStatus('Site izinleri kaldırıldı', 'done')
  } catch (err) {
    showStatus('İzinler kaldırılamadı: ' + err.message, 'fail')
    button.dataset.armed = '0'
    button.textContent = button.dataset.label || 'Kaldır'
    button.disabled = false
  }
})

clearBtn.addEventListener('click', async () => {
  if (clearBtn.dataset.armed !== '1') {
    clearBtn.dataset.armed = '1'
    clearBtn.dataset.label = clearBtn.textContent
    clearBtn.textContent = 'Emin misiniz?'
    setTimeout(() => {
      if (clearBtn.dataset.armed === '1') {
        clearBtn.dataset.armed = '0'
        clearBtn.textContent = clearBtn.dataset.label || 'Tümünü temizle'
      }
    }, 4000)
    return
  }
  clearBtn.disabled = true
  try {
    await permissionCall('clear')
    await refresh()
    showStatus('Tüm izinler temizlendi', 'done')
  } catch (err) {
    showStatus('İzinler temizlenemedi: ' + err.message, 'fail')
  } finally {
    clearBtn.dataset.armed = '0'
    clearBtn.textContent = clearBtn.dataset.label || 'Tümünü temizle'
    clearBtn.disabled = false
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
  await refresh()
}

init()
