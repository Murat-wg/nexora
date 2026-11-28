'use strict'

$('#top').innerHTML = topbar('Yer imleri')
$('#searchIcon').innerHTML = ICONS.search

let items = []
let query = ''

function rowFor(bookmark) {
  const fav = faviconFor(bookmark.url)
  const icon = fav ? `<img data-fav src="${esc(fav)}" alt="" />` : ICONS.globe
  return `<div class="row" data-id="${esc(bookmark.id)}" data-url="${esc(bookmark.url)}">
    <div class="row-icon">${icon}</div>
    <div class="row-main">
      <div class="row-title" data-title="${esc(bookmark.id)}" title="Düzenlemek için çift tıklayın">${esc(bookmark.title || hostOf(bookmark.url))}</div>
      <div class="row-sub">${esc(prettyURL(bookmark.url))}</div>
    </div>
    <div class="row-actions">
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
  const list = $('#list')
  $('#count').textContent = items.length
    ? `${items.length} yer imi`
    : 'Henüz yer imi yok'

  if (!items.length) {
    list.innerHTML = emptyState(
      'bookmark',
      query ? 'Sonuç bulunamadı' : 'Yer iminiz yok',
      query ? 'Farklı bir arama deneyin.' : 'Adres çubuğundaki yıldıza tıklayarak veya yukarıdaki formu kullanarak yer imi ekleyin.'
    )
    return
  }

  list.innerHTML = `<div class="list">${items.map(rowFor).join('')}</div>`
  wireFavicons(list)
}

async function load() {
  try {
    const all = await api.bookmarks.list()
    const q = query.toLowerCase()
    items = q
      ? all.filter((b) => (b.title || '').toLowerCase().includes(q) || b.url.toLowerCase().includes(q))
      : all
  } catch {
    items = []
  }
  render()
}

$('#list').addEventListener('click', async (event) => {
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
  const row = event.target.closest('.row')
  if (row && row.dataset.url) location.href = row.dataset.url
})

$('#list').addEventListener('dblclick', (event) => {
  const title = event.target.closest('[data-title]')
  if (!title) return
  event.stopPropagation()
  title.contentEditable = 'true'
  title.focus()
  const range = document.createRange()
  range.selectNodeContents(title)
  const sel = window.getSelection()
  sel.removeAllRanges()
  sel.addRange(range)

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

let searchTimer = null
$('#q').addEventListener('input', (event) => {
  query = event.target.value.trim()
  clearTimeout(searchTimer)
  searchTimer = setTimeout(load, 130)
})

$('#q').addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.target.value = ''
    query = ''
    load()
  }
})

async function addBookmark() {
  const urlInput = $('#newUrl')
  const titleInput = $('#newTitle')
  let raw = urlInput.value.trim()
  if (!raw) {
    urlInput.focus()
    return
  }
  const url = await api.normalize(raw)
  if (!url) return
  await api.bookmarks.add({ url, title: titleInput.value.trim() || hostOf(url) })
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

$('#importBtn').addEventListener('click', async () => {
  const data = await api.bookmarks.importJSON()
  if (!data) return
  const list = Array.isArray(data) ? data : Array.isArray(data.bookmarks) ? data.bookmarks : []
  let added = 0
  for (const entry of list.slice(0, 2000)) {
    if (!entry || !entry.url) continue
    await api.bookmarks.add({ url: entry.url, title: entry.title || hostOf(entry.url) })
    added++
  }
  load()
  $('#importBtn').textContent = added ? `${added} içe aktarıldı` : 'Geçersiz dosya'
  setTimeout(() => ($('#importBtn').textContent = 'İçe aktar'), 2600)
})

load()
