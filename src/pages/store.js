'use strict'

$('#top').innerHTML = topbar('Eklenti Mağazası')
$('#searchIcon').innerHTML = ICONS.search

const gridEl = $('#grid')
const loadingEl = $('#loading')
const chipsEl = $('#chips')
const emptyEl = $('#empty')
const detailEl = $('#detail')
const detailCardEl = $('#detailCard')
const statusEl = $('#status')
const statsEl = $('#storeStats')
const refreshBtn = $('#refreshBtn')
const statusFilterEl = $('#statusFilter')
const sortSelect = $('#sortSelect')

let catalog = { items: [] }
let installed = []
let category = 'Tümü'
let query = ''
let selectedId = null
let statusTimer = null
let loading = true
let sortBy = 'featured'
let statusFilter = 'all'
let detailFocus = null
const busyIds = new Set()

function installedFor(item) {
  return installed.find((row) => row.storeId === item.id || row.id === item.installedId) || null
}

function updateAvailable(item) {
  const row = installedFor(item)
  return !!(row && isNewerVersion(item.version, row.version))
}

function showStatus(message, kind = '') {
  statusEl.textContent = message
  statusEl.className = kind ? `notice store-status ${kind}` : 'notice store-status'
  statusEl.hidden = !message
  clearTimeout(statusTimer)
  if (message) statusTimer = setTimeout(() => { statusEl.hidden = true }, 4500)
}

/* Katalogdaki "12,4 B" gibi kurulum sayılarını sayıya çevirir (B = bin, Mn = milyon). */
function installCount(value) {
  const text = String(value == null ? '' : value).trim().toLocaleLowerCase('tr-TR')
  const match = text.match(/([0-9]+(?:[.,][0-9]+)*)\s*(mn|milyon|m|bin|b|k)?/)
  if (!match) return 0
  const number = parseFloat(match[1].replace(/\./g, '').replace(',', '.'))
  if (!Number.isFinite(number)) return 0
  const unit = match[2] || ''
  if (unit === 'mn' || unit === 'milyon' || unit === 'm') return number * 1e6
  if (unit === 'bin' || unit === 'b' || unit === 'k') return number * 1e3
  return number
}

function compactCount(value) {
  if (!Number.isFinite(value) || value <= 0) return '0'
  if (value >= 1e6) return `${(value / 1e6).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} Mn`
  if (value >= 1e3) return `${(value / 1e3).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} B`
  return value.toLocaleString('tr-TR')
}

function isNewerVersion(remote, current) {
  const parts = (value) => String(value || '').split('.').map((part) => {
    const number = parseInt(part, 10)
    return Number.isFinite(number) ? number : 0
  })
  const next = parts(remote)
  const live = parts(current)
  for (let i = 0; i < Math.max(next.length, live.length); i++) {
    const left = next[i] || 0
    const right = live[i] || 0
    if (left > right) return true
    if (left < right) return false
  }
  return false
}

/* Katalog ve yüklü eklenti listesinden mağaza içi özet üretir. */
function catalogStats() {
  const items = Array.isArray(catalog.items) ? catalog.items : []
  const rows = Array.isArray(installed) ? installed : []
  const byStore = new Map()
  for (const row of rows) {
    if (row && row.storeId) byStore.set(row.storeId, row)
  }
  const categories = new Map()
  let featured = 0
  let ratingTotal = 0
  let ratingCount = 0
  let installTotal = 0
  let updates = 0
  for (const item of items) {
    if (!item) continue
    if (item.featured) featured += 1
    const rating = Number(item.rating)
    if (Number.isFinite(rating) && rating > 0) {
      ratingTotal += rating
      ratingCount += 1
    }
    installTotal += installCount(item.installs)
    const category = item.category || 'Diğer'
    categories.set(category, (categories.get(category) || 0) + 1)
    const row = byStore.get(item.id)
    if (row && isNewerVersion(item.version, row.version)) updates += 1
  }
  return {
    total: items.length,
    featured,
    categories: [...categories.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'tr')),
    rating: ratingCount ? ratingTotal / ratingCount : 0,
    installs: installTotal,
    installed: rows.length,
    enabled: rows.filter((row) => row && row.enabled !== false).length,
    updates
  }
}

