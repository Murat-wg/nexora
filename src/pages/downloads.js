'use strict'

$('#top').innerHTML = topbar('İndirmeler')

let items = []
let filter = 'all'
let categoryFilter = 'all'
let query = ''
let detailId = null

const ARCHIVE_RE = /\.(zip|jar|apk|crx|tar|tgz|tar\.gz|tar\.bz2|tar\.xz|gz|bz2|xz|7z|rar|cab|iso|arj|lzh|lha)$/i
const ARCHIVE_MIME_RE = /^application\/(zip|x-zip-compressed|java-archive|vnd\.android\.package-archive|x-7z-compressed|vnd\.rar|x-rar(-compressed)?|x-tar|gzip|x-gzip|x-bzip2|x-xz|x-cab|vnd\.ms-cab-compressed|x-iso9660-image)(;|$)/i
const EXECUTABLE_RE = /\.(exe|bat|cmd|com|scr|msi|msp|mst|hta|ps1|psm1|pif|vbs|vbe|js|jse|wsf|wsh|scf|lnk|appref-ms|cpl|sys|drv|ocx)$/i
const ACTIVE_STATES = new Set(['queued', 'probing', 'progressing', 'confirming'])

const CATEGORY_LABELS = {
  image: 'Görsel',
  video: 'Video',
  audio: 'Ses',
  archive: 'Arşiv',
  document: 'Belge',
  executable: 'Yürütülebilir',
  other: 'Diğer'
}
const CATEGORY_ICONS = {
  image: ICONS.image || ICONS.file,
  video: ICONS.video || ICONS.file,
  audio: ICONS.audio || ICONS.file,
  archive: ICONS.archive,
  document: ICONS.file,
  executable: ICONS.file,
  other: ICONS.file
}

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

function isActive(item) {
  return ACTIVE_STATES.has(item.state)
}

function hasThreat(item) {
  return !!item.threat || !!(item.scan && item.scan.state === 'threat')
}

function isScanning(item) {
  return !!(item.scan && (item.scan.state === 'pending' || item.scan.state === 'running'))
}

function scanLabel(item) {
  if (!item.scan) return ''
  const detail = item.scan.detail ? ` (${item.scan.detail})` : ''
  switch (item.scan.state) {
    case 'clean': return 'Defender: temiz'
    case 'threat': return 'Defender: tehdit' + detail
    case 'running': return 'Defender: taranıyor'
    case 'pending': return 'Defender: sırada'
    case 'disabled': return 'Defender: tarama kapalı'
    case 'unsupported': return 'Defender: desteklenmiyor'
    case 'unavailable': return 'Defender: kullanılamıyor'
    default: return 'Defender: tarama hatası' + detail
  }
}

function stateLabel(item) {
  if (hasThreat(item)) return 'Tehdit'
  if (item.state === 'queued') return item.userPaused ? 'Duraklatıldı' : 'Sırada'
  if (item.state === 'confirming') return 'Onay bekliyor'
  if (item.state === 'probing') return 'Sunucu denetleniyor'
  if (item.state === 'progressing') {
    if (item.throttled) return 'Hız sınırlandı'
    if (item.userPaused || item.paused) return 'Duraklatıldı'
    if (item.total > 0) return `%${Math.floor((item.received / item.total) * 100)}`
    return 'İndiriliyor'
  }
  if (item.state === 'completed') return 'Tamamlandı'
  if (item.state === 'cancelled') return item.reason === 'installer-declined' ? 'Güvenlik uyarısı' : 'İptal edildi'
  if (item.state === 'interrupted') return item.canResume ? 'Devam ettirilebilir' : 'Kesildi'
  if (item.scheduled) return 'Zamanlandı'
  return 'Başarısız'
}

function categoryLabel(item) {
  return CATEGORY_LABELS[item.category || 'other'] || 'Diğer'
}

