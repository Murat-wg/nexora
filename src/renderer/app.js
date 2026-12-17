'use strict'

const api = window.nexora

const $ = (sel) => document.querySelector(sel)
const els = {
  chrome: $('#chrome'),
  tabs: $('#tabs'),
  newTab: $('#newTabBtn'),
  back: $('#backBtn'),
  forward: $('#forwardBtn'),
  reload: $('#reloadBtn'),
  reloadIcon: $('#reloadIcon'),
  stopIcon: $('#stopIcon'),
  home: $('#homeBtn'),
  omniWrap: $('#omniboxWrap'),
  omni: $('#omnibox'),
  omniIcon: $('#omniIcon'),
  star: $('#starBtn'),
  starIcon: $('#starIcon'),
  archives: $('#archivesBtn'),
  downloads: $('#downloadsBtn'),
  dlBadge: $('#dlBadge'),
  ai: $('#aiBtn'),
  adblock: $('#adblockBtn'),
  adBadge: $('#adBadge'),
  apps: $('#appsBtn'),
  split: $('#splitBtn'),
  menu: $('#menuBtn'),
  bookmarkBar: $('#bookmarkBar'),
  findBar: $('#findBar'),
  findInput: $('#findInput'),
  findCount: $('#findCount'),
  groupNameInput: $('#groupNameInput'),
  updateBanner: $('#updateBanner'),
  updateTitle: $('#updateTitle'),
  updateText: $('#updateText'),
  updateAction: $('#updateAction'),
  updateDismiss: $('#updateDismiss'),
  toast: $('#toast'),
  maxBtn: $('#maxBtn')
}

const GLOBE = `<svg viewBox="0 0 16 16" width="13" height="13"><circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M2.6 8h10.8M8 2.5c1.6 1.6 2.4 3.4 2.4 5.5S9.6 11.9 8 13.5C6.4 11.9 5.6 10.1 5.6 8S6.4 4.1 8 2.5z" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>`
const PRIVATE_MODE = new URLSearchParams(location.search).get('private') === '1'
if (PRIVATE_MODE) {
  document.body.classList.add('private')
  const badge = $('#privateBadge')
  if (badge) badge.hidden = false
}
const LOCK = `<svg viewBox="0 0 16 16" width="13" height="13"><path d="M4.6 7V5.3a3.4 3.4 0 0 1 6.8 0V7" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="3.2" y="7" width="9.6" height="6.8" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>`
const WARN = `<svg viewBox="0 0 16 16" width="13" height="13"><path d="M8 2.6l6 10.8H2z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M8 6.4v3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><circle cx="8" cy="11.4" r="0.8" fill="currentColor"/></svg>`
const SHIELD = `<svg viewBox="0 0 16 16" width="13" height="13"><path d="M8 2.2l4.6 1.7v3.8c0 2.9-1.9 5.1-4.6 6-2.7-.9-4.6-3.1-4.6-6V3.9z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M6 8.1l1.4 1.4L10.3 6.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`

let state = null
let settings = {}
let editing = false
let suggestions = []
let selected = -1
let tabEls = new Map()
let groupEls = new Map()
let lastIdsKey = ''
let draggingId = null
let dropIndex = -1
let marker = null
let toastTimer = null
let renameGroupId = null
let updateState = null
let updateTimer = null

/* ------------------------------- yardımcı ------------------------------- */

const clamp = (n, min, max) => Math.min(max, Math.max(min, n))

function displayUrl(url) {
  if (!url) return ''
  if (url.startsWith('nexora://')) return url.split('?')[0].replace(/\/$/, '')
  if (url.startsWith('file://')) {
    try {
      return decodeURIComponent(url).replace('file:///', '')
    } catch {
      return url
    }
  }
  if (url.startsWith('view-source:')) return url
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '')
}

function activeTab() {
  if (!state) return null
  return state.tabs.find((t) => t.id === state.activeId) || null
}

function groupById(id) {
  if (!state || !id) return null
  return (state.groups || []).find((g) => g.id === id) || null
}

/* Soğuk açılışta dış istek olmaması için uzak favicon yerine yerel rozet. */
function faviconFor(url) {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    const host = u.hostname.replace(/^www\./, '')
    if (!host) return ''
    const letter = (host[0] || '?').toLocaleUpperCase('tr-TR').replace(/[^A-Z0-9ÇĞİÖŞÜ]/g, '?')
    let hash = 0
    for (const char of host) hash = (hash + char.charCodeAt(0)) % 360
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">` +
      `<rect width="32" height="32" rx="8" fill="hsl(${hash} 60% 48%)"/>` +
      `<text x="16" y="22" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" ` +
      `font-size="18" font-weight="600" fill="#fff">${letter}</text></svg>`
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  } catch {
    return ''
  }
}

