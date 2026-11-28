'use strict'

$('#top').innerHTML = topbar('AI Asistanı')

const statusEl = $('#status')
const statusTimers = new WeakMap()
const providerSeg = $('#providerSeg')
const endpointInput = $('#endpointInput')
const modelInput = $('#modelInput')
const keyInput = $('#keyInput')
const enableSwitch = $('#enableSwitch')
const messagesEl = $('#messages')
const promptInput = $('#promptInput')
const sendBtn = $('#sendBtn')
const usePageCheck = $('#usePageCheck')

let aiStatus = { enabled: false, provider: 'local', endpoint: '', model: '', hasKey: false, ready: false }
let pageInfo = null
let messages = []
let pendingKey = ''
let busy = false

function showStatus(message, kind = '') {
  statusEl.textContent = message
  statusEl.className = message && kind ? `notice ${kind}` : 'notice'
  statusEl.hidden = !message
  const previous = statusTimers.get(statusEl)
  if (previous) clearTimeout(previous)
  if (message) statusTimers.set(statusEl, setTimeout(() => { statusEl.hidden = true }, 5000))
}

function call(method, ...args) {
  if (!api.ai || typeof api.ai[method] !== 'function') {
    throw new Error("AI API'si bu sürümde kullanılamıyor")
  }
  return api.ai[method](...args)
}

function setInputValue(input, value) {
  if (document.activeElement !== input) input.value = value || ''
}

function renderSourceBadge(source) {
  const badge = $('#sourceBadge')
  if (!aiStatus.enabled) {
    badge.textContent = 'Kapalı'
    badge.className = 'badge-state'
    return
  }
  const local = source !== 'openai'
  badge.textContent = local ? 'Yerel' : 'OpenAI'
  badge.className = local ? 'badge-state done' : 'badge-state'
}

function renderPageInfo() {
  $('#pageTitle').textContent = pageInfo ? (pageInfo.title || 'Adsız sayfa') : 'Sayfa bağlamı yok'
  const url = pageInfo ? (pageInfo.url || '') : ''
  $('#pageUrl').textContent = url ? prettyURL(url) : ''
  $('#pageUrl').title = url
}

function renderProvider() {
  const state = aiStatus
  $$('[data-provider]', providerSeg).forEach((button) => {
    button.classList.toggle('on', button.dataset.provider === state.provider)
  })
  enableSwitch.classList.toggle('on', !!state.enabled)
  enableSwitch.setAttribute('aria-checked', state.enabled ? 'true' : 'false')
  $('#enabledLabel').textContent = state.enabled ? 'Açık' : 'Kapalı'

  setInputValue(endpointInput, state.endpoint)
  setInputValue(modelInput, state.model)
  keyInput.value = pendingKey
  keyInput.placeholder = state.hasKey ? 'Anahtar kayıtlı (değiştirmek için yazın)' : 'API anahtarı'

  const badge = $('#providerBadge')
  if (!state.enabled) {
    badge.textContent = 'Kapalı'
    badge.className = 'badge-state'
  } else if (state.ready) {
    badge.textContent = 'Hazır'
    badge.className = 'badge-state done'
  } else {
    badge.textContent = 'Ayar gerekli'
    badge.className = 'badge-state fail'
  }

  renderSourceBadge(state.provider)
  renderPageInfo()
}

function renderMessages() {
  if (!messages.length) {
    messagesEl.innerHTML = emptyState('file', 'Henüz mesaj yok', 'Bir soru sorun veya yukarıdaki hızlı işlemlerden birini kullanın.')
  } else {
    messagesEl.innerHTML = messages.map((item) => {
      const isUser = item.role === 'user'
      const label = isUser ? 'Siz' : item.source === 'openai' ? 'OpenAI' : 'Yerel analiz'
      const localBadge = !isUser && item.source !== 'openai' ? ' <span class="badge-state">Yerel analiz</span>' : ''
      const source = !isUser && item.page
        ? `<div class="bubble-source">${esc(item.page.title || prettyURL(item.page.url))}</div>`
        : ''
      return `<div class="bubble-row ${isUser ? 'user' : 'assistant'}">
        <div class="bubble">
          <div class="bubble-head">${esc(label)}${localBadge}</div>
          <div class="bubble-text">${esc(item.text)}</div>
          ${source}
        </div>
      </div>`
    }).join('')
  }
  messagesEl.scrollTop = messagesEl.scrollHeight
}