function rowFor(item) {
  const percent = item.total > 0 ? Math.min(100, (item.received / item.total) * 100) : 0
  const active = isActive(item)
  const threat = hasThreat(item)
  const actions = []

  if (item.state === 'completed') {
    if (isArchive(item) && !threat) {
      actions.push(`<button class="iconbtn" data-action="archive" data-id="${item.id}" title="Arşiv yöneticisinde aç">${ICONS.archive}</button>`)
    }
    if (!isExecutable(item) && !threat) {
      actions.push(`<button class="iconbtn" data-action="open" data-id="${item.id}" title="Aç">${ICONS.open}</button>`)
    }
    if (item.path) {
      actions.push(`<button class="iconbtn" data-action="show" data-id="${item.id}" title="Klasörde göster">${ICONS.folder}</button>`)
      actions.push(`<button class="iconbtn" data-action="details" data-id="${item.id}" title="SHA-256, hız grafiği ve tarama ayrıntıları">${ICONS.hash}</button>`)
    }
  }
  if (item.state === 'confirming') {
    actions.push(`<button class="iconbtn" data-action="cancel" data-id="${item.id}" title="İptal">${ICONS.close}</button>`)
  } else if (active) {
    if (item.state === 'queued') {
      if (item.userPaused) {
        actions.push(`<button class="iconbtn" data-action="resume" data-id="${item.id}" title="Başlat">${ICONS.play}</button>`)
      }
      actions.push(`<button class="iconbtn" data-action="cancel" data-id="${item.id}" title="İptal">${ICONS.close}</button>`)
    } else if (item.state === 'probing') {
      actions.push(`<button class="iconbtn" data-action="cancel" data-id="${item.id}" title="İptal">${ICONS.close}</button>`)
    } else {
      const paused = item.userPaused || item.throttled || item.paused
      actions.push(
        paused
          ? `<button class="iconbtn" data-action="resume" data-id="${item.id}" title="Devam et">${ICONS.play}</button>`
          : `<button class="iconbtn" data-action="pause" data-id="${item.id}" title="Duraklat">${ICONS.pause}</button>`
      )
      actions.push(`<button class="iconbtn" data-action="cancel" data-id="${item.id}" title="İptal">${ICONS.close}</button>`)
    }
  }
  if (item.state === 'interrupted' || item.state === 'cancelled') {
    if (item.canResume) {
      actions.push(`<button class="iconbtn" data-action="resume" data-id="${item.id}" title="Devam et">${ICONS.play}</button>`)
    }
    actions.push(`<button class="iconbtn" data-action="retry" data-id="${item.id}" title="Yeniden dene">${ICONS.refresh || ICONS.download}</button>`)
    if (item.retryAttempts > 0 && item.retryAttempts < (item.maxRetries || 3)) {
      actions.push(`<button class="iconbtn" data-action="auto-retry" data-id="${item.id}" title="Otomatik tekrar dene">${ICONS.refresh || ICONS.download}</button>`)
    }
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
  if (item.mode === 'segmented') sub.push('Parçalı indirme')
  if (item.state === 'queued' && !item.userPaused) sub.push('Kuyrukta bekliyor')
  if (item.state === 'confirming') sub.push('Yükleyici onayı bekleniyor')
  if (item.scheduled) sub.push(`Zamanlandı: ${new Date(item.scheduleAt || 0).toLocaleString('tr-TR')}`)
  if (isScanning(item)) sub.push(scanLabel(item))
  else if (item.scan && item.scan.state !== 'clean') sub.push(scanLabel(item))
  if (item.scan && item.scan.state === 'clean') sub.push(scanLabel(item))
  if (threat) sub.push('Dosyayı açmayın; Defender sonucunu inceleyin')
  if (item.state === 'completed' && isExecutable(item)) sub.push('Yürütülebilir dosya — Nexora açmaz')
  if (item.state === 'cancelled' && item.reason === 'installer-declined') sub.push('Güvenlik uyarısı reddedildi')
  if (item.error) sub.push(item.error)
  if (item.sha256) sub.push(`SHA-256 ${item.sha256.slice(0, 12)}…`)
  if (item.verify) sub.push(item.verify.ok ? 'Özet doğrulandı' : 'Özet doğrulanamadı')
  if (item.path) sub.push(item.path)
  if (item.mirrors && item.mirrors.length) sub.push(`${item.mirrors.length} aynalı sunucu`)

  const badgeClass = threat || item.state === 'interrupted' || item.state === 'cancelled'
    ? 'fail'
    : item.state === 'completed'
      ? 'done'
      : item.state === 'queued' || item.state === 'confirming' || item.scheduled
        ? 'warn'
        : ''

  return `<div class="row" style="cursor: default">
    <div class="row-icon">${CATEGORY_ICONS[item.category || 'other'] || ICONS.download}</div>
    <div class="row-main">
      <div class="row-title">${esc(item.filename)}</div>
      <div class="row-sub">${esc(sub.filter(Boolean).join(' • '))}</div>
      ${item.state === 'progressing' ? `<div class="dl-progress"><span style="width:${percent}%"></span></div>` : ''}
    </div>
    <div class="row-meta">
      <span class="badge-state ${badgeClass}">${esc(stateLabel(item))}</span>
      <span class="badge-cat">${esc(categoryLabel(item))}</span>
    </div>
    <div class="row-actions" style="opacity: 1">${actions.join('')}</div>
  </div>`
}

function matches(item) {
  if (filter === 'active' && !isActive(item)) return false
  if (filter === 'done' && item.state !== 'completed') return false
  if (filter === 'failed' && item.state !== 'interrupted' && item.state !== 'cancelled') return false
  if (categoryFilter !== 'all' && item.category !== categoryFilter) return false
  if (!query) return true
  const haystack = [item.filename, item.url, item.path, item.error, item.category].join(' ').toLocaleLowerCase('tr-TR')
  return haystack.includes(query)
}

function render() {
  const list = $('#list')
  const active = items.filter(isActive).length
  const queued = items.filter((item) => item.state === 'queued').length
  const scheduled = items.filter((item) => item.scheduled).length
  $('#count').textContent = items.length
    ? `${items.length} indirme${active ? ` • ${active} etkin` : ''}${queued ? ` • ${queued} sırada` : ''}${scheduled ? ` • ${scheduled} zamanlandı` : ''}`
    : 'İndirme geçmişi boş'

  if (!items.length) {
    list.innerHTML = emptyState('download', 'Henüz indirme yok', 'Bir dosya indirdiğinizde burada görünür.')
    return
  }

  const visible = items.filter(matches)
  if (!visible.length) {
    list.innerHTML = emptyState('search', 'Sonuç bulunamadı', 'Arama metnini veya filtreyi değiştirin.')
    return
  }

  list.innerHTML = `<div class="list">${visible.map(rowFor).join('')}</div>`
}

function detailItem() {
  return items.find((item) => item.id === detailId) || null
}

function renderSpeedGraph(item) {
  const history = item.speedHistory || []
  if (!history.length) return '<div style="color:var(--muted);font-size:12px">Hız verisi yok</div>'
  const maxSpeed = Math.max(...history.map((s) => s.speed || 0), 1)
  const width = 200
  const height = 60
  const barWidth = Math.max(2, Math.floor(width / Math.min(history.length, 40)))
  const recent = history.slice(-40)
  let svg = `<svg width="${width}" height="${height}" class="speed-graph" role="img" aria-label="Hız grafiği">`
  recent.forEach((sample, index) => {
    const h = maxSpeed > 0 ? Math.round((sample.speed / maxSpeed) * (height - 8)) : 0
    const x = index * barWidth
    const y = height - 4 - h
    svg += `<rect x="${x}" y="${y}" width="${barWidth - 1}" height="${h}" fill="#7c5cff" rx="1" />`
  })
  svg += `</svg>`
  const latest = recent[recent.length - 1]
  return `
    <div class="speed-graph-wrap">
      ${svg}
      <div class="speed-graph-meta">
        <span>Şu anki: ${fmtSpeed(latest.speed || 0)}</span>
        <span>Maks: ${fmtSpeed(maxSpeed)}</span>
        <span>Örnek: ${recent.length}</span>
      </div>
    </div>`
}

function showDetails(item) {
  if (!item) return
  detailId = item.id
  const scanDetail = item.scan
    ? `${scanLabel(item)}${item.scan.detail && item.scan.state !== 'clean' ? ' — ' + item.scan.detail : ''}`
    : 'Bu dosya riskli uzantıda olmadığı için taranmadı.'
  const hashText = item.sha256 || (item.hashState === 'pending' ? 'Hesaplanıyor…' : 'Henüz hesaplanmadı')
  const verify = item.verify
  const verifyClass = verify ? (verify.ok ? 'ok' : 'fail') : ''
  const verifyText = verify ? verify.detail : ''
  const mirrorButtons = (item.mirrors || []).map((m, i) =>
    `<button class="btn" data-mirror="${i}" title="${esc(m)}">${i + 1}. Ayna</button>`).join('')

  $('#detailBody').innerHTML = `
    <h3>${esc(item.filename)}</h3>
    <dl class="kv">
      <dt>Durum</dt><dd>${esc(stateLabel(item))}</dd>
      <dt>Kategori</dt><dd>${esc(categoryLabel(item))}</dd>
      <dt>Adres</dt><dd>${esc(item.url || '—')}</dd>
      <dt>Boyut</dt><dd>${esc(fmtBytes(item.total || item.received))}</dd>
      <dt>İndirme biçimi</dt><dd>${item.mode === 'segmented' ? (item.stream ? 'Tek akış (FTP)' : 'Parçalı (HTTP Range)') : 'Normal'}</dd>
      <dt>Aktarım</dt><dd>${item.transport === 'tcp' ? 'TCP (düz HTTP)' : item.transport === 'ftp' ? 'FTP / FTPS' : 'Chromium ağ katmanı'}</dd>
      <dt>Kayıt yolu</dt><dd>${esc(item.path || '—')}</dd>
      <dt>Bitiş</dt><dd>${item.endedAt ? esc(new Date(item.endedAt).toLocaleString('tr-TR')) : '—'}</dd>
      <dt>Zamanlama</dt><dd>${item.scheduled ? new Date(item.scheduleAt || 0).toLocaleString('tr-TR') : 'Zamanlanmamış'}</dd>
      <dt>Yeniden deneme</dt><dd>${item.retryAttempts || 0} deneme${item.nextRetryAt ? ` • sonraki: ${new Date(item.nextRetryAt).toLocaleString('tr-TR')}` : ''}</dd>
      <dt>Tarama</dt><dd>${esc(scanDetail)}</dd>
    </dl>
    <div>
      <div class="detail-label">SHA-256</div>
      <div class="mono" id="hashText">${esc(hashText)}</div>
      <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
        <button class="btn" data-copy-hash ${item.sha256 ? '' : 'disabled'}>${ICONS.copy} Kopyala</button>
        <button class="btn" data-rescan ${item.path ? '' : 'disabled'}>${ICONS.shield} Yeniden tara</button>
      </div>
    </div>
    <div>
      <div class="detail-label">Beklenen SHA-256 ile doğrula</div>
      <div class="verify-row">
        <input class="input" id="verifyInput" placeholder="64 karakterlik SHA-256 özeti" autocomplete="off" spellcheck="false" value="${esc(verify && verify.expected ? verify.expected : '')}" />
        <button class="btn primary" data-verify>Doğrula</button>
      </div>
      <div class="verify-result ${verifyClass}" id="verifyResult">${esc(verifyText)}</div>
    </div>
    <div>
      <div class="detail-label">Hız grafiği</div>
      ${renderSpeedGraph(item)}
    </div>
    ${item.mirrors && item.mirrors.length
      ? `<div>
        <div class="detail-label">Aynalı sunucular</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">${mirrorButtons}</div>
      </div>`
      : ''
    }
    <div>
      <div class="detail-label">Dosya işlemleri</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn" data-show>${ICONS.folder} Klasörde göster</button>
        ${item.state === 'completed' || item.state === 'interrupted'
          ? `<button class="btn" data-schedule>${ICONS.schedule || ICONS.download} ${item.scheduled ? 'Zamanlamayı kaldır' : 'Zamanla'}</button>`
          : ''
        }
      </div>
    </div>`

  const dialog = $('#detail')
  if (!dialog.open) dialog.showModal()
}

async function refreshDetails() {
  if (!detailId) return
  const item = detailItem()
  if (!item) {
    const dialog = $('#detail')
    if (dialog.open) dialog.close()
    detailId = null
    return
  }
  const dialog = $('#detail')
  if (!dialog.open) return
  if (dialog.contains(document.activeElement) && document.activeElement.id === 'verifyInput') return
  showDetails(item)
}

$('#list').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]')
  if (!button) return
  const { action, id } = button.dataset
  if (action === 'details') {
    showDetails(items.find((item) => item.id === Number(id)))
    return
  }
  if (action === 'auto-retry') {
    items = await api.downloads.action('auto-retry', Number(id))
    render()
    refreshDetails()
    return
  }
  items = await api.downloads.action(action, Number(id))
  render()
  if (action === 'scan') refreshDetails()
})