function rectOf(el) {
  const r = el.getBoundingClientRect()
  return { left: r.left, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
}

/* -------------------------------- toast -------------------------------- */

function toast(message, action) {
  if (!message) return
  els.toast.textContent = ''
  els.toast.appendChild(document.createTextNode(message))
  const hasAction = !!(
    action &&
    action.label &&
    action.channel === 'chrome:pwa-install-url' &&
    typeof api.installPwa === 'function'
  )
  els.toast.classList.toggle('has-action', hasAction)
  if (hasAction) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'toast-action'
    button.textContent = action.label
    button.setAttribute('aria-label', action.label)
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      api.installPwa(action.payload)
      els.toast.classList.remove('show')
    })
    els.toast.appendChild(button)
  }
  els.toast.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), hasAction ? 5000 : 2200)
}

/* Kullanıcı içeriği çevrilmesin: dinamik başlıkları i18n'den dışarı tut. */
function applyI18n() {
  const i18n = window.NexoraI18n
  if (!i18n || typeof i18n.apply !== 'function') return
  document.querySelectorAll('.tab .title, .bookmark span, .group-name, .toast').forEach((el) => {
    el.setAttribute('data-no-i18n', '')
  })
  i18n.apply(document, settings.language || 'tr')
}

/* -------------------------------- render -------------------------------- */

function render() {
  if (!state) return
  document.documentElement.dataset.theme = state.theme || 'dark'
  const vertical = settings.verticalTabs === true
  document.body.classList.toggle('vertical-tabs', vertical)
  renderTabs()
  renderToolbar()
  renderBookmarks()
  renderFind()
  if (els.split) {
    const on = !!state.splitId
    els.split.classList.toggle('active', on)
    els.split.title = on ? 'Bölünmüş ekranı kapat (Ctrl+Shift+S)' : 'Bölünmüş ekranı aç (Ctrl+Shift+S)'
  }
  if (els.maxBtn) {
    const max = !!state.maximized
    els.maxBtn.title = max ? 'Geri yükle' : 'Büyüt'
    els.maxBtn.innerHTML = max
      ? `<svg viewBox="0 0 16 16" width="10" height="10"><rect x="2.8" y="4.8" width="8.4" height="8.4" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M4.8 4.8V2.8h8.4v8.4h-2" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>`
      : `<svg viewBox="0 0 16 16" width="10" height="10"><rect x="3" y="3" width="10" height="10" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>`
  }
  reportLayout()
}

function renderTabs() {
  const tabs = state.tabs
  const groups = state.groups || []
  const groupsKey = groups
    .map((g) => `${g.id}:${g.name}:${g.colorHex}:${g.collapsed ? 1 : 0}`)
    .join(';')
  const key = tabs.map((t) => `${t.id}:${t.groupId || ''}:${t.pinned ? 1 : 0}`).join(',') + '|' + groupsKey
  if (key !== lastIdsKey) {
    lastIdsKey = key
    els.tabs.textContent = ''
    tabEls.clear()
    groupEls.clear()
    const seenGroups = new Set()
    for (const tab of tabs) {
      const group = tab.groupId ? groupById(tab.groupId) : null
      if (group && !seenGroups.has(group.id)) {
        seenGroups.add(group.id)
        const chip = createGroupChip(group, tabs.filter((t) => t.groupId === group.id).length)
        els.tabs.appendChild(chip)
        groupEls.set(group.id, chip)
      }
      if (group && group.collapsed && tab.id !== state.activeId) continue
      const el = createTabEl(tab)
      els.tabs.appendChild(el)
      tabEls.set(tab.id, el)
    }
  }
  for (const tab of tabs) {
    const el = tabEls.get(tab.id)
    if (el) updateTabEl(el, tab)
  }
}

function createGroupChip(group, count) {
  const el = document.createElement('div')
  el.className = 'tab-group' + (group.collapsed ? ' collapsed' : '')
  el.dataset.groupId = group.id
  el.style.setProperty('--gc', group.colorHex || '#4c8dff')
  el.title = `${group.name} — ${count} sekme (tıklayın: ${group.collapsed ? 'genişlet' : 'daralt'})`
  el.innerHTML = `
    <span class="group-dot"></span>
    <span class="group-name"></span>
    <span class="group-count"></span>
    <svg class="group-chev" viewBox="0 0 16 16" width="10" height="10"><path d="M4 6.5L8 10l4-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
  `
  el.querySelector('.group-name').textContent = group.name
  el.querySelector('.group-count').textContent = String(count)
  el.addEventListener('click', () => {
    api.updateGroup(group.id, { collapsed: !group.collapsed })
  })
  el.addEventListener('dblclick', (event) => {
    event.stopPropagation()
    openGroupRename(group.id, group.name)
  })
  el.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    event.stopPropagation()
    api.groupMenu({ id: group.id, rect: rectOf(el) })
  })
  return el
}

