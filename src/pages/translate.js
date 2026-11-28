'use strict'

const i18n = window.NexoraI18n || {
  t: (_key, fallback) => fallback || '',
  apply: () => {},
  language: () => 'tr'
}

function tr(key, fallback) {
  return i18n.t(key, fallback)
}

function applyI18n() {
  if (i18n.apply) i18n.apply(document)
}

function setHeadings() {
  $('#top h1').textContent = tr('translate', 'Çevir')
  $('#pageTitle').textContent = tr('translate.title', 'Çeviri')
  $('#pageDesc').textContent = tr('translate.desc', '')
}

$('#top').innerHTML = topbar(tr('translate', 'Çevir'))
setHeadings()

const statusEl = $('#status')
const settingsNotice = $('#settingsNotice')
const sourceEl = $('#sourceText')
const resultEl = $('#resultText')
const targetSelect = $('#targetLang')
const detectBtn = $('#detectBtn')
const translateBtn = $('#translateBtn')
const endpointInput = $('#endpointInput')
const modelInput = $('#modelInput')
const keyInput = $('#keyInput')

const FALLBACK_LANGUAGES = [
  { code: 'tr', name: 'Türkçe' },
  { code: 'en', name: 'English' }
]

let languages = []
let statusTimer = null
let settingsTimer = null

function showStatus(message, kind = '') {
  statusEl.textContent = message
  statusEl.className = kind ? `notice ${kind}` : 'notice'
  statusEl.hidden = !message
  clearTimeout(statusTimer)
  if (message) statusTimer = setTimeout(() => { statusEl.hidden = true }, 6000)
}

function showSettingsStatus(message, kind = '') {
  settingsNotice.textContent = message
  settingsNotice.className = kind ? `notice ${kind}` : 'notice'
  settingsNotice.hidden = !message
  clearTimeout(settingsTimer)
  if (message) settingsTimer = setTimeout(() => { settingsNotice.hidden = true }, 6000)
}

function translateCall(name, ...args) {
  if (!api.translate || typeof api.translate[name] !== 'function') {
    throw new Error('Çeviri API\'si kullanılamıyor')
  }
  return api.translate[name](...args)
}

function renderLanguages() {
  const current = targetSelect.value || 'en'
  targetSelect.innerHTML = languages.map((lang) => {
    return `<option value="${esc(lang.code)}">${esc(lang.name || lang.code)}</option>`
  }).join('')
  if ([...targetSelect.options].some((option) => option.value === current)) targetSelect.value = current
  applyI18n()
}

detectBtn.addEventListener('click', async () => {
  const text = sourceEl.value.trim()
  if (!text) {
    showStatus('Önce çevrilecek metni yazın', 'warn')
    return
  }
  try {
    const detected = await translateCall('detect', text)
    if ([...targetSelect.options].some((option) => option.value === detected)) targetSelect.value = detected
    showStatus('Algılanan dil: ' + detected, 'done')
  } catch (err) {
    showStatus('Dil algılanamadı: ' + err.message, 'fail')
  }
})

translateBtn.addEventListener('click', async () => {
  const text = sourceEl.value.trim()
  if (!text) {
    showStatus('Önce çevrilecek metni yazın', 'warn')
    return
  }
  const target = targetSelect.value
  if (!target) {
    showStatus('Hedef dil seçin', 'warn')
    return
  }
  translateBtn.disabled = true
  translateBtn.textContent = 'Çevriliyor…'
  try {
    const result = await translateCall('translate', text, target)
    if (!result || result.ok === false || result.error) {
      showStatus('Çeviri başarısız: ' + ((result && result.error) || 'bilinmeyen hata'), 'fail')
      return
    }
    resultEl.value = typeof result.text === 'string' ? result.text : ''
    showStatus('Çeviri tamamlandı' + (result.provider ? ' · ' + result.provider : ''), 'done')
  } catch (err) {
    showStatus('Çeviri başarısız: ' + err.message, 'fail')
  } finally {
    translateBtn.disabled = false
    translateBtn.textContent = 'Çevir'
    applyI18n()
  }
})

$('#copyResultBtn').addEventListener('click', async () => {
  if (!resultEl.value) {
    showStatus('Kopyalanacak sonuç yok', 'warn')
    return
  }
  const ok = await copyText(resultEl.value)
  showStatus(ok ? 'Sonuç panoya kopyalandı' : 'Panoya kopyalanamadı', ok ? 'done' : 'fail')
})

$('#saveSettingsBtn').addEventListener('click', async () => {
  const endpoint = endpointInput.value.trim()
  const model = modelInput.value.trim()
  /* Anahtar yalnızca ayar olarak kaydedilir; konsola veya duruma yazılmaz. */
  const key = keyInput.value.trim()
  if (endpoint && !/^https:\/\//i.test(endpoint)) {
    showSettingsStatus('Uç nokta yalnızca https:// ile başlayabilir veya boş bırakılabilir.', 'fail')
    return
  }
  try {
    await api.settings.set('translationEndpoint', endpoint)
    await api.settings.set('translationModel', model)
    await api.settings.set('translationKey', key)
    keyInput.value = ''
    showSettingsStatus('Çeviri ayarları kaydedildi' + (endpoint ? '' : ' · yerel çeviri kullanılacak'), 'done')
  } catch (err) {
    showSettingsStatus('Ayarlar kaydedilemedi: ' + err.message, 'fail')
  }
})

async function init() {
  let lang = 'tr'
  try {
    const settings = await api.settings.get()
    if (settings && settings.language) lang = settings.language
    endpointInput.value = settings.translationEndpoint || ''
    modelInput.value = settings.translationModel || ''
    keyInput.value = settings.translationKey || ''
  } catch { /* Ayarlar okunamazsa varsayılanlar kullanılır */ }
  if (i18n.apply) i18n.apply(document, lang)
  setHeadings()

  try {
    languages = (await translateCall('languages')) || []
  } catch {
    languages = FALLBACK_LANGUAGES.slice()
  }
  if (!languages.length) languages = FALLBACK_LANGUAGES.slice()
  renderLanguages()
}

init()
