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
  subscriptions: [],
  subscriptionRules: 0,
  rules: 0,
  elementRules: 0
}
let busy = false
let subscriptionBusy = false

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
    filters: Array.isArray(value.filters) ? value.filters : [],
    subscriptions: Array.isArray(value.subscriptions) ? value.subscriptions : [],
    subscriptionRules: Number(value.subscriptionRules) || 0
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
  renderSubscriptions()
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

function showSubscriptionNotice(message, kind = '') {
  const element = $('#subscriptionNotice')
  element.textContent = message
  element.className = message ? (kind ? `notice ${kind}` : 'notice') : 'notice'
  element.hidden = !message
}

function subscriptionHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return String(url || '')
  }
}

function renderSubscriptions() {
  const list = $('#subscriptionList')
  if (!state.subscriptions.length) {
    list.innerHTML = emptyState('shield', 'Abonelik yok', 'Bir filtre listesi adresi ekleyerek başlayın.')
    return
  }
  list.innerHTML = state.subscriptions.map((sub) => {
    const updated = Number(sub.updated) > 0 ? dayLabel(Number(sub.updated)) : 'Henüz indirilmedi'
    const count = Number(sub.ruleCount) || 0
    const enabled = sub.enabled !== false
    return `
      <div class="row" data-id="${esc(sub.id)}">
        <div class="row-icon">${ICONS.shield}</div>
        <div class="row-main">
          <div class="row-title">${esc(sub.title || subscriptionHost(sub.url))}</div>
          <div class="row-sub">${esc(subscriptionHost(sub.url))} · ${count.toLocaleString('tr-TR')} kural · ${esc(updated)}${enabled ? '' : ' · kapalı'}</div>
        </div>
        <div class="row-actions">
          <button class="${enabled ? 'switch on' : 'switch'}" type="button" role="switch" aria-checked="${enabled}" data-action="toggle-subscription" title="${enabled ? 'Aboneliği kapat' : 'Aboneliği aç'}"></button>
          <button class="btn" type="button" data-action="refresh-subscription">Yenile</button>
          <button class="iconbtn" type="button" data-action="remove-subscription" title="Aboneliği kaldır">${ICONS.trash}</button>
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

$('#subscriptionForm').addEventListener('submit', async (event) => {
  event.preventDefault()
  if (subscriptionBusy) return
  const urlInput = $('#subscriptionInput')
  const titleInput = $('#subscriptionTitle')
  const url = urlInput.value.trim()
  if (!url) {
    showSubscriptionNotice('Abonelik adresi girin.', 'warn')
    urlInput.focus()
    return
  }
  const button = $('#subscriptionAddBtn')
  subscriptionBusy = true
  button.disabled = true
  const original = button.textContent
  button.textContent = 'İndiriliyor…'
  try {
    const added = await call('addSubscription', url, titleInput.value.trim())
    if (!added || !added.ok) {
      if (added && added.status) applyStatus(added.status)
      showSubscriptionNotice((added && added.error) || 'Abonelik eklenemedi.', 'fail')
      return
    }
    applyStatus(added.status)
    const refreshed = await call('refreshSubscription', added.id)
    applyStatus((refreshed && refreshed.status) || added.status)
    if (refreshed && refreshed.ok) {
      const entry = (state.subscriptions || []).find((sub) => sub.id === added.id)
      const count = entry ? Number(entry.ruleCount) || 0 : 0
      showSubscriptionNotice(`Abonelik eklendi: ${count.toLocaleString('tr-TR')} kural indirildi.`, 'done')
      urlInput.value = ''
      titleInput.value = ''
    } else {
      showSubscriptionNotice(
        'Abonelik eklendi ancak liste indirilemedi: ' + ((refreshed && refreshed.error) || 'bilinmeyen hata'),
        'warn'
      )
    }
  } catch (err) {
    showSubscriptionNotice('Abonelik eklenemedi: ' + err.message, 'fail')
  } finally {
    subscriptionBusy = false
    button.disabled = false
    button.textContent = original
  }
})

$('#subscriptionList').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]')
  if (!button || subscriptionBusy) return
  const row = button.closest('[data-id]')
  const id = row && row.dataset.id
  if (!id) return
  const entry = (state.subscriptions || []).find((sub) => sub.id === id)
  const action = button.dataset.action

  if (action === 'toggle-subscription') {
    subscriptionBusy = true
    button.disabled = true
    try {
      const next = !(entry && entry.enabled !== false)
      const result = await call('setSubscriptionEnabled', id, next)
      if (result && result.status) applyStatus(result.status)
      showSubscriptionNotice(next ? 'Abonelik açıldı.' : 'Abonelik kapatıldı; kuralları uygulanmıyor.', 'done')
    } catch (err) {
      showSubscriptionNotice('Abonelik durumu değiştirilemedi: ' + err.message, 'fail')
    } finally {
      subscriptionBusy = false
    }
    return
  }

  if (action === 'refresh-subscription') {
    subscriptionBusy = true
    button.disabled = true
    const original = button.textContent
    button.textContent = 'Yenileniyor…'
    try {
      const result = await call('refreshSubscription', id)
      if (result && result.status) applyStatus(result.status)
      if (result && result.ok) {
        const fresh = (state.subscriptions || []).find((sub) => sub.id === id)
        const count = fresh ? Number(fresh.ruleCount) || 0 : 0
        showSubscriptionNotice(`Abonelik yenilendi: ${count.toLocaleString('tr-TR')} kural.`, 'done')
      } else {
        showSubscriptionNotice('Abonelik yenilenemedi: ' + ((result && result.error) || 'bilinmeyen hata'), 'warn')
      }
    } catch (err) {
      showSubscriptionNotice('Abonelik yenilenemedi: ' + err.message, 'fail')
    } finally {
      subscriptionBusy = false
    }
    return
  }

  if (action !== 'remove-subscription') return
  if (button.dataset.armed !== '1') {
    button.dataset.armed = '1'
    button.title = 'Silmek için tekrar tıklayın'
    button.classList.add('danger')
    setTimeout(() => {
      if (button.dataset.armed === '1') {
        button.dataset.armed = '0'
        button.title = 'Aboneliği kaldır'
        button.classList.remove('danger')
      }
    }, 4000)
    return
  }

  subscriptionBusy = true
  button.disabled = true
  try {
    const result = await call('removeSubscription', id)
    if (result && result.status) applyStatus(result.status)
    if (result && result.ok) showSubscriptionNotice('Abonelik kaldırıldı.', 'done')
    else showSubscriptionNotice((result && result.error) || 'Abonelik kaldırılamadı.', 'fail')
  } catch (err) {
    showSubscriptionNotice('Abonelik kaldırılamadı: ' + err.message, 'fail')
  } finally {
    subscriptionBusy = false
  }
})

$('#refreshAllBtn').addEventListener('click', async (event) => {
  if (subscriptionBusy) return
  const button = event.currentTarget
  subscriptionBusy = true
  button.disabled = true
  const original = button.textContent
  button.textContent = 'Yenileniyor…'
  try {
    const result = await call('refreshSubscriptions')
    if (result && result.status) applyStatus(result.status)
    if (!result) {
      showSubscriptionNotice('Abonelikler yenilenemedi.', 'warn')
    } else if (result.failed) {
      showSubscriptionNotice(`${result.refreshed} abonelik yenilendi, ${result.failed} abonelik indirilemedi.`, 'warn')
    } else if (result.refreshed) {
      showSubscriptionNotice(`${result.refreshed} abonelik yenilendi.`, 'done')
    } else {
      showSubscriptionNotice('Etkin abonelik yok.', 'warn')
    }
  } catch (err) {
    showSubscriptionNotice('Abonelikler yenilenemedi: ' + err.message, 'fail')
  } finally {
    subscriptionBusy = false
    button.disabled = false
    button.textContent = original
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