function openGroupRename(id, fallbackName) {
  const group = groupById(id)
  if (!group) return
  renameGroupId = id
  const chip = els.tabs.querySelector(`.tab-group[data-group-id="${id}"]`)
  const rect = chip ? chip.getBoundingClientRect() : { left: 16, top: 8, width: 160 }
  const input = els.groupNameInput
  input.hidden = false
  input.value = fallbackName || group.name
  input.style.left = Math.round(rect.left) + 'px'
  input.style.top = Math.round(rect.top) + 'px'
  input.style.width = Math.max(140, Math.round(rect.width) + 70) + 'px'
  requestAnimationFrame(() => {
    input.focus()
    input.select()
  })
  setTimeout(() => {
    if (renameGroupId !== id) return
    input.focus()
    input.select()
  }, 120)
}

function finishGroupRename(commit) {
  if (!renameGroupId) return
  const id = renameGroupId
  const value = els.groupNameInput.value.trim()
  renameGroupId = null
  els.groupNameInput.hidden = true
  els.groupNameInput.value = ''
  if (commit && value) api.updateGroup(id, { name: value })
}

function createTabEl(tab) {
  const el = document.createElement('div')
  el.className = 'tab'
  el.dataset.id = String(tab.id)
  el.setAttribute('role', 'tab')
  el.draggable = true
  el.innerHTML = `
    <span class="spinner"></span>
    <img class="favicon" alt="" draggable="false" />
    <span class="favicon-fallback">${GLOBE}</span>
    <span class="crash-badge" title="Sekme çöktü">!</span>
    <span class="sleep-badge" title="Sekme uyuyor (bellek tasarrufu)">Zz</span>
    <span class="translate-badge" title="Sayfa çevrildi">Ç</span>
    <span class="pin-badge" title="Sabitlenmiş sekme"><svg viewBox="0 0 16 16" width="11" height="11"><path d="M5.4 2.2 8 4.8l2.6-2.6 1 1L10.2 6l2.6 2.6-1 1L10 8.6V13H9v-4.4L7.4 10l-1-1L9.2 6 6.4 3.2z" fill="currentColor"/></svg></span>
    <span class="split-badge" title="Bölünmüş ekran paneli"><svg viewBox="0 0 16 16" width="11" height="11"><rect x="2" y="2.5" width="12" height="11" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M8 2.5v11" stroke="currentColor" stroke-width="1.2"/></svg></span>
    <span class="title"></span>
    <svg class="audio" viewBox="0 0 16 16"><path d="M3.8 6.3h2.3L9.6 3.6v8.8L6.1 9.7H3.8z" fill="currentColor"/><path d="M11.6 5.6a3.6 3.6 0 0 1 0 4.8" stroke="currentColor" fill="none" stroke-width="1.1" stroke-linecap="round"/></svg>
    <button class="close" title="Sekmeyi kapat" aria-label="Sekmeyi kapat">
      <svg viewBox="0 0 16 16" width="9" height="9"><path d="M3.6 3.6l8.8 8.8M12.4 3.6l-8.8 8.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
    </button>
  `

  const img = el.querySelector('.favicon')
  img.addEventListener('error', () => {
    img.style.display = 'none'
    const fb = el.querySelector('.favicon-fallback')
    if (fb) fb.style.display = 'flex'
  })

  el.addEventListener('click', () => api.selectTab(tab.id))
  el.addEventListener('auxclick', (e) => {
    if (e.button === 1) {
      e.preventDefault()
      api.closeTab(tab.id)
    }
  })
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    api.tabMenu({ id: tab.id, rect: rectOf(el) })
  })
  el.querySelector('.close').addEventListener('click', (e) => {
    e.stopPropagation()
    api.closeTab(tab.id)
  })

  el.addEventListener('dragstart', (e) => {
    draggingId = tab.id
    dropIndex = -1
    el.classList.add('dragging')
    e.dataTransfer.effectAllowed = 'move'
    try {
      e.dataTransfer.setData('text/plain', String(tab.id))
    } catch {
      /* yoksay */
    }
  })
  el.addEventListener('dragend', () => {
    draggingId = null
    el.classList.remove('dragging')
    hideMarker()
  })
  el.addEventListener('dragover', (e) => {
    if (draggingId === null) return
    e.preventDefault()
    const r = el.getBoundingClientRect()
    const vertical = document.body.classList.contains('vertical-tabs')
    const before = vertical
      ? e.clientY < r.top + r.height / 2
      : e.clientX < r.left + r.width / 2
    const ids = state.tabs.map((t) => t.id)
    const targetIdx = ids.indexOf(tab.id)
    dropIndex = targetIdx + (before ? 0 : 1)
    showMarker(el, before)
  })

  return el
}

