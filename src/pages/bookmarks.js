'use strict'

$('#top').innerHTML = topbar('Yer imleri')
$('#searchIcon').innerHTML = ICONS.search

let all = []
let folders = []
let selected = 'all' // all | root | <folder id>
let query = ''
let searchTimer = null
let folderClickTimer = null

const RENAME = `<svg viewBox="0 0 16 16" width="12" height="12"><path d="M3 11.6l.6-2.7 6.8-6.8 2.1 2.1-6.8 6.8z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M9.6 3l2.1 2.1" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>`

function folderById(id) {
  return folders.find((folder) => folder.id === id) || null
}

function childrenOf(parentId) {
  const parent = parentId || null
  return folders
    .filter((folder) => (folder.parentId || null) === parent)
    .sort((left, right) => left.name.localeCompare(right.name, 'tr'))
}

function folderPath(id) {
  const path = []
  const seen = new Set()
  let cursor = folderById(id)
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id)
    path.unshift(cursor.name)
    cursor = cursor.parentId ? folderById(cursor.parentId) : null
  }
  return path
}

function folderLabel(id) {
  return folderPath(id).join(' / ')
}

/* Silinmiş klasöre bağlı yer imleri klasörsüz sayılır. */
function itemFolderId(bookmark) {
  return bookmark.folderId && folderById(bookmark.folderId) ? bookmark.folderId : null
}

function directCount(folderId) {
  const target = folderId || null
  return all.filter((bookmark) => itemFolderId(bookmark) === target).length
}

function countFor(folderId) {
  let total = directCount(folderId)
  for (const child of childrenOf(folderId)) total += countFor(child.id)
  return total
}

function folderOptions(selectedId, excludeId = null) {
  const out = [`<option value=""${selectedId ? '' : ' selected'}>Yer imi çubuğu</option>`]
  const excluded = new Set()
  if (excludeId) {
    excluded.add(excludeId)
    let changed = true
    while (changed) {
      changed = false
      for (const folder of folders) {
        if (!excluded.has(folder.id) && excluded.has(folder.parentId)) {
          excluded.add(folder.id)
          changed = true
        }
      }
    }
  }
  const walk = (parentId, depth) => {
    for (const folder of childrenOf(parentId)) {
      if (excluded.has(folder.id)) continue
      const prefix = depth > 0 ? `${'— '.repeat(depth)}` : ''
      const selectedAttr = folder.id === selectedId ? ' selected' : ''
      out.push(`<option value="${esc(folder.id)}"${selectedAttr}>${esc(prefix + folder.name)}</option>`)
      walk(folder.id, depth + 1)
    }
  }
  walk(null, 0)
  return out.join('')
}

function renderFolders() {
  const rows = []
  const item = (key, label, count, depth, icon, deletable) => {
    rows.push(`<div class="bm-tree-item${selected === key ? ' active' : ''}" data-folder="${esc(key)}" style="--depth:${depth}">
      <span class="icon">${icon}</span>
      <span class="bm-folder-name"${deletable ? ` data-folder-name="${esc(key)}" title="Yeniden adlandırmak için çift tıklayın"` : ''}>${esc(label)}</span>
      <span class="bm-tree-count">${count}</span>
      ${deletable ? `<button class="bm-tree-del" data-rename-folder="${esc(key)}" title="Yeniden adlandır">${RENAME}</button>
      <button class="bm-tree-del" data-del-folder="${esc(key)}" title="Klasörü sil">${ICONS.trash}</button>` : ''}
    </div>`)
  }

  item('all', 'Tüm yer imleri', all.length, 0, ICONS.bookmark, false)
  item('root', 'Klasörsüz', directCount(null), 0, ICONS.globe, false)

  const guard = new Set()
  const walk = (parentId, depth) => {
    for (const folder of childrenOf(parentId)) {
      if (guard.has(folder.id) || depth > 9) continue
      guard.add(folder.id)
      item(folder.id, folder.name, countFor(folder.id), depth, ICONS.folder, true)
      walk(folder.id, depth + 1)
    }
  }
  walk(null, 0)
  $('#folders').innerHTML = rows.join('')
}

