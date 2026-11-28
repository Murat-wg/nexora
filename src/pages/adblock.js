'use strict'

$('#top').innerHTML = topbar('Reklam engelleyici', '<span class="badge-state" id="topState">Yükleniyor…</span>')

const statusEl = $('#status')
const testResultEl = $('#testResult')
const enableSwitch = $('#enableSwitch')
const statusTimers = new WeakMap()

let state = {
  enabled: false,
  blocked: 0,
  requests: 0,
  allowed: [],
  filters: [],
  rules: 0,
  elementRules: 0
}
let busy = false

async function call(method, ...args) {
  if (!api.adblock || typeof api.adblock[method] !== 'function') {
    throw new Error("Reklam engelleyici API'si kullanılamıyor")
  }
  return api.adblock[method](...args)
}

function showStatus(message, kind = '', element = statusEl) {
  element.textContent = message
  element.className = message ? (kind ? `notice ${kind}` : 'notice') : 'notice'
  element.hidden = !message
  const previous = statusTimers.get(element)
  if (previous) clearTimeout(previous)
  if (message && element === statusEl) {
    statusTimers.set(element, setTimeout(() => { element.hidden = true }, 5000))
  }
}

function applyStatus(next) {
  const value = next || {}
  state = {
    enabled: !!value.enabled,
    blocked: Number(value.blocked) || 0,
    requests: Number(value.requests) || 0,
    rules: Number(value.rules) || 0,
    elementRules: Number(value.elementRules) || 0,
    allowed: Array.isArray(value.allowed) ? value.allowed : [],
    filters: Array.isArray(value.filters) ? value.filters : []
  }

  enableSwitch.classList.toggle('on', state.enabled)
  enableSwitch.setAttribute('aria-checked', String(state.enabled))
  $('#toggleLabel').textContent = state.enabled ? 'Açık' : 'Kapalı'

  const topState = $('#topState')
  topState.textContent = state.enabled ? 'Etkin' : 'Devre dışı'
  topState.className = `badge-state ${state.enabled ? 'done' : ''}`

  $('#blockedStat').textContent = state.blocked.toLocaleString('tr-TR')
  $('#requestsStat').textContent = state.requests.toLocaleString('tr-TR')
  $('#rulesStat').textContent = state.rules.toLocaleString('tr-TR')
  $('#elementRulesStat').textContent = state.elementRules.toLocaleString('tr-TR')

  renderAllowed()
  renderFilters()
}