function updateTabEl(el, tab) {
  const selected = tab.id === state.activeId
  el.classList.toggle('active', selected)
  el.classList.toggle('crashed', !!tab.crashed)
  el.setAttribute('aria-selected', selected ? 'true' : 'false')
  el.classList.toggle('loading', !!tab.loading)
  el.classList.toggle('audible', !!tab.audible && !tab.muted)
  el.classList.toggle('split', !!tab.split)
  el.classList.toggle('sleeping', !!tab.sleeping)
  el.classList.toggle('translated', !!tab.translated)
  el.title = (tab.title || tab.url || '') + (tab.pinned ? ' — Sabitlenmiş sekme' : '') + (tab.split ? ' — Bölünmüş ekran paneli' : '') + (tab.sleeping ? ' — Uyuyor, tıklanınca yeniden yüklenir' : '') + (tab.translated ? ' — Sayfa çevrildi' : '') + (tab.crashed ? ' — Sekme çöktü' : '')

  const group = tab.groupId ? groupById(tab.groupId) : null
  el.classList.toggle('pinned', !!tab.pinned)
  el.classList.toggle('grouped', !!group)
  if (group) el.style.setProperty('--gc', group.colorHex || '#4c8dff')
  else el.style.removeProperty('--gc')

  const title = el.querySelector('.title')
  if (title.textContent !== tab.title) title.textContent = tab.title || 'Yeni sekme'

  const img = el.querySelector('.favicon')
  const fb = el.querySelector('.favicon-fallback')
  if (tab.favicon) {
    if (img.getAttribute('src') !== tab.favicon) {
      img.style.display = ''
      img.src = tab.favicon
    }
    if (fb) fb.style.display = 'none'
  } else {
    img.removeAttribute('src')
    img.style.display = 'none'
    if (fb) fb.style.display = 'flex'
  }

  const closeBtn = el.querySelector('.close')
  if (closeBtn) {
    const label = tab.muted ? 'Sekmeyi kapat (sesi kapalı)' : 'Sekmeyi kapat'
    closeBtn.title = label
    closeBtn.setAttribute('aria-label', label)
  }
}

function showMarker(el, before) {
  if (!marker) {
    marker = document.createElement('div')
    marker.className = 'tab-insert'
    document.body.appendChild(marker)
  }
  const r = el.getBoundingClientRect()
  const vertical = document.body.classList.contains('vertical-tabs')
  if (vertical) {
    marker.style.left = Math.round(r.left + 3) + 'px'
    marker.style.top = Math.round(before ? r.top - 1 : r.bottom - 1) + 'px'
    marker.style.width = Math.max(24, Math.round(r.width - 6)) + 'px'
    marker.style.height = '2px'
  } else {
    marker.style.left = Math.round(before ? r.left - 1 : r.right - 1) + 'px'
    marker.style.top = Math.round(r.top + 3) + 'px'
    marker.style.width = '2px'
    marker.style.height = '30px'
  }
  marker.style.display = 'block'
}

function hideMarker() {
  if (marker) marker.style.display = 'none'
}

function commitDrop() {
  if (draggingId === null || dropIndex < 0 || !state) return
  const order = state.tabs.map((t) => t.id).filter((id) => id !== draggingId)
  const originalIndex = state.tabs.findIndex((t) => t.id === draggingId)
  let index = dropIndex
  if (originalIndex >= 0 && originalIndex < index) index -= 1
  index = clamp(index, 0, order.length)
  order.splice(index, 0, draggingId)
  api.reorderTabs(order)
  hideMarker()
}