function visibleItems() {
  let list = all.slice()
  if (query) {
    const needle = query.toLocaleLowerCase('tr')
    list = list.filter((bookmark) => (
      String(bookmark.title || '').toLocaleLowerCase('tr').includes(needle) ||
      String(bookmark.url || '').toLocaleLowerCase('tr').includes(needle)
    ))
  } else if (selected === 'root') {
    list = list.filter((bookmark) => !itemFolderId(bookmark))
  } else if (selected !== 'all') {
    list = list.filter((bookmark) => itemFolderId(bookmark) === selected)
  }
  return list
}

function rowFor(bookmark) {
  const fav = faviconFor(bookmark.url)
  const icon = fav ? `<img data-fav src="${esc(fav)}" alt="" />` : ICONS.globe
  const folderId = itemFolderId(bookmark)
  const tag = folderId ? `<span class="bm-tag" title="${esc(folderLabel(folderId))}">${esc(folderLabel(folderId))}</span>` : ''
  return `<div class="row" data-id="${esc(bookmark.id)}" data-url="${esc(bookmark.url)}">
    <div class="row-icon">${icon}</div>
    <div class="row-main">
      <div class="row-title" data-title="${esc(bookmark.id)}" title="Düzenlemek için çift tıklayın">${esc(bookmark.title || hostOf(bookmark.url))}</div>
      <div class="row-sub">${esc(prettyURL(bookmark.url))}${tag}</div>
    </div>
    <div class="row-actions">
      <select class="bm-move" data-move="${esc(bookmark.id)}" title="Klasöre taşı">${folderOptions(folderId)}</select>
      <button class="iconbtn" data-open="${esc(bookmark.url)}" title="Yeni sekmede aç">${ICONS.open}</button>
      <button class="iconbtn" data-remove="${esc(bookmark.id)}" title="Sil">${ICONS.trash}</button>
    </div>
  </div>`
}

function wireFavicons(root) {
  root.querySelectorAll('img[data-fav]').forEach((img) => {
    img.addEventListener('error', () => {
      if (img.parentElement) img.parentElement.innerHTML = ICONS.globe
    })
  })
}

function render() {
  renderFolders()

  const addFolder = $('#newFolder')
  if (addFolder) {
    const current = selected === 'all' || selected === 'root' ? '' : selected
    addFolder.innerHTML = folderOptions(current)
  }
  if (!$('#folderForm').hidden) {
    const current = $('#folderParent').value
    $('#folderParent').innerHTML = folderOptions(current || null)
  }

  const items = visibleItems()
  const list = $('#list')
  if (query) {
    $('#count').textContent = `${items.length} sonuç`
  } else if (selected === 'all') {
    $('#count').textContent = `${all.length} yer imi · ${folders.length} klasör`
  } else if (selected === 'root') {
    $('#count').textContent = `${items.length} yer imi (klasörsüz)`
  } else {
    $('#count').textContent = `${folderLabel(selected)} · ${items.length} yer imi`
  }

  if (!items.length) {
    const message = query
      ? emptyState('bookmark', 'Sonuç bulunamadı', 'Farklı bir arama deneyin.')
      : selected !== 'all' && selected !== 'root'
        ? emptyState('folder', 'Bu klasör boş', 'Yer imlerini satırdaki klasör menüsünden taşıyabilir veya yukarıdaki formdan ekleyebilirsiniz.')
        : emptyState(
          'bookmark',
          'Yer iminiz yok',
          'Adres çubuğundaki yıldıza tıklayarak veya yukarıdaki formu kullanarak yer imi ekleyin.'
        )
    list.innerHTML = message
    return
  }

  list.innerHTML = `<div class="list">${items.map(rowFor).join('')}</div>`
  wireFavicons(list)
}

async function load() {
  try {
    const [bookmarkList, folderList] = await Promise.all([
      api.bookmarks.list(),
      api.bookmarks.folders.list()
    ])
    all = Array.isArray(bookmarkList) ? bookmarkList : []
    folders = Array.isArray(folderList) ? folderList : []
  } catch {
    all = []
    folders = []
  }
  if (selected !== 'all' && selected !== 'root' && !folderById(selected)) selected = 'all'
  render()
}

