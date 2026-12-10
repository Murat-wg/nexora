'use strict'

$('#top').innerHTML = topbar('Çoklu işlem ve güvenlik')

const statusEl = $('#status')
const statusTimers = new WeakMap()

const SECURITY_ITEMS = [
  { key: 'sandbox', label: 'Sandbox', desc: 'İşlemler işletim sistemi düzeyinde izole edilir.', expected: true },
  { key: 'contextIsolation', label: 'Context isolation', desc: 'Sayfa ve API bağlamları birbirinden ayrılır.', expected: true },
  { key: 'nodeIntegration', label: 'Node entegrasyonu', desc: 'Web içeriğinde Node.js erişimi kapalı olmalıdır.', expected: false },
  { key: 'webSecurity', label: 'Web security', desc: 'Siteler arası kaynak kısıtlamaları uygulanır.', expected: true },
  { key: 'siteIsolation', label: 'Site izolasyonu', desc: 'Farklı siteler ayrı süreçlerde çalışır.', expected: true },
  { key: 'safeBrowsing', label: 'Safe Browsing', desc: 'Zararlı ve kimlik avı alan adları yerel listeyle engellenir.', expected: true },
  { key: 'httpsUpgrade', label: 'HTTPS önceliği', desc: 'HTTP gezinmesi önce HTTPS ile denenir.', expected: true },
  { key: 'crashes', label: 'Çökme kurtarma', desc: 'Çöken sekme çökmebandına yönlendirilir ve yeniden yüklenebilir.', expected: true },
  { key: 'webgpu', label: 'WebGPU', desc: 'GPU erişimi kapalıyken saldırı yüzeyi azalır.', expected: false },
  { key: 'serviceWorkers', label: 'Service worker', desc: 'Arka plan servisleri kapalıyken izleme azalır.', expected: false },
  { key: 'hardwareAcceleration', label: 'Donanım hızlandırma', desc: 'Etkin durumdayken çizim performansı artar.', expected: true }
]

let snapshot = { processes: [], tabs: [], utility: [] }
let security = {}

async function call(method, ...args) {
  if (!api.processes || typeof api.processes[method] !== 'function') {
    throw new Error("Süreç API'si kullanılamıyor")
  }
  return api.processes[method](...args)
}

function showStatus(message, kind = '') {
  statusEl.textContent = message
  statusEl.className = message ? (kind ? `notice ${kind}` : 'notice') : 'notice'
  statusEl.hidden = !message
  const previous = statusTimers.get(statusEl)
  if (previous) clearTimeout(previous)
  if (message) statusTimers.set(statusEl, setTimeout(() => { statusEl.hidden = true }, 5000))
}

function stateBadge(value, expected) {
  if (value == null) return '<span class="badge-state">Bilinmiyor</span>'
  const on = !!value
  return `<span class="badge-state ${on === expected ? 'done' : 'fail'}">${on ? 'Açık' : 'Kapalı'}</span>`
}

function renderSecurity() {
  $('#securityGrid').innerHTML = SECURITY_ITEMS.map((item) => {
    const count = item.key === 'safeBrowsing' ? Number(security.safeBrowsingDomains) || 0 : item.key === 'crashes' ? Number(security.crashedTabs) || 0 : 0
    const desc = count ? `${item.desc} (${count})` : item.desc
    return `
    <div class="security-item">
      <div class="security-info">
        <div class="security-name">${esc(item.label)}</div>
        <div class="security-desc">${esc(desc)}</div>
      </div>
      <div class="security-control">
        ${stateBadge(security[item.key], item.expected)}
        <div class="security-expected">Beklenen: ${item.expected ? 'açık' : 'kapalı'}</div>
      </div>
    </div>
  `
  }).join('')
}

function pidText(pid) {
  return pid == null ? '—' : String(pid)
}

function cpuText(cpu) {
  const value = Number(cpu)
  return Number.isFinite(value) ? `${value.toFixed(1)}%` : '—'
}

function memoryText(memory) {
  return memory == null ? '—' : fmtBytes(memory)
}

function renderProcesses() {
  const body = $('#processBody')
  body.innerHTML = snapshot.processes.length
    ? snapshot.processes.map((item) => `
      <tr>
        <td><span class="badge-state type-badge">${esc(item.type || '—')}</span></td>
        <td class="num">${esc(pidText(item.pid))}</td>
        <td><span class="proc-name" title="${esc(item.name || '')}">${esc(item.name || '—')}</span></td>
        <td class="num">${esc(cpuText(item.cpu))}</td>
        <td class="num">${esc(memoryText(item.memory))}</td>
      </tr>
    `).join('')
    : `<tr><td colspan="5">${emptyState('settings', 'Süreç bulunamadı', 'Listelenecek bir süreç yok.')}</td></tr>`
  $('#processCount').textContent = `${snapshot.processes.length} süreç`
}