function renderToolbar() {
  const tab = activeTab()
  els.back.disabled = !state.canGoBack
  els.forward.disabled = !state.canGoForward
  els.reloadIcon.style.display = state.loading ? 'none' : 'block'
  els.stopIcon.style.display = state.loading ? 'block' : 'none'
  els.reload.title = state.loading ? 'Durdur (Esc)' : 'Yenile (Ctrl+R)'

  if (!editing && tab) {
    const value = displayUrl(tab.url)
    if (els.omni.value !== value) els.omni.value = value
  }

  const url = tab ? tab.url : ''
  let icon = GLOBE
  let cls = 'omni-icon'
  let title = 'Adres'
  if (url.startsWith('https://')) {
    icon = LOCK
    cls += ' secure'
    title = 'Güvenli bağlantı (HTTPS)'
  } else if (url.startsWith('http://')) {
    icon = WARN
    cls += ' warn'
    title = 'Güvenli olmayan bağlantı (HTTP)'
  } else if (url.startsWith('nexora://')) {
    icon = SHIELD
    cls += ' secure'
    title = 'Nexora dahili sayfası'
  } else if (url.startsWith('file://')) {
    icon = GLOBE
    title = 'Yerel dosya'
  }
  if (els.omniIcon.className !== cls) els.omniIcon.className = cls
  if (els.omniIcon.dataset.icon !== icon) {
    els.omniIcon.dataset.icon = icon
    els.omniIcon.innerHTML = icon
  }
  els.omniIcon.title = title

  const starred = !!(
    tab &&
    tab.url &&
    state.bookmarks.some((b) => String(b.url).replace(/\/+$/, '').toLowerCase() === String(tab.url).replace(/\/+$/, '').toLowerCase())
  )
  els.star.classList.toggle('starred', starred)
  els.star.title = starred ? 'Yer iminden çıkar (Ctrl+D)' : 'Yer imlerine ekle (Ctrl+D)'

  if (state.downloads && state.downloads.count > 0) {
    els.dlBadge.hidden = false
    els.dlBadge.textContent = String(state.downloads.count)
  } else {
    els.dlBadge.hidden = true
  }

  const ad = state.adblock || {}
  els.adblock.classList.toggle('disabled', ad.enabled === false)
  els.adblock.title = ad.enabled === false
    ? 'Reklam engelleyici kapalı — açmak için tıklayın (Ctrl+Alt+A)'
    : `Reklam engelleyici — ${Number(ad.blocked) || 0} istek engellendi (Ctrl+Alt+A)`
  if (ad.enabled && Number(ad.blocked) > 0) {
    els.adBadge.hidden = false
    els.adBadge.textContent = String(ad.blocked)
  } else {
    els.adBadge.hidden = true
  }
}

/* Klasör simgesi (yer imi çubuğu klasörleri için). */
const FOLDER = `<svg viewBox="0 0 16 16" width="13" height="13"><path d="M2.4 4.4h4l1.2 1.5h5.9v6.3a1 1 0 0 1-1 1H3.4a1 1 0 0 1-1-1z" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/></svg>`

let bookmarkMenu = null

function closeBookmarkMenu() {
  if (!bookmarkMenu) return
  bookmarkMenu.remove()
  bookmarkMenu = null
}

function stateFolders() {
  return state && Array.isArray(state.bookmarkFolders) ? state.bookmarkFolders : []
}

function fillBookmarkMenu(folderId) {
  const menu = bookmarkMenu
  if (!menu) return
  menu.dataset.folder = folderId || ''
  menu.textContent = ''
  const folders = stateFolders()
  const current = folderId ? folders.find((folder) => folder.id === folderId) : null
  if (current && current.parentId) {
    const back = document.createElement('button')
    back.className = 'bookmark-menu-back'
    back.dataset.menuBack = current.parentId
    back.innerHTML = '<span aria-hidden="true">‹</span> Geri'
    menu.appendChild(back)
  }
  const children = folders
    .filter((folder) => (folder.parentId || null) === (folderId || null))
    .sort((left, right) => left.name.localeCompare(right.name, 'tr'))
  for (const folder of children) {
    const button = document.createElement('button')
    button.dataset.subfolder = folder.id
    button.className = 'bookmark-menu-folder'
    const icon = document.createElement('span')
    icon.className = 'bm-icon'
    icon.innerHTML = FOLDER
    button.appendChild(icon)
    const label = document.createElement('span')
    label.textContent = folder.name
    button.appendChild(label)
    menu.appendChild(button)
  }
  const bookmarks = state.bookmarks.filter((bookmark) => (
    (bookmark.folderId || null) === (folderId || null)
  ))
  for (const bookmark of bookmarks) {
    const button = document.createElement('button')
    button.dataset.menuUrl = bookmark.url
    button.title = bookmark.url
    const icon = document.createElement('span')
    icon.className = 'bm-icon'
    icon.innerHTML = GLOBE
    button.appendChild(icon)
    const label = document.createElement('span')
    label.textContent = bookmark.title || displayUrl(bookmark.url)
    button.appendChild(label)
    menu.appendChild(button)
  }
  if (!children.length && !bookmarks.length) {
    const empty = document.createElement('span')
    empty.className = 'bookmark-menu-empty'
    empty.textContent = 'Klasör boş'
    menu.appendChild(empty)
  }
  positionBookmarkMenu()
}