function renderStats() {
  if (!statsEl) return
  const stats = catalogStats()
  if (!stats.total) {
    statsEl.hidden = true
    statsEl.innerHTML = ''
    return
  }
  const rating = stats.rating.toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const maxCategory = stats.categories.reduce((max, entry) => Math.max(max, entry[1]), 0) || 1
  const source = catalog.source ? esc(catalog.source) : 'Yerel katalog'
  const updated = catalog.updated ? ` · ${esc(catalog.updated)}` : ''
  statsEl.hidden = false
  statsEl.innerHTML = `
    <div class="stats-head">
      <div>
        <h2>Mağaza istatistikleri</h2>
        <p>${esc(catalog.name || 'Eklenti mağazası')} · ${stats.categories.length} kategori</p>
      </div>
      <span class="stats-source">${source}${updated}</span>
    </div>
    <div class="stats-grid">
      <article class="stat-card">
        <span class="stat-label">Katalog</span>
        <strong data-stat="catalog">${stats.total.toLocaleString('tr-TR')}</strong>
        <span class="stat-hint">eklenti</span>
      </article>
      <article class="stat-card">
        <span class="stat-label">Öne çıkan</span>
        <strong data-stat="featured">${stats.featured.toLocaleString('tr-TR')}</strong>
        <span class="stat-hint">editör seçimi</span>
      </article>
      <article class="stat-card">
        <span class="stat-label">Ortalama puan</span>
        <strong data-stat="rating">${rating}</strong>
        <span class="stat-hint"><span class="store-stars">★</span> kullanıcı puanı</span>
      </article>
      <article class="stat-card">
        <span class="stat-label">Toplam kurulum</span>
        <strong data-stat="installs">${compactCount(stats.installs)}</strong>
        <span class="stat-hint">katalog geneli</span>
      </article>
      <article class="stat-card">
        <span class="stat-label">Yüklü</span>
        <strong data-stat="installed">${stats.installed.toLocaleString('tr-TR')}</strong>
        <span class="stat-hint">${stats.enabled.toLocaleString('tr-TR')} etkin</span>
      </article>
      <article class="stat-card${stats.updates ? ' has-updates' : ''}">
        <span class="stat-label">Güncelleme</span>
        <strong data-stat="updates">${stats.updates.toLocaleString('tr-TR')}</strong>
        <span class="stat-hint">${stats.updates ? 'bekliyor' : 'güncel'}</span>
      </article>
    </div>
    <div class="stats-categories">
      <h3>Kategori dağılımı</h3>
      <div class="stats-bars">
        ${stats.categories.map(([name, count]) => `
          <div class="stats-bar" data-category-bar="${esc(name)}">
            <span class="stats-bar-name">${esc(name)}</span>
            <span class="stats-bar-track"><i style="width:${Math.round((count / maxCategory) * 100)}%"></i></span>
            <span class="stats-bar-count">${count.toLocaleString('tr-TR')}</span>
          </div>`).join('')}
      </div>
    </div>
  `
}

function actionLabel(item) {
  const row = installedFor(item)
  if (!row) return { label: 'Kur', kind: 'primary', action: 'install' }
  if (!row.enabled) return { label: 'Etkinleştir', kind: '', action: 'enable' }
  if (updateAvailable(item)) return { label: 'Güncelle', kind: 'primary', action: 'update' }
  return { label: 'Kaldır', kind: 'danger', action: 'remove' }
}

function cardFor(item) {
  const action = actionLabel(item)
  const row = installedFor(item)
  const update = updateAvailable(item)
  const busy = busyIds.has(item.id)
  const badges = [
    row ? '<span class="store-badge installed">Kurulu</span>' : '',
    row && row.enabled === false ? '<span class="store-badge off">Devre dışı</span>' : '',
    update ? '<span class="store-badge update">Güncelleme</span>' : ''
  ].filter(Boolean).join('')
  return `<article class="store-card" data-id="${esc(item.id)}" tabindex="0" role="button" aria-label="${esc(item.name)} ayrıntıları">
    ${item.featured ? '<span class="featured-tag">Öne çıkan</span>' : ''}
    <div class="store-card-head">
      <img src="${esc(item.icon)}" alt="" />
      <div>
        <h3>${esc(item.name)}</h3>
        <div class="meta">${esc(item.author)} · v${esc(item.version)}</div>
      </div>
    </div>
    ${badges ? `<div class="store-badges">${badges}</div>` : ''}
    <p>${esc(item.description)}</p>
    <div class="store-card-foot">
      <div class="store-stats"><span class="store-stars">★</span> ${esc(item.rating)} · ${esc(item.installs)}</div>
      <button class="btn ${action.kind}" type="button" data-action="${action.action}"${busy ? ' disabled' : ''}>${busy ? 'İşleniyor…' : action.label}</button>
    </div>
  </article>`
}