/* ------------------------------ klasör ağacı ------------------------------ */

function openFolderForm() {
  const form = $('#folderForm')
  form.hidden = false
  const parent = selected === 'all' || selected === 'root' ? '' : selected
  $('#folderParent').innerHTML = folderOptions(parent)
  $('#folderName').value = ''
  $('#folderError').hidden = true
  $('#folderName').focus()
}

function closeFolderForm() {
  $('#folderForm').hidden = true
  $('#folderName').value = ''
  $('#folderError').hidden = true
}

$('#newFolderBtn').addEventListener('click', () => {
  if ($('#folderForm').hidden) openFolderForm()
  else closeFolderForm()
})

$('#folderCancel').addEventListener('click', closeFolderForm)

async function createFolder() {
  const name = $('#folderName').value.trim()
  const error = $('#folderError')
  if (!name) {
    error.textContent = 'Klasör adı gerekli'
    error.hidden = false
    $('#folderName').focus()
    return
  }
  const parentId = $('#folderParent').value || null
  const result = await api.bookmarks.folders.add({ name, parentId })
  if (!result || !result.ok) {
    error.textContent = (result && result.error) || 'Klasör oluşturulamadı'
    error.hidden = false
    return
  }
  closeFolderForm()
  if (result.folder) selected = result.folder.id
  await load()
}

$('#folderCreate').addEventListener('click', createFolder)
$('#folderName').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault()
    createFolder()
  } else if (event.key === 'Escape') {
    closeFolderForm()
  }
})

$('#folders').addEventListener('click', async (event) => {
  const remove = event.target.closest('[data-del-folder]')
  if (remove) {
    event.stopPropagation()
    clearTimeout(folderClickTimer)
    const folder = folderById(remove.dataset.delFolder)
    if (!folder) return
    const total = countFor(folder.id)
    const ok = window.confirm(
      `"${folder.name}" klasörü silinsin mi?\n` +
      `Alt klasörler ve içindeki ${total} yer imi üst klasöre taşınır; hiçbir yer imi silinmez.`
    )
    if (!ok) return
    const result = await api.bookmarks.folders.remove(folder.id)
    if (result && result.ok) {
      selected = folder.parentId || 'root'
      await load()
    }
    return
  }
  const rename = event.target.closest('[data-rename-folder]')
  if (rename) {
    event.stopPropagation()
    clearTimeout(folderClickTimer)
    const row = rename.closest('[data-folder]')
    const name = row && row.querySelector('[data-folder-name]')
    if (name) startFolderRename(name)
    return
  }
  if (event.target.closest('[contenteditable="true"]')) return
  const row = event.target.closest('[data-folder]')
  if (!row) return
  if (row.dataset.folder === selected) return
  const target = row.dataset.folder
  /* Çift tıklamayla yeniden adlandırmayı bozmamak için seçimi kısa süre geciktir. */
  clearTimeout(folderClickTimer)
  folderClickTimer = setTimeout(async () => {
    selected = target
    await load()
  }, 180)
})

function startFolderRename(name) {
  const id = name.dataset.folderName
  const folder = folderById(id)
  if (!folder) return
  const original = folder.name
  name.contentEditable = 'true'
  name.focus()
  const range = document.createRange()
  range.selectNodeContents(name)
  const selection = window.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)

  const finish = async (save) => {
    name.contentEditable = 'false'
    name.removeEventListener('keydown', onKey)
    name.removeEventListener('blur', onBlur)
    if (save) {
      const value = name.textContent.trim()
      if (value && value !== original) {
        const result = await api.bookmarks.folders.update({ id, name: value })
        if (!result || !result.ok) {
          $('#count').textContent = (result && result.error) || 'Klasör yeniden adlandırılamadı'
          setTimeout(load, 1800)
          return
        }
      }
    }
    load()
  }
  const onKey = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      finish(true)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      finish(false)
    }
  }
  const onBlur = () => finish(true)
  name.addEventListener('keydown', onKey)
  name.addEventListener('blur', onBlur)
}