function positionBookmarkMenu() {
  const menu = bookmarkMenu
  if (!menu) return
  const anchor = menu._anchor
  if (!anchor) return
  const rect = anchor.getBoundingClientRect()
  menu.style.left = Math.round(rect.left) + 'px'
  menu.style.top = Math.round(rect.bottom + 4) + 'px'
  const bounds = menu.getBoundingClientRect()
  const maxLeft = window.innerWidth - bounds.width - 8
  if (bounds.left > maxLeft) menu.style.left = Math.round(Math.max(8, maxLeft)) + 'px'
  if (bounds.bottom > window.innerHeight - 8) {
    menu.style.top = Math.round(Math.max(8, rect.top - bounds.height - 4)) + 'px'
  }
}

function openBookmarkMenu(folderId, anchor) {
  closeBookmarkMenu()
  const menu = document.createElement('div')
  menu.className = 'bookmark-menu'
  menu._anchor = anchor
  document.body.appendChild(menu)
  bookmarkMenu = menu
  menu.addEventListener('click', (event) => {
    const back = event.target.closest('[data-menu-back]')
    if (back) {
      event.stopPropagation()
      fillBookmarkMenu(back.dataset.menuBack)
      return
    }
    const folder = event.target.closest('[data-subfolder]')
    if (folder) {
      event.stopPropagation()
      fillBookmarkMenu(folder.dataset.subfolder)
      return
    }
    const item = event.target.closest('[data-menu-url]')
    if (item) {
      event.stopPropagation()
      const url = item.dataset.menuUrl
      closeBookmarkMenu()
      api.go(url)
    }
  })
  fillBookmarkMenu(folderId)
}

function renderBookmarks() {
  const visible = !!state.bookmarkBar
  els.bookmarkBar.classList.toggle('visible', visible)
  if (!visible) {
    closeBookmarkMenu()
    return
  }
  const folders = stateFolders()
  const key = [
    state.bookmarks.length,
    state.bookmarks.map((b) => `${b.id}:${b.folderId || ''}`).join(','),
    folders.map((f) => `${f.id}:${f.parentId || ''}:${f.name}`).join(',')
  ].join('|')
  if (els.bookmarkBar.dataset.key !== key) {
    closeBookmarkMenu()
    els.bookmarkBar.dataset.key = key
    els.bookmarkBar.textContent = ''
    const rootFolders = folders
      .filter((folder) => !folder.parentId)
      .sort((left, right) => left.name.localeCompare(right.name, 'tr'))
    const rootBookmarks = state.bookmarks.filter((bookmark) => (
      !bookmark.folderId || !folders.some((folder) => folder.id === bookmark.folderId)
    ))
    if (!rootFolders.length && !rootBookmarks.length) {
      const empty = document.createElement('span')
      empty.className = 'empty'
      empty.textContent = 'Yer imi yok — adres çubuğundaki yıldıza tıklayarak ekleyin'
      els.bookmarkBar.appendChild(empty)
      return
    }
    for (const folder of rootFolders) {
      const btn = document.createElement('button')
      btn.className = 'bookmark folder'
      btn.title = `${folder.name} klasörü`
      const icon = document.createElement('span')
      icon.className = 'bm-icon'
      icon.innerHTML = FOLDER
      btn.appendChild(icon)
      const label = document.createElement('span')
      label.textContent = folder.name
      btn.appendChild(label)
      btn.addEventListener('click', (event) => {
        event.stopPropagation()
        if (bookmarkMenu && bookmarkMenu.dataset.folder === folder.id) closeBookmarkMenu()
        else openBookmarkMenu(folder.id, btn)
      })
      els.bookmarkBar.appendChild(btn)
    }
    for (const bookmark of rootBookmarks.slice(0, 24)) {
      const btn = document.createElement('button')
      btn.className = 'bookmark'
      btn.title = bookmark.url
      const icon = faviconFor(bookmark.url)
      if (icon) {
        const img = document.createElement('img')
        img.src = icon
        img.alt = ''
        img.draggable = false
        img.addEventListener('error', () => {
          const span = document.createElement('span')
          span.className = 'bm-icon'
          span.innerHTML = GLOBE
          img.replaceWith(span)
        })
        btn.appendChild(img)
      } else {
        const fallback = document.createElement('span')
        fallback.className = 'bm-icon'
        fallback.innerHTML = GLOBE
        btn.appendChild(fallback)
      }
      const label = document.createElement('span')
      label.textContent = bookmark.title || displayUrl(bookmark.url)
      btn.appendChild(label)
      btn.addEventListener('click', () => api.go(bookmark.url))
      btn.addEventListener('auxclick', (e) => {
        if (e.button === 1) {
          e.preventDefault()
          api.createTab({ url: bookmark.url })
        }
      })
      els.bookmarkBar.appendChild(btn)
    }
  }
}

