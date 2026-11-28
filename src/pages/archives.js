'use strict'

$('#top').innerHTML = topbar('Arşivler')
$('#dropIcon').innerHTML = ICONS.archive

const statusEl = $('#status')
const recentEl = $('#recent')
const welcomeEl = $('#welcome')
const viewerEl = $('#viewer')

let recent = []
let current = null
let folder = ''
let query = ''
let preview = null
let activeEntry = null
let selected = new Set()
let statusTimer = null

function showStatus(message, kind = '') {
  statusEl.textContent = message || ''
  statusEl.className = kind ? `notice ${kind}` : 'notice'
  statusEl.hidden = !message
  clearTimeout(statusTimer)
  if (message && kind) statusTimer = setTimeout(() => { statusEl.hidden = true }, 5000)
}

function initialPath() {
  try {
    return new URLSearchParams(location.search).get('path') || null
  } catch {
    return null
  }
}

function renderRecent() {
  recentEl.innerHTML = recent.length
    ? recent
        .map(
          (item) => `<div class="recent-item ${current && current.path === item.path ? 'on' : ''}" data-path="${esc(item.path)}">
            <div class="row-icon">${ICONS.archive}</div>
            <div class="name" title="${esc(item.path)}">${esc(item.name)}</div>
            <div class="kind">${esc(item.kind)}</div>
          </div>`
        )
        .join('')
    : '<div class="recent-empty">Henüz arşiv açılmadı.</div>'
}

async function refreshRecent() {
  try {
    recent = await api.archives.list()
  } catch {
    recent = []
  }
  renderRecent()
}

function visibleEntries() {
  if (!current) return []
  const prefix = folder ? folder + '/' : ''
  const q = query.trim().toLocaleLowerCase('tr-TR')
  return current.entries
    .filter((entry) => {
      if (!entry.path.startsWith(prefix)) return false
      const relative = entry.path.slice(prefix.length)
      if (!relative || relative.includes('/')) return false
      return !q || (entry.name + ' ' + entry.path).toLocaleLowerCase('tr-TR').includes(q)
    })
    .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, 'tr') : a.dir ? -1 : 1))
}

function typeOf(entry) {
  if (entry.dir) return 'Klasör'
  const ext = entry.name.includes('.') ? entry.name.split('.').pop().toUpperCase() : 'DOSYA'
  return ext.slice(0, 8)
}

function rowsHtml() {
  const rows = visibleEntries()
  if (!rows.length) {
    return `<tr><td colspan="5" style="padding:26px;text-align:center;color:var(--muted)">Bu klasörde eşleşen dosya yok.</td></tr>`
  }
  return rows
    .map((entry) => {
      const checked = selected.has(entry.path) ? 'checked' : ''
      const isActive = activeEntry === entry.path ? 'on' : ''
      return `<tr data-path="${esc(entry.path)}" class="${isActive}">
        <td style="width:30px"><input type="checkbox" data-check="${esc(entry.path)}" ${checked}></td>
        <td><div class="arc-name">${entry.dir ? ICONS.folder : ICONS.file}<span class="label">${esc(entry.name)}</span></div></td>
        <td class="num">${entry.dir ? '—' : fmtBytes(entry.size)}</td>
        <td class="num">${esc(typeOf(entry))}</td>
        <td style="width:64px">${entry.dir ? '' : `<button class="btn arc-mini" data-extract="${esc(entry.path)}" title="Çıkar">Çıkar</button>`}</td>
      </tr>`
    })
    .join('')
}

function renderRows() {
  const body = $('#arcRows')
  if (!body) return
  body.innerHTML = rowsHtml()
  const button = $('#extractSelBtn')
  if (button) {
    const count = [...selected].filter((path) => {
      const entry = current && current.entries.find((item) => item.path === path)
      return entry && !entry.dir
    }).length
    button.disabled = count === 0
    button.textContent = count ? `Seçilenleri çıkar (${count})` : 'Seçilenleri çıkar'
  }
}

function crumbsHtml() {
  let html = `<button data-folder="">${esc(current.name)}</button>`
  let acc = ''
  for (const part of folder ? folder.split('/') : []) {
    acc = acc ? acc + '/' + part : part
    html += `<span>›</span><button data-folder="${esc(acc)}">${esc(part)}</button>`
  }
  return html
}

function previewHtml() {
  if (!preview) return ''
  let body = ''
  if (preview.kind === 'text') body = `<pre>${esc(preview.text || '')}</pre>`
  else if (preview.kind === 'image') body = `<img src="${preview.dataUrl}" alt="${esc(preview.name)}">`
  else if (preview.hex) body = `<div class="hex">${esc(preview.hex)}</div>`
  else body = `<div class="hex">Önizleme desteklenmiyor.</div>`
  const truncated = preview.truncated ? ' · yalnızca ilk 512 KB' : ''
  return `<div class="arc-preview">
    <div class="arc-preview-head">
      <span>${esc(preview.name || '')}${truncated}</span>
      <button class="iconbtn" id="previewClose" title="Önizlemeyi kapat">${ICONS.close}</button>
    </div>
    <div class="arc-preview-body">${body}</div>
  </div>`
}

function renderPreview() {
  const slot = $('#arcPreviewSlot')
  if (!slot) return
  slot.innerHTML = previewHtml()
  const close = $('#previewClose')
  if (close) {
    close.addEventListener('click', () => {
      preview = null
      activeEntry = null
      renderPreview()
      renderRows()
    })
  }
}