function renderChips() {
  const categories = ['Tümü', ...new Set(catalog.items.map((item) => item.category).filter(Boolean))]
  chipsEl.innerHTML = categories
    .map((name) => `<button class="chip ${name === category ? 'on' : ''}" type="button" data-category="${esc(name)}">${esc(name)}</button>`)
    .join('')
}

function sortItems(items) {
  const byRating = (a, b) => (Number(b.rating) || 0) - (Number(a.rating) || 0)
  const byInstalls = (a, b) => installCount(b.installs) - installCount(a.installs)
  const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'tr')
  if (sortBy === 'rating') return items.sort(byRating)
  if (sortBy === 'installs') return items.sort(byInstalls)
  if (sortBy === 'name') return items.sort(byName)
  return items.sort((a, b) => (b.featured ? 1 : 0) - (a.featured ? 1 : 0) || byRating(a, b))
}

function filtered() {
  const q = query.trim().toLocaleLowerCase('tr-TR')
  let items = catalog.items
    .filter((item) => category === 'Tümü' || item.category === category)
    .filter((item) => !q || (item.name + ' ' + item.description + ' ' + item.author).toLocaleLowerCase('tr-TR').includes(q))
  if (statusFilter === 'installed') items = items.filter((item) => !!installedFor(item))
  else if (statusFilter === 'updates') items = items.filter((item) => updateAvailable(item))
  return sortItems(items)
}

function renderStatusFilter() {
  statusFilterEl.querySelectorAll('[data-status]').forEach((button) => {
    const active = button.dataset.status === statusFilter
    button.classList.toggle('on', active)
    button.setAttribute('aria-pressed', String(active))
  })
}

function emptyCopy() {
  if (statusFilter === 'updates') return ['Güncelleme yok', 'Tüm eklentiler güncel görünüyor.']
  if (statusFilter === 'installed') return ['Yüklü eklenti yok', 'Mağazadan bir eklenti kurun.']
  return ['Eklenti bulunamadı', 'Farklı bir arama veya kategori deneyin.']
}

function render() {
  renderStatusFilter()
  if (loading) {
    loadingEl.hidden = false
    gridEl.hidden = true
    emptyEl.hidden = true
    statsEl.hidden = true
    return
  }
  loadingEl.hidden = true
  gridEl.hidden = false
  renderStats()
  renderChips()
  const items = filtered()
  gridEl.innerHTML = items.map(cardFor).join('')
  emptyEl.hidden = items.length > 0
  if (!items.length) {
    const [title, text] = emptyCopy()
    emptyEl.innerHTML = emptyState('search', title, text)
  }
  if (selectedId && !detailEl.hidden) renderDetail()
}

function renderDetail() {
  const item = catalog.items.find((entry) => entry.id === selectedId)
  if (!item) return closeDetail()
  const row = installedFor(item)
  const update = updateAvailable(item)
  const perms = (item.permissions || []).map((p) => `<code>${esc(p)}</code>`).join(' · ') || '<code>Yok</code>'
  const flags = [
    row ? '<span class="store-badge installed">Kurulu</span>' : '',
    row && row.enabled === false ? '<span class="store-badge off">Devre dışı</span>' : '',
    update ? '<span class="store-badge update">Güncelleme var</span>' : ''
  ].filter(Boolean).join('')
  const actions = []
  if (row && update) actions.push('<button class="btn primary" type="button" data-detail-action="update">Güncelle</button>')
  if (row) actions.push('<button class="btn danger" type="button" data-detail-action="remove">Kaldır</button>')
  if (row && row.enabled === false) actions.push('<button class="btn" type="button" data-detail-action="enable">Etkinleştir</button>')
  if (!row) actions.push('<button class="btn primary" type="button" data-detail-action="install">Kur</button>')
  detailCardEl.innerHTML = `
    <button class="detail-close" type="button" data-detail-action="close" aria-label="Kapat">×</button>
    <div class="detail-head">
      <img src="${esc(item.icon)}" alt="" />
      <div>
        <h3 id="detailTitle">${esc(item.name)}</h3>
        <p>${esc(item.author)} · ${esc(item.category)}</p>
      </div>
    </div>
    ${flags ? `<div class="detail-flags">${flags}</div>` : ''}
    <div class="detail-stats">
      <span><span class="store-stars">★</span> ${esc(item.rating)}</span>
      <span>${esc(item.installs)} kurulum</span>
      <span>v${esc(item.version)}</span>
    </div>
    <p class="long">${esc(item.longDescription || item.description)}</p>
    <div class="detail-perms">
      <strong>İzinler</strong>
      ${perms}
    </div>
    <div class="detail-actions">
      <button class="btn" type="button" data-detail-action="close">Kapat</button>
      ${actions.join('')}
    </div>
  `
}