function renderFind() {
  const open = !!state.findOpen
  els.findBar.classList.toggle('visible', open)
  if (!open && document.activeElement === els.findInput) els.findInput.blur()
}

/* ------------------------------- eylemler ------------------------------- */

els.newTab.addEventListener('click', () => api.createTab())
els.back.addEventListener('click', () => api.nav('back'))
els.forward.addEventListener('click', () => api.nav('forward'))
els.reload.addEventListener('click', () => api.nav(state.loading ? 'stop' : 'reload'))
els.home.addEventListener('click', () => api.nav('home'))
els.star.addEventListener('click', () => api.toggleBookmark())

document.addEventListener('click', (event) => {
  if (!bookmarkMenu) return
  if (bookmarkMenu.contains(event.target)) return
  if (event.target.closest && event.target.closest('.bookmark.folder')) return
  closeBookmarkMenu()
})
window.addEventListener('blur', closeBookmarkMenu)
window.addEventListener('resize', closeBookmarkMenu)
els.archives.addEventListener('click', () => api.openArchives())
els.downloads.addEventListener('click', () => api.openDownloads())
els.ai.addEventListener('click', () => api.openAI())
els.adblock.addEventListener('click', () => api.openAdblock())
els.apps.addEventListener('click', () => api.openApps())
els.split.addEventListener('click', () => api.toggleSplit())
els.menu.addEventListener('click', () => {
  api.menu(rectOf(els.menu))
})

document.querySelectorAll('.wc').forEach((btn) => {
  btn.addEventListener('click', () => api.windowAction(btn.dataset.action))
})

els.tabs.addEventListener('dragover', (e) => {
  if (draggingId !== null) e.preventDefault()
})
els.tabs.addEventListener('drop', (e) => {
  e.preventDefault()
  commitDrop()
})

/* ------------------------------- omnibox -------------------------------- */

function sendQuery() {
  if (!editing) return
  api.omniboxQuery({ text: els.omni.value, rect: rectOf(els.omniWrap) })
}

els.omni.addEventListener('focus', () => {
  editing = true
  els.omni.select()
  if (els.omni.value.trim()) sendQuery()
})

els.omni.addEventListener('blur', () => {
  editing = false
  selected = -1
  suggestions = []
  api.omniboxHide()
  renderToolbar()
})

els.omni.addEventListener('input', () => {
  selected = -1
  sendQuery()
})

els.omni.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!suggestions.length) return
    e.preventDefault()
    if (e.key === 'ArrowDown') selected = (selected + 1) % suggestions.length
    else selected = selected <= 0 ? suggestions.length - 1 : selected - 1
    api.omniboxSelect(selected)
    return
  }
  if (e.key === 'Escape') {
    e.preventDefault()
    suggestions = []
    selected = -1
    api.omniboxHide()
    els.omni.blur()
    renderToolbar()
    return
  }
  if (e.key === 'Enter') {
    e.preventDefault()
    const value = selected >= 0 && suggestions[selected] ? suggestions[selected].url : els.omni.value
    if (!value || !value.trim()) return
    api.omniboxAccept({ url: value })
    suggestions = []
    selected = -1
    els.omni.blur()
  }
})

/* --------------------------------- bul ---------------------------------- */

els.findInput.addEventListener('input', () => {
  const text = els.findInput.value
  api.find({ action: 'query', text })
  if (!text) els.findCount.textContent = '0/0'
})

els.findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault()
    api.find({ action: e.shiftKey ? 'prev' : 'next', text: els.findInput.value })
  } else if (e.key === 'Escape') {
    e.preventDefault()
    api.find({ action: 'close' })
  }
})

$('#findPrev').addEventListener('click', () => api.find({ action: 'prev', text: els.findInput.value }))
$('#findNext').addEventListener('click', () => api.find({ action: 'next', text: els.findInput.value }))
$('#findClose').addEventListener('click', () => api.find({ action: 'close' }))

els.groupNameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault()
    finishGroupRename(true)
  } else if (e.key === 'Escape') {
    e.preventDefault()
    finishGroupRename(false)
  }
})
els.groupNameInput.addEventListener('blur', () => finishGroupRename(true))