function renderViewer() {
  viewerEl.innerHTML = `
    <div class="arc-head">
      <div class="row-icon">${ICONS.archive}</div>
      <div class="arc-head-text">
        <h3 title="${esc(current.path)}">${esc(current.name)}</h3>
        <p>${esc(current.kind)} arşiv · ${fmtBytes(current.size)} · ${current.entries.length} öğe</p>
      </div>
    </div>
    <div class="arc-bar">
      <div class="arc-crumbs">${crumbsHtml()}</div>
      <input class="arc-search" id="arcSearch" type="search" placeholder="Arşivde ara…" value="${esc(query)}" spellcheck="false">
      <button class="btn arc-mini primary" id="extractAllBtn">Tümünü çıkar</button>
      <button class="btn arc-mini" id="extractSelBtn" disabled>Seçilenleri çıkar</button>
      <button class="btn arc-mini" id="revealBtn">Klasörde göster</button>
      <button class="btn arc-mini" id="closeBtn">Kapat</button>
    </div>
    <div style="max-height:430px;overflow:auto">
      <table class="arc-table">
        <thead><tr><th></th><th>Ad</th><th>Boyut</th><th>Tür</th><th></th></tr></thead>
        <tbody id="arcRows"></tbody>
      </table>
    </div>
    <div id="arcPreviewSlot"></div>
  `
  renderRows()
  renderPreview()

  $('#arcSearch').addEventListener('input', (event) => {
    query = event.target.value || ''
    renderRows()
  })
  $('#extractAllBtn').addEventListener('click', () => extract(null))
  $('#extractSelBtn').addEventListener('click', () => extract([...selected]))
  $('#revealBtn').addEventListener('click', () => api.archives.reveal(current.path))
  $('#closeBtn').addEventListener('click', () => {
    current = null
    preview = null
    selected = new Set()
    history.replaceState(null, '', location.pathname)
    render()
  })
  viewerEl.querySelector('.arc-crumbs').addEventListener('click', (event) => {
    const button = event.target.closest('[data-folder]')
    if (!button) return
    folder = button.dataset.folder
    query = ''
    renderViewer()
  })
  $('#arcRows').addEventListener('click', async (event) => {
    const check = event.target.closest('[data-check]')
    if (check) {
      if (check.checked) selected.add(check.dataset.check)
      else selected.delete(check.dataset.check)
      renderRows()
      return
    }
    const mini = event.target.closest('[data-extract]')
    if (mini) {
      await extract([mini.dataset.extract])
      return
    }
    const row = event.target.closest('tr[data-path]')
    if (!row) return
    const entry = current.entries.find((item) => item.path === row.dataset.path)
    if (!entry) return
    if (entry.dir) {
      folder = entry.path
      query = ''
      preview = null
      activeEntry = null
      renderViewer()
      return
    }
    activeEntry = entry.path
    renderRows()
    try {
      const result = await api.archives.read(current.path, entry.path)
      if (activeEntry !== entry.path) return
      preview = result.missing ? { name: entry.path, kind: 'binary', hex: 'İçerik okunamadı.' } : result
      renderPreview()
    } catch (error) {
      showStatus('Önizleme alınamadı: ' + error.message, 'fail')
    }
  })
}

function render() {
  renderRecent()
  if (!current) {
    welcomeEl.hidden = false
    viewerEl.hidden = true
    return
  }
  welcomeEl.hidden = true
  viewerEl.hidden = false
  renderViewer()
}

async function openPath(filePath) {
  if (!filePath) return
  try {
    showStatus('Arşiv okunuyor…')
    const info = await api.archives.inspect(filePath)
    current = info
    folder = ''
    query = ''
    preview = null
    activeEntry = null
    selected = new Set()
    await refreshRecent()
    render()
    showStatus('', '')
  } catch (error) {
    showStatus('Arşiv açılamadı: ' + error.message, 'fail')
  }
}

async function pickFile() {
  const result = await api.archives.open()
  if (result && result.error) showStatus('Arşiv açılamadı: ' + result.error, 'fail')
}

async function extract(entries) {
  if (!current) return
  try {
    showStatus('Çıkarılıyor…')
    const result = await api.archives.extract(current.path, entries)
    if (result.canceled) {
      showStatus('', '')
      return
    }
    showStatus(`${result.count} dosya çıkarıldı: ${result.target}`, 'done')
  } catch (error) {
    showStatus('Çıkarma başarısız: ' + error.message, 'fail')
  }
}

$('#openBtn').addEventListener('click', pickFile)
$('#pickBtn').addEventListener('click', pickFile)
$('#clearBtn').addEventListener('click', async () => {
  recent = await api.archives.clear()
  renderRecent()
  showStatus('Arşiv geçmişi temizlendi')
})

recentEl.addEventListener('click', (event) => {
  const item = event.target.closest('[data-path]')
  if (!item) return
  const target = recent.find((entry) => entry.path === item.dataset.path)
  if (target) openPath(target.path)
})

document.addEventListener('dragover', (event) => {
  if (!event.dataTransfer || ![...event.dataTransfer.types].includes('Files')) return
  event.preventDefault()
  welcomeEl.classList.add('over')
})

document.addEventListener('dragleave', (event) => {
  if (event.relatedTarget) return
  welcomeEl.classList.remove('over')
})

document.addEventListener('drop', async (event) => {
  if (!event.dataTransfer || !event.dataTransfer.files.length) return
  event.preventDefault()
  welcomeEl.classList.remove('over')
  const filePath = api.archives.pathForFile(event.dataTransfer.files[0])
  if (filePath) await openPath(filePath)
  else showStatus('Dosya yolu alınamadı.', 'fail')
})

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && preview) {
    preview = null
    activeEntry = null
    renderPreview()
    renderRows()
  }
})

api.onArchives((list) => {
  recent = list || []
  renderRecent()
})

refreshRecent().then(() => {
  const target = initialPath()
  if (target) openPath(target)
  else render()
})
