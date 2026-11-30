'use strict'

$('#top').innerHTML = topbar('İndirmeler')

let items = []

const ARCHIVE_RE = /\.(zip|jar|apk|crx|tar|tgz|tar\.gz|tar\.bz2|tar\.xz|gz|bz2|xz|7z|rar|cab|iso|arj|lzh|lha)$/i
const ARCHIVE_MIME_RE = /^application\/(zip|x-zip-compressed|java-archive|vnd\.android\.package-archive|x-7z-compressed|vnd\.rar|x-rar(-compressed)?|x-tar|gzip|x-gzip|x-bzip2|x-xz|x-cab|vnd\.ms-cab-compressed|x-iso9660-image)(;|$)/i
const EXECUTABLE_RE = /\.(exe|bat|cmd|com|scr|msi|msp|mst|hta|ps1|psm1|pif|vbs|vbe|js|jse|wsf|wsh|scf|lnk|appref-ms|cpl|sys|drv|ocx)$/i

function fmtDuration(seconds) {
  const n = Math.max(0, Math.floor(Number(seconds) || 0))
  if (n < 60) return `${n} sn`
  if (n < 3600) return `${Math.floor(n / 60)} dk ${n % 60} sn`
  return `${Math.floor(n / 3600)} sa ${Math.floor((n % 3600) / 60)} dk`
}

function isExecutable(item) {
  return EXECUTABLE_RE.test(String(item.filename || '')) || EXECUTABLE_RE.test(String(item.path || ''))
}

function isArchive(item) {
  return !!item.archive || ARCHIVE_RE.test(String(item.filename || '')) || ARCHIVE_MIME_RE.test(String(item.mime || ''))
}

function stateLabel(item) {
  if (item.state === 'progressing') {
    if (item.paused) return 'Duraklatıldı'
    if (item.total > 0) return `%${Math.floor((item.received / item.total) * 100)}`
    return 'İndiriliyor'
  }
  if (item.state === 'completed') return 'Tamamlandı'
  if (item.state === 'cancelled') return 'İptal edildi'
  if (item.state === 'interrupted') return item.canResume ? 'Devam ettirilebilir' : 'Kesildi'
  return 'Başarısız'
}

function rowFor(item) {
  const percent = item.total > 0 ? Math.min(100, (item.received / item.total) * 100) : 0
  const active = item.state === 'progressing'
  const actions = []

  if (item.state === 'completed') {
    if (isArchive(item)) {
      actions.push(`<button class="iconbtn" data-action="archive" data-id="${item.id}" title="Arşiv yöneticisinde aç">${ICONS.archive}</button>`)
    }
    if (!isExecutable(item)) {
      actions.push(`<button class="iconbtn" data-action="open" data-id="${item.id}" title="Aç">${ICONS.open}</button>`)
    }
    actions.push(`<button class="iconbtn" data-action="show" data-id="${item.id}" title="Klasörde göster">${ICONS.folder}</button>`)
  }
  if (active) {
    actions.push(
      item.paused
        ? `<button class="iconbtn" data-action="resume" data-id="${item.id}" title="Devam et">${ICONS.play}</button>`
        : `<button class="iconbtn" data-action="pause" data-id="${item.id}" title="Duraklat">${ICONS.pause}</button>`
    )
    actions.push(`<button class="iconbtn" data-action="cancel" data-id="${item.id}" title="İptal">${ICONS.close}</button>`)
  }
  if (item.state === 'interrupted' || item.state === 'cancelled') {
    if (item.canResume) {
      actions.push(`<button class="iconbtn" data-action="resume" data-id="${item.id}" title="Devam et">${ICONS.play}</button>`)
    }
    actions.push(`<button class="iconbtn" data-action="retry" data-id="${item.id}" title="Yeniden dene">${ICONS.refresh || ICONS.download}</button>`)
  }
  if (!active) {
    actions.push(`<button class="iconbtn" data-action="remove" data-id="${item.id}" title="Listeden kaldır">${ICONS.trash}</button>`)
  }

  const sub = []
  sub.push(item.state === 'progressing' ? `${fmtBytes(item.received)} / ${item.total ? fmtBytes(item.total) : '?'}` : fmtBytes(item.received || item.total))
  if (item.state === 'progressing' && item.speed) sub.push(fmtSpeed(item.speed))
  if (item.state === 'progressing' && item.speed > 0 && item.total > item.received) {
    const eta = Math.max(1, Math.ceil((item.total - item.received) / item.speed))
    sub.push(`ETA ${fmtDuration(eta)}`)
  }
  if (item.state === 'completed' && isExecutable(item)) sub.push('Yürütülebilir dosya — Nexora açmaz')
  if (item.state === 'progressing' && item.path) sub.push(item.path)
  else if (item.path) sub.push(item.path)

  const badgeClass = item.state === 'completed' ? 'done' : item.state === 'interrupted' || item.state === 'cancelled' ? 'fail' : ''

  return `<div class="row" style="cursor: default">
    <div class="row-icon">${ICONS.download}</div>
    <div class="row-main">
      <div class="row-title">${esc(item.filename)}</div>
      <div class="row-sub">${esc(sub.filter(Boolean).join(' • '))}</div>
      ${active ? `<div class="dl-progress"><span style="width:${percent}%"></span></div>` : ''}
    </div>
    <div class="row-meta"><span class="badge-state ${badgeClass}">${esc(stateLabel(item))}</span></div>
    <div class="row-actions" style="opacity: 1">${actions.join('')}</div>
  </div>`
}

function render() {
  const list = $('#list')
  const active = items.filter((i) => i.state === 'progressing').length
  $('#count').textContent = items.length
    ? `${items.length} indirme${active ? ` • ${active} devam ediyor` : ''}`
    : 'İndirme geçmişi boş'

  if (!items.length) {
    list.innerHTML = emptyState('download', 'Henüz indirme yok', 'Bir dosya indirdiğinizde burada görünür.')
    return
  }

  list.innerHTML = `<div class="list">${items.map(rowFor).join('')}</div>`
}

$('#list').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]')
  if (!button) return
  const { action, id } = button.dataset
  items = await api.downloads.action(action, Number(id))
  render()
})

$('#folderBtn').addEventListener('click', () => api.downloads.action('folder'))
$('#clearBtn').addEventListener('click', async () => {
  items = await api.downloads.action('clear')
  render()
})

async function load() {
  try {
    items = await api.downloads.list()
  } catch {
    items = []
  }
  render()
}

api.onDownloads((list) => {
  items = list || []
  render()
})

load()
setInterval(() => {
  if (items.some((i) => i.state === 'progressing')) render()
}, 1000)