document.addEventListener('keydown', (e) => {
  if (!renameGroupId) return
  if (e.key === 'Escape') {
    e.preventDefault()
    finishGroupRename(false)
  }
})

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state && state.findOpen) {
    api.find({ action: 'close' })
  }
})

/* ------------------------------- olaylar -------------------------------- */

api.onState((next) => {
  state = next
  render()
  applyI18n()
})

api.onSettings((payload) => {
  if (!payload) return
  settings = payload.settings || settings
  if (state && payload.theme) state.theme = payload.theme
  render()
  applyI18n()
})

api.onSuggestions((payload) => {
  suggestions = (payload && payload.items) || []
  selected = -1
})

api.onFindOpen(() => {
  const focusInput = () => {
    if (!els.findBar.classList.contains('visible')) return
    els.findInput.focus()
    els.findInput.select()
  }
  focusInput()
  requestAnimationFrame(focusInput)
  setTimeout(focusInput, 150)
})

api.onFindResult((result) => {
  if (!result) return
  const matches = result.matches || 0
  const active = result.active || 0
  els.findCount.textContent = `${active}/${matches}`
})

api.onGroupRename((payload) => {
  if (payload && payload.id) openGroupRename(payload.id, payload.name)
})

api.onUpdateStatus((payload) => renderUpdate(payload))

els.updateAction.addEventListener('click', () => {
  if (!updateState) return
  if (updateState.state === 'downloaded') api.updateInstall()
  else api.updateDownload()
})

els.updateDismiss.addEventListener('click', () => {
  els.updateBanner.hidden = true
})

function renderUpdate(payload) {
  if (!payload || !els.updateBanner) return
  updateState = payload
  const kind = payload.state || 'idle'
  if (kind === 'idle') {
    els.updateBanner.hidden = true
    return
  }
  const titles = {
    checking: 'Güncelleme denetleniyor',
    available: 'Güncelleme hazır',
    none: 'Nexora güncel',
    downloading: 'Güncelleme indiriliyor',
    downloaded: 'Güncelleme indirildi',
    error: 'Güncelleme hatası',
    dev: 'Geliştirme modu',
    unavailable: 'Güncelleme kullanılamıyor'
  }
  els.updateBanner.hidden = false
  els.updateBanner.dataset.state = kind
  els.updateTitle.textContent = titles[kind] || 'Güncelleme'
  let text = payload.message || ''
  if (kind === 'available' && payload.version) text = `Nexora ${payload.version} yayınlandı.`
  if (kind === 'downloading' && payload.percent) text = `İndiriliyor… %${payload.percent}`
  els.updateText.textContent = text
  const showAction = kind === 'available' || kind === 'downloaded'
  els.updateAction.hidden = !showAction
  els.updateAction.textContent = kind === 'downloaded' ? 'Yeniden başlat' : 'İndir'
  clearTimeout(updateTimer)
  if (kind === 'none' || kind === 'error' || kind === 'dev' || kind === 'unavailable') {
    updateTimer = setTimeout(() => {
      els.updateBanner.hidden = true
    }, 6000)
  }
}

api.onToast((payload) => toast(payload && payload.message, payload && payload.action))

api.onFocusOmnibox((payload) => {
  els.omni.focus()
  els.omni.select()
  if (payload && payload.search) {
    els.omni.value = ''
    api.omniboxHide()
  }
})

api.onRequestUrl(() => {
  const value = els.omni.value
  if (value) api.go(value)
})

/* ------------------------------ boyut bildir ----------------------------- */

const SIDEBAR_WIDTH = 232

/* Yatay düzende chrome yüksekliği tüm üst şerittir. Dikey sekmelerde chrome
   görünümü pencereyi kaplar; içerik yalnızca sağ sütunun üst şeridinin altında
   başlar, bu yüzden yükseklik araç çubuğu/kitap çubuğu/bul çubuğu toplamıdır. */
function reportLayout() {
  const vertical = document.body.classList.contains('vertical-tabs')
  if (!vertical) {
    api.setSidebar(0)
    api.setHeight(Math.ceil(els.chrome.getBoundingClientRect().height))
    return
  }
  api.setSidebar(SIDEBAR_WIDTH)
  let top = 0
  for (const el of [document.querySelector('.toolbar'), els.bookmarkBar, els.findBar]) {
    if (!el) continue
    const rect = el.getBoundingClientRect()
    if (rect.height > 0) top = Math.max(top, rect.bottom)
  }
  api.setHeight(Math.max(48, Math.ceil(top)))
}

if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => reportLayout()).observe(els.chrome)
}
window.addEventListener('resize', reportLayout)

reportLayout()
api.ready()
api.requestUpdateStatus()
