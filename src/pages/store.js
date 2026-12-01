'use strict'

$('#top').innerHTML = topbar('Eklenti Mağazası')
$('#searchIcon').innerHTML = ICONS.search

const gridEl = $('#grid')
const chipsEl = $('#chips')
const emptyEl = $('#empty')
const detailEl = $('#detail')
const detailCardEl = $('#detailCard')
const statusEl = $('#status')

let catalog = { items: [] }
let installed = []
let category = 'Tümü'
let query = ''
let selectedId = null
let statusTimer = null

function installedFor(item) {
  return installed.find((row) => row.storeId === item.id || row.id === item.installedId) || null
}

function showStatus(message, kind = '') {
  statusEl.textContent = message
  statusEl.className = kind ? `notice store-status ${kind}` : 'notice store-status'
  statusEl.hidden = !message
  clearTimeout(statusTimer)
  if (message) statusTimer = setTimeout(() => { statusEl.hidden = true }, 4500)
}

function actionLabel(item) {
  const row = installedFor(item)
  if (!row) return { label: 'Kur', kind: 'primary', action: 'install' }
  if (!row.enabled) return { label: 'Etkinleştir', kind: '', action: 'enable' }
  return { label: 'Kaldır', kind: 'danger', action: 'remove' }
}

function cardFor(item) {
  const action = actionLabel(item)
  return `<article class="store-card" data-id="${esc(item.id)}">
    ${item.featured ? '<span class="featured-tag">Öne çıkan</span>' : ''}
    <div class="store-card-head">
      <img src="${esc(item.icon)}" alt="" />
      <div>
        <h3>${esc(item.name)}</h3>
        <div class="meta">${esc(item.author)} · v${esc(item.version)}</div>
      </div>
    </div>
    <p>${esc(item.description)}</p>
    <div class="store-card-foot">
      <div class="store-stats"><span class="store-stars">★</span> ${esc(item.rating)} · ${esc(item.installs)}</div>
      <button class="btn ${action.kind}" data-action="${action.action}">${action.label}</button>
    </div>
  </article>`
}

function renderChips() {
  const categories = ['Tümü', ...new Set(catalog.items.map((item) => item.category).filter(Boolean))]
  chipsEl.innerHTML = categories
    .map((name) => `<button class="chip ${name === category ? 'on' : ''}" data-category="${esc(name)}">${esc(name)}</button>`)
    .join('')
}

function filtered() {
  const q = query.trim().toLocaleLowerCase('tr-TR')
  return catalog.items
    .filter((item) => category === 'Tümü' || item.category === category)
    .filter((item) => !q || (item.name + ' ' + item.description + ' ' + item.author).toLocaleLowerCase('tr-TR').includes(q))
    .sort((a, b) => (b.featured ? 1 : 0) - (a.featured ? 1 : 0))
}

function render() {
  renderChips()
  const items = filtered()
  gridEl.innerHTML = items.map(cardFor).join('')
  emptyEl.hidden = items.length > 0
  if (!items.length) {
    emptyEl.innerHTML = emptyState('search', 'Eklenti bulunamadı', 'Farklı bir arama veya kategori deneyin.')
  }
  if (selectedId && !detailEl.hidden) renderDetail()
}

function renderDetail() {
  const item = catalog.items.find((entry) => entry.id === selectedId)
  if (!item) return closeDetail()
  const action = actionLabel(item)
  const perms = (item.permissions || []).map((p) => `<code>${esc(p)}</code>`).join(' · ') || '<code>Yok</code>'
  detailCardEl.innerHTML = `
    <div class="detail-head">
      <img src="${esc(item.icon)}" alt="" />
      <div>
        <h3>${esc(item.name)}</h3>
        <p>${esc(item.author)} · v${esc(item.version)} · ${esc(item.category)}</p>
      </div>
    </div>
    <p class="long">${esc(item.longDescription || item.description)}</p>
    <div class="detail-perms">
      <strong>İzinler</strong>
      ${perms}
    </div>
    <div class="detail-actions">
      <button class="btn" data-detail-action="close">Kapat</button>
      <button class="btn ${action.kind}" data-detail-action="${action.action}">${action.label}</button>
    </div>
  `
}

function openDetail(id) {
  selectedId = id
  detailEl.hidden = false
  renderDetail()
}

function closeDetail() {
  selectedId = null
  detailEl.hidden = true
}

async function runAction(action, id) {
  const item = catalog.items.find((entry) => entry.id === id)
  if (!item) return
  try {
    if (action === 'install') {
      const result = await api.extensions.installStore(id)
      if (result.error) showStatus('Kurulamadı: ' + result.error, 'fail')
      else showStatus(result.already ? 'Eklenti zaten kurulu' : `${item.name} kuruldu`, 'done')
    } else if (action === 'remove') {
      await api.extensions.removeStore(id)
      showStatus(`${item.name} kaldırıldı`)
    } else if (action === 'enable') {
      const row = installedFor(item)
      if (row) await api.extensions.toggle(row.id, true)
      showStatus(`${item.name} etkinleştirildi`, 'done')
    }
  } catch (err) {
    showStatus('İşlem başarısız: ' + err.message, 'fail')
  }
  await refresh()
}

async function refresh() {
  try { await api.extensions.refreshCatalog() } catch { /* önbellek kullanılacak */ }
  const [nextCatalog, nextInstalled] = await Promise.all([
    api.extensions.catalog(),
    api.extensions.list()
  ])
  catalog = nextCatalog
  installed = nextInstalled
  render()
}

chipsEl.addEventListener('click', (event) => {
  const chip = event.target.closest('[data-category]')
  if (!chip) return
  category = chip.dataset.category
  render()
})

$('#searchInput').addEventListener('input', (event) => {
  query = event.target.value || ''
  render()
})

$('#manageBtn').addEventListener('click', () => api.open('nexora://extensions'))

gridEl.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action]')
  const card = event.target.closest('.store-card')
  if (!card) return
  if (button) {
    event.stopPropagation()
    runAction(button.dataset.action, card.dataset.id)
    return
  }
  openDetail(card.dataset.id)
})

detailEl.addEventListener('click', (event) => {
  if (event.target === detailEl) return closeDetail()
  const button = event.target.closest('[data-detail-action]')
  if (!button) return
  const action = button.dataset.detailAction
  if (action === 'close') closeDetail()
  else runAction(action, selectedId)
})

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !detailEl.hidden) closeDetail()
})

api.onCatalog(() => refresh().catch(() => {}))
api.onExtensions(() => refresh().catch(() => {}))

refresh().catch((err) => showStatus('Mağaza yüklenemedi: ' + err.message, 'fail'))
