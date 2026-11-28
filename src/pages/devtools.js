'use strict'

$('#top').innerHTML = topbar('Geliştirici araçları')

const statusEl = $('#status')
const statusTimers = new WeakMap()
const logBody = $('#logBody')
const levelFilter = $('#levelFilter')

const LEVELS = {
  error: { label: 'Hata', cls: 'fail' },
  warning: { label: 'Uyarı', cls: 'warn' },
  info: { label: 'Bilgi', cls: '' }
}

let logs = []
let filter = 'all'
let gpuInfo = null

function showStatus(message, kind = '') {
  statusEl.textContent = message
  statusEl.className = message && kind ? `notice ${kind}` : 'notice'
  statusEl.hidden = !message
  const previous = statusTimers.get(statusEl)
  if (previous) clearTimeout(previous)
  if (message) statusTimers.set(statusEl, setTimeout(() => { statusEl.hidden = true }, 5000))
}

function call(method, ...args) {
  if (!api.devtools || typeof api.devtools[method] !== 'function') {
    throw new Error("Geliştirici araçları API'si bu sürümde kullanılamıyor")
  }
  return api.devtools[method](...args)
}

function levelOf(level) {
  const value = String(level == null ? '' : level).toLowerCase()
  if (value === 'error' || value === 'hata' || value === 'severe') return 'error'
  if (value === 'warn' || value === 'warning' || value === 'uyarı') return 'warning'
  return 'info'
}

function renderLogs() {
  const visible = logs.filter((log) => filter === 'all' || levelOf(log.level) === filter)
  logBody.innerHTML = visible.length
    ? visible.map((log) => {
      const level = LEVELS[levelOf(log.level)]
      const message = log.message == null || log.message === '' ? '—' : String(log.message)
      const url = log.url || ''
      return `<tr>
        <td class="num">${esc(timeStr(log.ts))}</td>
        <td><span class="badge-state ${level.cls}">${esc(level.label)}</span></td>
        <td class="log-message" title="${esc(message)}">${esc(message)}</td>
        <td class="log-source" title="${esc(url)}">${esc(prettyURL(url) || '—')}</td>
      </tr>`
    }).join('')
    : `<tr><td colspan="4">${emptyState('file', 'Konsol logu yok', 'Yeni bir konsol mesajı geldiğinde burada görünür.')}</td></tr>`

  $('#logCount').textContent = visible.length === logs.length
    ? `${logs.length} log`
    : `${visible.length} / ${logs.length} log gösteriliyor`
}

function renderGpu() {
  const box = $('#gpuResult')
  if (!gpuInfo) {
    box.hidden = true
    box.innerHTML = ''
    return
  }
  const badge = (label, enabled) => `<span class="badge-state ${enabled ? 'done' : 'fail'}">${esc(label)}: ${enabled ? 'Açık' : 'Kapalı'}</span>`
  box.innerHTML = `
    <div class="gpu-badges">
      ${badge('WebGPU', gpuInfo.webgpu)}
      ${badge('WebGL', gpuInfo.webgl)}
      ${badge('WebGL 2', gpuInfo.webgl2)}
    </div>
    <div class="gpu-renderer"><span class="muted">Render edici</span> ${esc(gpuInfo.renderer || 'Bilinmiyor')}</div>
  `
  box.hidden = false
}

$('#openDevtoolsBtn').addEventListener('click', async () => {
  try {
    const ok = await call('open')
    showStatus(ok ? 'DevTools açıldı.' : 'DevTools açılamadı.', ok ? 'done' : 'warn')
  } catch (err) {
    showStatus('DevTools açılamadı: ' + err.message, 'fail')
  }
})

$('#clearCacheBtn').addEventListener('click', async (event) => {
  const button = event.currentTarget
  button.disabled = true
  try {
    const result = await call('clearCache')
    if (result && result.ok) {
      const cleared = Array.isArray(result.cleared) ? result.cleared : []
      showStatus(cleared.length ? `Önbellek temizlendi: ${cleared.join(', ')}` : 'Önbellek temizlendi.', 'done')
    } else {
      showStatus('Önbellek temizlenemedi.', 'warn')
    }
  } catch (err) {
    showStatus('Önbellek temizlenemedi: ' + err.message, 'fail')
  } finally {
    button.disabled = false
  }
})

$('#gpuBtn').addEventListener('click', async (event) => {
  const button = event.currentTarget
  button.disabled = true
  try {
    gpuInfo = (await call('gpu')) || null
    renderGpu()
    showStatus('GPU durumu güncellendi.', 'done')
  } catch (err) {
    showStatus('GPU durumu alınamadı: ' + err.message, 'fail')
  } finally {
    button.disabled = false
  }
})

$('#clearLogsBtn').addEventListener('click', async () => {
  try {
    const ok = await call('clear')
    if (ok) {
      logs = []
      renderLogs()
      showStatus('Konsol logları temizlendi.', 'done')
    } else {
      showStatus('Konsol logları temizlenemedi.', 'warn')
    }
  } catch (err) {
    showStatus('Konsol logları temizlenemedi: ' + err.message, 'fail')
  }
})

levelFilter.addEventListener('click', (event) => {
  const button = event.target.closest('[data-level]')
  if (!button) return
  filter = button.dataset.level
  $$('[data-level]', levelFilter).forEach((item) => item.classList.toggle('on', item === button))
  renderLogs()
})

async function init() {
  renderLogs()
  try {
    const items = await call('logs')
    logs = Array.isArray(items) ? items : []
    renderLogs()
  } catch (err) {
    showStatus('Konsol logları alınamadı: ' + err.message, 'fail')
  }

  if (typeof api.onLogs === 'function') {
    api.onLogs((entry) => {
      const incoming = Array.isArray(entry) ? entry : [entry]
      if (!incoming.length) return
      logs.push(...incoming)
      if (logs.length > 500) logs = logs.slice(-500)
      renderLogs()
    })
  }
}

init()
