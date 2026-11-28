'use strict'

$('#top').innerHTML = topbar('Geçmiş')
$('#searchIcon').innerHTML = ICONS.search

let items = []
let query = ''
let clearArmed = false

function rowFor(item) {
  const fav = faviconFor(item.url)
  const icon = fav ? `<img data-fav src="${esc(fav)}" alt="" />` : ICONS.globe
  return `<div class="row" data-url="${esc(item.url)}" data-id="${esc(item.id)}">
    <div class="row-icon">${icon}</div>
    <div class="row-main">
      <div class="row-title">${esc(item.title || prettyURL(item.url))}</div>
      <div class="row-sub">${esc(prettyURL(item.url))}</div>
    </div>
    <div class="row-meta">${esc(timeStr(item.time))}</div>
    <div class="row-actions">
      <button class="iconbtn" data-remove="${esc(item.id)}" title="Bu kaydı sil">${ICONS.trash}</button>
    </div>
  </div>`
}

function render() {
  const list = $('#list')
  const count = $('#count')

  count.textContent = items.length
    ? `${items.length.toLocaleString('tr-TR')} kayıt${query ? ' (filtrelendi)' : ''}`
    : query
      ? 'Eşleşen kayıt yok'
      : 'Henüz geçmiş yok'

  if (!items.length) {
    list.innerHTML = emptyState(
      'clock',
      query ? 'Sonuç bulunamadı' : 'Geçmişiniz boş',
      query ? 'Farklı anahtar kelimeler deneyin.' : 'Ziyaret ettiğiniz sayfalar otomatik olarak burada listelenir.'
    )
    return
  }

  let html = ''
  let lastDay = ''
  let open = false
  for (const item of items) {
    const day = dayLabel(item.time)
    if (day !== lastDay) {
      if (open) html += '</div>'
      html += `<div class="group-title">${esc(day)}</div><div class="list">`
      lastDay = day
      open = true
    }
    html += rowFor(item)
  }
  if (open) html += '</div>'
  list.innerHTML = html
  wireFavicons(list)
}

function wireFavicons(root) {
  root.querySelectorAll('img[data-fav]').forEach((img) => {
    img.addEventListener('error', () => {
      const parent = img.parentElement
      if (parent) parent.innerHTML = ICONS.globe
    })
  })
}

async function load() {
  try {
    items = await api.history.list(query)
  } catch {
    items = []
  }
  render()
}

$('#list').addEventListener('click', async (event) => {
  const remove = event.target.closest('[data-remove]')
  if (remove) {
    event.stopPropagation()
    await api.history.remove(remove.dataset.remove)
    load()
    return
  }
  const row = event.target.closest('.row')
  if (row && row.dataset.url) location.href = row.dataset.url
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

$('#clearBtn').addEventListener('click', async (event) => {
  const btn = event.currentTarget
  if (!clearArmed) {
    clearArmed = true
    btn.textContent = 'Emin misiniz? Tümünü sil'
    setTimeout(() => {
      if (clearArmed) {
        clearArmed = false
        btn.textContent = 'Geçmişi temizle'
      }
    }, 4000)
    return
  }
  clearArmed = false
  btn.textContent = 'Geçmişi temizle'
  await api.history.clear()
  load()
})

load()