function appendMessage(role, text, meta = {}) {
  messages.push({ role, text, meta: {}, ...meta })
  renderMessages()
}

function setBusy(value) {
  busy = value
  sendBtn.disabled = value
  promptInput.disabled = value
  $$('[data-mode]').forEach((button) => { button.disabled = value })
}

async function saveConfig(patch, clearKey = false) {
  try {
    aiStatus = (await call('configure', patch)) || aiStatus
    if (clearKey) {
      pendingKey = ''
      keyInput.value = ''
    }
    renderProvider()
    showStatus('Ayarlar kaydedildi.', 'done')
  } catch (err) {
    showStatus('Ayarlar kaydedilemedi: ' + err.message, 'fail')
  }
}

async function ask(mode, question, usePage) {
  const text = String(question == null ? '' : question).trim()
  if (busy || !text) {
    if (!text) {
      showStatus('Lütfen bir soru yazın.', 'warn')
      promptInput.focus()
    }
    return
  }
  if (!aiStatus.enabled) {
    showStatus('AI asistanı kapalı. Sağlayıcı ayarlarından açın.', 'warn')
    return
  }

  promptInput.value = ''
  setBusy(true)
  appendMessage('user', text)
  try {
    const result = await call('ask', { question: text, mode, usePage: !!usePage })
    const answer = result && typeof result.answer === 'string' ? result.answer : 'Yanıt alınamadı.'
    const source = result && result.source === 'openai' ? 'openai' : 'local'
    const answerPage = result && result.page ? result.page : null
    if (answerPage) {
      pageInfo = answerPage
      renderPageInfo()
    }
    appendMessage('assistant', answer, { source, page: answerPage })
    renderSourceBadge(source)
    showStatus('')
  } catch (err) {
    showStatus('Soru gönderilemedi: ' + err.message, 'fail')
  } finally {
    setBusy(false)
    promptInput.focus()
  }
}

providerSeg.addEventListener('click', (event) => {
  const button = event.target.closest('[data-provider]')
  if (button) saveConfig({ provider: button.dataset.provider })
})

enableSwitch.addEventListener('click', () => {
  saveConfig({ enabled: !aiStatus.enabled })
})

keyInput.addEventListener('input', () => { pendingKey = keyInput.value })

$('#saveBtn').addEventListener('click', () => {
  const patch = {
    endpoint: endpointInput.value.trim(),
    model: modelInput.value.trim()
  }
  const key = pendingKey.trim()
  if (key) patch.key = key
  saveConfig(patch, true)
})

$$('[data-mode]').forEach((button) => {
  button.addEventListener('click', () => {
    const mode = button.dataset.mode
    usePageCheck.checked = true
    if (mode === 'summary' || mode === 'headings') {
      ask(mode, mode === 'summary' ? 'Sayfayı özetle' : 'Başlıkları çıkar', true)
      return
    }
    $('#chatHint').textContent = 'Sayfa bağlamı açık. Sorunuzu yazıp gönderin.'
    promptInput.focus()
  })
})

$('#askForm').addEventListener('submit', (event) => {
  event.preventDefault()
  ask('chat', promptInput.value, usePageCheck.checked)
})

$('#clearChatBtn').addEventListener('click', async () => {
  try {
    const ok = await call('clear')
    if (!ok) {
      showStatus('Sohbet temizlenemedi.', 'warn')
      return
    }
    messages = []
    renderMessages()
    showStatus('Sohbet temizlendi.', 'done')
  } catch (err) {
    showStatus('Sohbet temizlenemedi: ' + err.message, 'fail')
  }
})

async function init() {
  renderMessages()
  renderProvider()
  try {
    aiStatus = (await call('status')) || aiStatus
    renderProvider()
  } catch (err) {
    showStatus('AI durumu alınamadı: ' + err.message, 'fail')
  }
  try {
    pageInfo = await call('page')
  } catch {
    pageInfo = null
  }
  renderPageInfo()

  if (typeof api.onAI === 'function') {
    api.onAI((next) => {
      if (next && typeof next === 'object') {
        aiStatus = { ...aiStatus, ...next }
        renderProvider()
      }
    })
  }
}

init()