$('#folders').addEventListener('dblclick', (event) => {
  const name = event.target.closest('[data-folder-name]')
  if (!name) return
  event.preventDefault()
  event.stopPropagation()
  clearTimeout(folderClickTimer)
  startFolderRename(name)
})

/* -------------------------------- liste ---------------------------------- */

$('#list').addEventListener('click', async (event) => {
  if (event.target.closest('select')) return
  const remove = event.target.closest('[data-remove]')
  if (remove) {
    event.stopPropagation()
    await api.bookmarks.remove(remove.dataset.remove)
    load()
    return
  }
  const open = event.target.closest('[data-open]')
  if (open) {
    event.stopPropagation()
    location.href = open.dataset.open
    return
  }
  if (event.target.closest('[contenteditable="true"]')) return
  /* Başlık çift tıklamayla düzenlenir; tek tıklama gezinmeyi tetiklemez. */
  if (event.target.closest('[data-title]')) return
  const row = event.target.closest('.row')
  if (row && row.dataset.url) location.href = row.dataset.url
})

$('#list').addEventListener('change', async (event) => {
  const select = event.target.closest('[data-move]')
  if (!select) return
  event.stopPropagation()
  const id = select.dataset.move
  const folderId = select.value || null
  const result = await api.bookmarks.move({ id, folderId })
  if (!result || !result.ok) {
    $('#count').textContent = (result && result.error) || 'Yer imi taşınamadı'
    setTimeout(load, 1800)
    return
  }
  await load()
})

$('#list').addEventListener('dblclick', (event) => {
  const title = event.target.closest('[data-title]')
  if (!title) return
  event.stopPropagation()
  title.contentEditable = 'true'
  title.focus()
  const range = document.createRange()
  range.selectNodeContents(title)
  const selection = window.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)

  const finish = async (save) => {
    title.contentEditable = 'false'
    title.removeEventListener('keydown', onKey)
    title.removeEventListener('blur', onBlur)
    if (save) {
      const value = title.textContent.trim()
      if (value) await api.bookmarks.update({ id: title.dataset.title, title: value })
    }
    load()
  }
  const onKey = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      finish(true)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      finish(false)
    }
  }
  const onBlur = () => finish(true)
  title.addEventListener('keydown', onKey)
  title.addEventListener('blur', onBlur)
})

$('#q').addEventListener('input', (event) => {
  query = event.target.value.trim()
  clearTimeout(searchTimer)
  searchTimer = setTimeout(render, 130)
})

$('#q').addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.target.value = ''
    query = ''
    render()
  }
})

/* --------------------------------- ekleme -------------------------------- */

async function addBookmark() {
  const urlInput = $('#newUrl')
  const titleInput = $('#newTitle')
  const folderInput = $('#newFolder')
  let raw = urlInput.value.trim()
  if (!raw) {
    urlInput.focus()
    return
  }
  const url = await api.normalize(raw)
  if (!url) return
  const folderId = folderInput.value || null
  await api.bookmarks.add({ url, title: titleInput.value.trim() || hostOf(url), folderId })
  urlInput.value = ''
  titleInput.value = ''
  urlInput.focus()
  load()
}

$('#addBtn').addEventListener('click', addBookmark)
$('#newUrl').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') addBookmark()
})
$('#newTitle').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') addBookmark()
})

/* ------------------------------ içe aktarma ------------------------------ */

$('#importBtn').addEventListener('click', async () => {
  const button = $('#importBtn')
  button.disabled = true
  let result = null
  try {
    result = await api.bookmarks.importFile()
  } catch {
    result = null
  } finally {
    button.disabled = false
  }
  if (!result) return
  if (result.cancelled) return
  if (!result.ok) {
    button.textContent = 'İçe aktarılamadı'
  } else {
    await load()
    const foldersAdded = Number(result.foldersAdded) || 0
    button.textContent = result.added
      ? `${result.added} içe aktarıldı${foldersAdded ? ` · ${foldersAdded} klasör` : ''}`
      : 'Yeni yer imi yok'
  }
  setTimeout(() => (button.textContent = 'İçe aktar'), 2800)
})

load()