function normalizeDomain(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/^[^/]*@/, '')
    .replace(/^www\./, '')
    .split(/[/?#\\]/)[0]
    .replace(/:\d+$/, '')
    .replace(/\.$/, '')
}

function filterInfo(rule) {
  const value = String(rule || '')
  if (value.startsWith('@@')) return { icon: ICONS.shield, label: 'İstisna kuralı' }
  if (value.includes('##') || value.includes('#@#')) return { icon: ICONS.file, label: 'Element kuralı' }
  if (value.startsWith('||')) return { icon: ICONS.globe, label: 'Domain kuralı' }
  return { icon: ICONS.file, label: 'Filtre kuralı' }
}

function renderAllowed() {
  const list = $('#allowList')
  if (!state.allowed.length) {
    list.innerHTML = emptyState('globe', 'İzin verilen domain yok', 'İstisna tanımak için bir domain ekleyin.')
    return
  }
  list.innerHTML = state.allowed.map((domain) => `
    <div class="row">
      <div class="row-icon">${ICONS.globe}</div>
      <div class="row-main">
        <div class="row-title rule">${esc(domain)}</div>
        <div class="row-sub">Bu domain için engelleme yapılmaz</div>
      </div>
      <div class="row-actions">
        <button class="iconbtn" type="button" data-action="remove-allow" data-value="${esc(domain)}" title="Domaini kaldır">${ICONS.trash}</button>
      </div>
    </div>
  `).join('')
}

function renderFilters() {
  const list = $('#filterList')
  if (!state.filters.length) {
    list.innerHTML = emptyState('shield', 'Özel filtre yok', 'Örneklerdeki biçimde bir kural ekleyin.')
    return
  }
  list.innerHTML = state.filters.map((rule) => {
    const info = filterInfo(rule)
    return `
      <div class="row">
        <div class="row-icon">${info.icon}</div>
        <div class="row-main">
          <div class="row-title rule">${esc(rule)}</div>
          <div class="row-sub">${esc(info.label)}</div>
        </div>
        <div class="row-actions">
          <button class="iconbtn" type="button" data-action="remove-filter" data-value="${esc(rule)}" title="Filtreyi kaldır">${ICONS.trash}</button>
        </div>
      </div>
    `
  }).join('')
}

async function runTest(event) {
  event.preventDefault()
  const input = $('#testInput')
  const url = input.value.trim()
  if (!url) {
    showStatus('Test etmek için bir adres girin.', 'warn', testResultEl)
    input.focus()
    return
  }
  try {
    const result = (await call('test', url)) || {}
    const blocked = !!result.blocked
    const reason = String(result.reason || (blocked ? 'Bir kural ile eşleşti.' : 'Eşleşen bir kural yok.'))
    testResultEl.innerHTML = `
      <span class="badge-state ${blocked ? 'done' : ''}">${blocked ? 'Engellendi' : 'İzin verildi'}</span>
      <span>${esc(reason)}</span>
      <span class="test-url">${esc(result.url || url)}</span>
    `
    testResultEl.className = `notice ${blocked ? 'done' : ''}`
    testResultEl.hidden = false
  } catch (err) {
    showStatus('Test başarısız: ' + err.message, 'fail', testResultEl)
  }
}

enableSwitch.addEventListener('click', async () => {
  if (busy) return
  busy = true
  try {
    const next = !state.enabled
    applyStatus(await call('setEnabled', next))
    showStatus(next ? 'Reklam engelleyici açıldı.' : 'Reklam engelleyici kapatıldı.', 'done')
  } catch (err) {
    applyStatus(state)
    showStatus('Durum değiştirilemedi: ' + err.message, 'fail')
  } finally {
    busy = false
  }
})

$('#testForm').addEventListener('submit', runTest)

$('#allowForm').addEventListener('submit', async (event) => {
  event.preventDefault()
  const input = $('#allowInput')
  const domain = normalizeDomain(input.value)
  if (!domain) {
    showStatus('Geçerli bir domain girin.', 'warn')
    input.focus()
    return
  }
  try {
    applyStatus(await call('addAllow', domain))
    input.value = ''
    showStatus(`${domain} izin listesine eklendi.`, 'done')
  } catch (err) {
    showStatus('Domain eklenemedi: ' + err.message, 'fail')
  }
})

$('#filterForm').addEventListener('submit', async (event) => {
  event.preventDefault()
  const input = $('#filterInput')
  const rule = input.value.trim()
  if (!rule) {
    showStatus('Geçerli bir filtre kuralı girin.', 'warn')
    input.focus()
    return
  }
  try {
    applyStatus(await call('addFilter', rule))
    input.value = ''
    showStatus('Filtre eklendi.', 'done')
  } catch (err) {
    showStatus('Filtre eklenemedi: ' + err.message, 'fail')
  }
})

function wireRemove(listSelector, action, method, label) {
  $(listSelector).addEventListener('click', async (event) => {
    const button = event.target.closest(`[data-action="${action}"]`)
    if (!button) return
    const value = button.dataset.value
    try {
      applyStatus(await call(method, value))
      showStatus(`${label} kaldırıldı: ${value}`)
    } catch (err) {
      showStatus('Kaldırılamadı: ' + err.message, 'fail')
    }
  })
}

wireRemove('#allowList', 'remove-allow', 'removeAllow', 'Domain')
wireRemove('#filterList', 'remove-filter', 'removeFilter', 'Filtre')

$('#resetBtn').addEventListener('click', async (event) => {
  const button = event.currentTarget
  if (button.dataset.armed !== '1') {
    button.dataset.armed = '1'
    button.textContent = 'Emin misiniz?'
    setTimeout(() => {
      if (button.dataset.armed === '1') {
        button.dataset.armed = '0'
        button.textContent = 'İstatistikleri sıfırla'
      }
    }, 4000)
    return
  }
  button.dataset.armed = '0'
  button.textContent = 'İstatistikleri sıfırla'
  try {
    applyStatus(await call('resetStats'))
    showStatus('İstatistikler sıfırlandı.', 'done')
  } catch (err) {
    showStatus('İstatistikler sıfırlanamadı: ' + err.message, 'fail')
  }
})

if (typeof api.onAdblock === 'function') {
  api.onAdblock((next) => applyStatus(next))
}

async function init() {
  try {
    applyStatus(await call('status'))
  } catch (err) {
    showStatus('Reklam engelleyici okunamadı: ' + err.message, 'fail')
  }
}

init()