$('#folderBtn').addEventListener('click', () => api.downloads.action('folder'))
$('#clearBtn').addEventListener('click', async () => {
  items = await api.downloads.action('clear')
  render()
})

$('#q').addEventListener('input', (event) => {
  query = String(event.target.value || '').trim().toLocaleLowerCase('tr-TR')
  render()
})

$('#filters').addEventListener('click', (event) => {
  const button = event.target.closest('[data-filter]')
  if (!button) return
  filter = button.dataset.filter
  for (const item of $('#filters').querySelectorAll('[data-filter]')) {
    item.classList.toggle('on', item === button)
  }
  render()
})

$('#category-filters').addEventListener('click', (event) => {
  const button = event.target.closest('[data-category]')
  if (!button) return
  categoryFilter = button.dataset.category
  for (const item of $('#category-filters').querySelectorAll('[data-category]')) {
    item.classList.toggle('on', item === button)
  }
  render()
})

$('#detailClose').addEventListener('click', () => {
  $('#detail').close()
  detailId = null
})

$('#detail').addEventListener('click', (event) => {
  if (event.target === $('#detail')) {
    $('#detail').close()
    detailId = null
  }
})

$('#detail').addEventListener('close', () => {
  detailId = null
})

$('#detailBody').addEventListener('click', async (event) => {
  const item = detailItem()
  if (!item) return

  if (event.target.closest('[data-copy-hash]')) {
    const button = event.target.closest('[data-copy-hash]')
    const ok = item.sha256 ? await copyText(item.sha256) : false
    button.textContent = ok ? 'Kopyalandı' : 'Kopyalanamadı'
    setTimeout(() => { button.innerHTML = `${ICONS.copy} Kopyala` }, 1600)
    return
  }

  if (event.target.closest('[data-rescan]')) {
    items = await api.downloads.action('scan', item.id)
    render()
    const updated = detailItem()
    if (updated) showDetails(updated)
    return
  }

  if (event.target.closest('[data-show]')) {
    await api.downloads.action('show', item.id)
    return
  }

  const verifyButton = event.target.closest('[data-verify]')
  if (verifyButton) {
    const input = $('#verifyInput')
    const value = input ? input.value : ''
    items = await api.downloads.action('verify', item.id, value)
    render()
    const updated = detailItem()
    if (updated && updated.verify) {
      const result = $('#verifyResult')
      result.textContent = updated.verify.detail || ''
      result.className = `verify-result ${updated.verify.ok ? 'ok' : 'fail'}`
    }
    return
  }

  const scheduleButton = event.target.closest('[data-schedule]')
  if (scheduleButton) {
    const now = Date.now()
    const defaultAt = now + 3600000 // 1 saat sonra
    const at = prompt('Zamanlayın (YYYY-AA-GG TT:DD veya boş bırak = 1 saat sonra):', new Date(defaultAt).toISOString().slice(0, 16))
    if (at !== null) {
      const scheduledAt = at ? new Date(at).getTime() : defaultAt
      if (!isNaN(scheduledAt)) {
        items = await api.downloads.action('schedule', Number(item.id), scheduledAt)
        render()
        const updated = detailItem()
        if (updated) showDetails(updated)
      }
    }
    return
  }

  const mirrorButton = event.target.closest('[data-mirror]')
  if (mirrorButton) {
    const index = Number(mirrorButton.dataset.mirror)
    const mirrors = item.mirrors || []
    if (mirrors[index]) {
      await api.downloads.action('retry', Number(item.id), index)
      render()
    }
    return
  }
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
  refreshDetails()
})

load()
setInterval(() => {
  if (items.some((item) => item.state === 'progressing' || item.state === 'probing')) render()
}, 1000)