function openDetail(id) {
  detailFocus = document.activeElement
  selectedId = id
  detailEl.hidden = false
  renderDetail()
  const close = detailEl.querySelector('[data-detail-action="close"]')
  if (close) close.focus()
}

function closeDetail() {
  selectedId = null
  detailEl.hidden = true
  if (detailFocus && typeof detailFocus.focus === 'function') detailFocus.focus()
  detailFocus = null
}

async function runAction(action, id) {
  const item = catalog.items.find((entry) => entry.id === id)
  if (!item || busyIds.has(id)) return
  busyIds.add(id)
  render()
  try {
    const row = installedFor(item)
    if (action === 'install') {
      const result = await api.extensions.installStore(id)
      if (result.error) showStatus('Kurulamadı: ' + result.error, 'fail')
      else showStatus(result.already ? 'Eklenti zaten kurulu' : `${item.name} kuruldu`, 'done')
    } else if (action === 'update' && row) {
      const result = await api.extensions.installUpdate(row.id)
      if (result.error) showStatus('Güncellenemedi: ' + result.error, 'fail')
      else showStatus(`${item.name} güncellendi`, 'done')
    } else if (action === 'remove') {
      await api.extensions.removeStore(id)
      showStatus(`${item.name} kaldırıldı`)
    } else if (action === 'enable' && row) {
      await api.extensions.toggle(row.id, true)
      showStatus(`${item.name} etkinleştirildi`, 'done')
    }
  } catch (err) {
    showStatus('İşlem başarısız: ' + err.message, 'fail')
  } finally {
    busyIds.delete(id)
    await refresh()
  }
}

function setRefreshBusy(busy) {
  refreshBtn.disabled = busy
  refreshBtn.textContent = busy ? 'Yenileniyor…' : 'Yenile'
}

async function refresh(options = {}) {
  const manual = options.manual === true
  let failure = null
  if (manual) setRefreshBusy(true)
  else if (!catalog.items.length) {
    loading = true
    render()
  }
  try {
    try { await api.extensions.refreshCatalog() } catch { /* önbellek kullanılacak */ }
    const [nextCatalog, nextInstalled] = await Promise.all([
      api.extensions.catalog(),
      api.extensions.list()
    ])
    catalog = nextCatalog
    installed = nextInstalled
  } catch (err) {
    failure = err
  }
  loading = false
  render()
  if (manual) {
    setRefreshBusy(false)
    showStatus(failure ? 'Katalog yenilenemedi: ' + (failure.message || failure) : 'Mağaza güncellendi.', failure ? 'fail' : 'done')
  }
}

chipsEl.addEventListener('click', (event) => {
  const chip = event.target.closest('[data-category]')
  if (!chip) return
  category = chip.dataset.category
  render()
})

statusFilterEl.addEventListener('click', (event) => {
  const button = event.target.closest('[data-status]')
  if (!button) return
  statusFilter = button.dataset.status
  render()
})

sortSelect.addEventListener('change', (event) => {
  sortBy = event.target.value
  render()
})

refreshBtn.addEventListener('click', () => refresh({ manual: true }))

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

gridEl.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return
  const card = event.target.closest('.store-card')
  if (!card) return
  event.preventDefault()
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

refresh().catch((err) => {
  loading = false
  render()
  showStatus('Mağaza yüklenemedi: ' + err.message, 'fail')
})