function renderTabs() {
  const list = $('#tabList')
  list.innerHTML = snapshot.tabs.length
    ? snapshot.tabs.map((tab) => {
      const favicon = faviconFor(tab.url)
      const icon = favicon ? `<img src="${esc(favicon)}" alt="" />` : ICONS.globe
      const incognito = tab.incognito ? ' <span class="badge-state">Gizli</span>' : ''
      const crashed = !!tab.crashed
      const sleeping = !!tab.sleeping && !crashed
      const subtitle = crashed
        ? `${esc(tab.title || 'Sekme')}${incognito}`
        : `${esc(tab.title || 'Adsız sekme')}${incognito}`
      const meta = crashed
        ? `Çöktü${tab.crashCount ? ` (${tab.crashCount} kez)` : ''} • PID ${esc(pidText(tab.pid))}`
        : sleeping
          ? 'Uyuyor • süreç kapalı'
          : `PID ${esc(pidText(tab.pid))}`
      return `
        <div class="row tab-row${crashed ? ' crashed' : ''}${sleeping ? ' sleeping' : ''}">
          <div class="row-icon">${icon}</div>
          <div class="row-main">
            <div class="row-title">${esc(subtitle)}${crashed ? ' <span class="badge-state fail">Çöktü</span>' : sleeping ? ' <span class="badge-state">Uyuyor</span>' : ''}</div>
            <div class="row-sub" title="${esc(tab.url || '')}">${esc(prettyURL(tab.url))}</div>
          </div>
          <div class="row-meta">${esc(meta)}</div>
          <div class="row-actions">
            <button class="btn mini" type="button" data-action="reload" data-id="${esc(tab.id)}" title="${crashed ? 'Sekmenin işlem sürecini yeniden başlat' : sleeping ? 'Sekmeyi uyandır ve yeniden yükle' : 'Sekme sürecini yeniden başlat'}">${crashed ? 'Yeniden yükle' : sleeping ? 'Uyandır' : 'Yeniden başlat'}</button>
          </div>
        </div>
      `
    }).join('')
    : emptyState('globe', 'Sekme süreci yok', 'Açık bir sekme bulunamadı.')
  const sleepingCount = snapshot.tabs.filter((tab) => tab.sleeping).length
  $('#tabCount').textContent = `${snapshot.tabs.length} sekme${sleepingCount ? ` · ${sleepingCount} uyuyor` : ''}`
}

function renderUtility() {
  const list = $('#utilityList')
  list.innerHTML = snapshot.utility.length
    ? snapshot.utility.map((item) => `
      <div class="row">
        <div class="row-icon">${ICONS.settings}</div>
        <div class="row-main">
          <div class="row-title">${esc(item.name || 'Yardımcı süreç')}</div>
        </div>
        <div class="row-meta">PID ${esc(pidText(item.pid))}</div>
      </div>
    `).join('')
    : emptyState('file', 'Yardımcı süreç yok', 'Şu anda yardımcı süreç çalışmıyor.')
  $('#utilityCount').textContent = `${snapshot.utility.length} yardımcı süreç`
}

function applyList(next) {
  const value = next || {}
  snapshot = {
    processes: Array.isArray(value.processes) ? value.processes : [],
    tabs: Array.isArray(value.tabs) ? value.tabs : [],
    utility: Array.isArray(value.utility) ? value.utility : []
  }
  renderProcesses()
  renderTabs()
  renderUtility()
}

async function refresh() {
  try {
    const [list, sec] = await Promise.all([call('list'), call('security')])
    applyList(list)
    security = sec || {}
    renderSecurity()
    showStatus('')
  } catch (err) {
    showStatus('Süreç bilgileri alınamadı: ' + err.message, 'fail')
  }
}

$('#refreshBtn').addEventListener('click', refresh)

$('#tabList').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action="reload"]')
  if (!button) return
  button.disabled = true
  try {
    const ok = await call('reloadTab', Number(button.dataset.id))
    showStatus(ok ? 'Sekme süreci yeniden başlatıldı.' : 'Sekme süreci yeniden başlatılamadı.', ok ? 'done' : 'warn')
    if (ok) await refresh()
  } catch (err) {
    showStatus('Sekme süreci yeniden başlatılamadı: ' + err.message, 'fail')
  } finally {
    button.disabled = false
  }
})

if (typeof api.onProcesses === 'function') {
  api.onProcesses((next) => applyList(next))
}

refresh()
