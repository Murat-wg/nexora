'use strict'

const i18n = window.NexoraI18n || { t: (_k, f) => f, apply: () => {} }
const t = (key, fallback) => i18n.t(key, fallback)

$('#top').innerHTML = topbar(t('diagnostics', 'Tanılama'))

const statusNotice = $('#statusNotice')
const statusTimers = new WeakMap()

let status = null
let logs = []
let reports = []

function showNotice(message, kind = '') {
  statusNotice.textContent = message
  statusNotice.className = message && kind ? `notice ${kind}` : 'notice'
  statusNotice.hidden = !message
  const prev = statusTimers.get(statusNotice)
  if (prev) clearTimeout(prev)
  if (message) statusTimers.set(statusNotice, setTimeout(() => { statusNotice.hidden = true }, 5000))
}

function apiTelemetry() {
  return api && api.telemetry ? api.telemetry : null
}

async function call(method, ...args) {
  const tel = apiTelemetry()
  if (!tel || typeof tel[method] !== 'function') {
    throw new Error("Telemetri API'si bu sürümde kullanılamıyor")
  }
  return tel[method](...args)
}

function fmtTime(ts) {
  if (!ts) return '—'
  try {
    const d = new Date(ts)
    if (Number.isNaN(d.getTime())) return String(ts)
    return d.toLocaleString('tr-TR')
  } catch {
    return String(ts)
  }
}

function levelInfo(level) {
  const value = String(level == null ? '' : level).toLowerCase()
  if (value === 'error') return { label: 'Hata', cls: 'fail' }
  if (value === 'warn' || value === 'warning') return { label: 'Uyarı', cls: 'warn' }
  return { label: 'Bilgi', cls: '' }
}

function safeMeta(meta) {
  if (meta == null) return '—'
  try {
    const text = typeof meta === 'string' ? meta : JSON.stringify(meta)
    return text.length > 300 ? text.slice(0, 300) + '…' : text
  } catch {
    return '[meta]'
  }
}

function renderStatus() {
  const grid = $('#statusGrid')
  const badge = $('#statusBadge')
  if (!status) {
    badge.innerHTML = ''
    grid.innerHTML = '<dt>Durum</dt><dd>Yükleniyor…</dd>'
    return
  }

  const enabled = !!status.enabled
  const valid = !!status.endpointValid
  const stateLabel = enabled ? (valid ? 'Etkin' : 'Etkin (uç nokta geçersiz)') : 'Kapalı'
  const stateCls = enabled ? (valid ? 'done' : 'warn') : ''
  badge.innerHTML = `<span class="badge-state ${stateCls}">${esc(stateLabel)}</span>`

  const rows = [
    ['Destekleniyor', status.supported ? 'Evet' : 'Hayır'],
    ['Telemetri etkin', enabled ? 'Evet' : 'Hayır'],
    ['Uç nokta yapılandırılmış', status.endpointHas ? 'Evet' : 'Hayır'],
    ['Uç nokta geçerli', valid ? 'Evet' : 'Hayır'],
    ['Telemetri kimliği', status.telemetryId || '—'],
    ['Günlük dosyası', status.logPath || '—'],
    ['Rapor dizini', status.crashDir || '—'],
    ['Bekleyen kuyruk', String(status.pending == null ? 0 : status.pending)],
    ['Rapor sayısı', String(status.reports == null ? 0 : status.reports)],
    ['Gönderilen', String(status.sent == null ? 0 : status.sent)],
    ['Son hata', status.lastError ? String(status.lastError) : '—']
  ]

  grid.innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd class="mono">${esc(v)}</dd>`).join('')
}

function renderLogs() {
  const body = $('#logBody')
  const count = $('#logCount')
  count.textContent = logs.length ? `${logs.length} kayıt` : 'Kayıt yok'

  if (!logs.length) {
    body.innerHTML = `<tr><td colspan="4">${emptyState('file', 'Günlük yok', 'Yerel günlükler burada görünecek.')}</td></tr>`
    return
  }

  body.innerHTML = logs.slice().reverse().map((log) => {
    const level = levelInfo(log.level)
    const message = log.message == null || log.message === '' ? '—' : String(log.message)
    const meta = safeMeta(log.meta)
    return `<tr>
      <td class="num">${esc(fmtTime(log.ts))}</td>
      <td><span class="badge-state ${level.cls}">${esc(level.label)}</span></td>
      <td class="log-message" title="${esc(message)}">${esc(message)}</td>
      <td class="log-meta" title="${esc(meta)}">${esc(meta)}</td>
    </tr>`
  }).join('')
}

function renderReports() {
  const list = $('#reportList')
  const count = $('#reportCount')
  count.textContent = reports.length ? `${reports.length} rapor` : 'Rapor yok'

  if (!reports.length) {
    list.innerHTML = emptyState('shield', 'Çökme raporu yok', 'Opt-in telemetri etkinken oluşan çökme raporları burada listelenir.')
    return
  }

  list.innerHTML = reports.map((report) => {
    const name = report.name || 'rapor'
    const kind = report.kind || 'unknown'
    const when = fmtTime(report.ts || report.mtime)
    const size = fmtBytes(report.size || 0)
    const version = report.appVersion ? ` • v${report.appVersion}` : ''
    return `<div class="row report-row">
      <div class="row-icon">${ICONS.alert}</div>
      <div class="row-main">
        <div class="row-title">${esc(kind)}</div>
        <div class="row-sub">${esc(name)} • ${esc(when)} • ${esc(size)}${esc(version)}</div>
      </div>
      <div class="row-meta"><span class="badge-state fail">Rapor</span></div>
    </div>`
  }).join('')
}

async function refresh() {
  try {
    const [nextStatus, nextLogs, nextReports] = await Promise.all([
      call('status'),
      call('logs', 200),
      call('reports')
    ])
    status = nextStatus || null
    logs = Array.isArray(nextLogs) ? nextLogs : []
    reports = Array.isArray(nextReports) ? nextReports : []
    renderStatus()
    renderLogs()
    renderReports()
  } catch (err) {
    showNotice('Tanılama verileri alınamadı: ' + err.message, 'fail')
    renderStatus()
    renderLogs()
    renderReports()
  }
}

async function handleAction(action, button) {
  if (button) button.disabled = true
  try {
    if (action === 'send') {
      const result = await call('send')
      const sent = result && typeof result.sent === 'number' ? result.sent : 0
      const pending = result && typeof result.pending === 'number' ? result.pending : 0
      const ok = !result || result.ok !== false
      showNotice(ok ? `Kuyruk gönderildi. Gönderilen: ${sent}, bekleyen: ${pending}.` : `Kuyruk gönderilemedi. Bekleyen: ${pending}.`, ok ? 'done' : 'warn')
    } else if (action === 'clearLogs') {
      await call('clearLogs')
      showNotice('Yerel günlükler temizlendi.', 'done')
    } else if (action === 'clearReports') {
      await call('clearReports')
      showNotice('Çökme raporları temizlendi.', 'done')
    }
  } catch (err) {
    showNotice('İşlem başarısız: ' + err.message, 'fail')
  } finally {
    if (button) button.disabled = false
    await refresh()
  }
}

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action]')
  if (!button) return
  const action = button.dataset.action
  if (!action) return
  handleAction(action, button)
})

if (typeof api.onSettingsChanged === 'function') {
  api.onSettingsChanged(() => {
    refresh()
  })
}

if (i18n.apply) i18n.apply(document)
refresh()
