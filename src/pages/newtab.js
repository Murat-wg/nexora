'use strict'

const brandEl = $('#brand')
brandEl.innerHTML = `${BRAND}<span class="word">Nexora</span>`
$('#searchIcon').innerHTML = ICONS.search

function tick() {
  const now = new Date()
  $('#clock').textContent = now.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
  $('#date').textContent = now.toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long' })
}
tick()
setInterval(tick, 1000)

/* -------------------------------- arama --------------------------------- */

$('#searchForm').addEventListener('submit', async (event) => {
  event.preventDefault()
  const text = $('#q').value.trim()
  if (!text) return
  try {
    const url = await api.normalize(text)
    if (url) location.href = url
  } catch {
    /* yoksay */
  }
})

/* ------------------------------- yer imleri ------------------------------ */

function renderBookmarks(bookmarks) {
  const strip = $('#bookmarks')
  strip.textContent = ''
  if (!bookmarks || !bookmarks.length) {
    strip.hidden = true
    return
  }
  strip.hidden = false
  for (const bookmark of bookmarks.slice(0, 6)) {
    const chip = document.createElement('a')
    chip.className = 'chip'
    chip.href = bookmark.url
    chip.title = bookmark.url
    const fav = faviconFor(bookmark.url)
    if (fav) {
      const img = document.createElement('img')
      img.src = fav
      img.alt = ''
      img.addEventListener('error', () => img.remove())
      chip.appendChild(img)
    }
    const label = document.createElement('span')
    label.textContent = bookmark.title || hostOf(bookmark.url)
    chip.appendChild(label)
    strip.appendChild(chip)
  }
}

let loading = false
async function load() {
  if (loading) return
  loading = true
  try {
    const data = await api.ntp()
    if (data && data.engine) $('#engine').textContent = data.engine.name
    const note = $('#privateNote')
    if (note) note.hidden = !(data && data.incognito)
    renderBookmarks(data && data.bookmarks)
  } catch {
    /* yoksay */
  } finally {
    loading = false
  }
}

load()
window.addEventListener('focus', load)
