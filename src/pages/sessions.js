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
  $('#top h1').textContent = tr('sessions', 'Oturumlar')
  $('#pageTitle').textContent = tr('sessions.title', 'Oturumlar')
  $('#pageDesc').textContent = tr('sessions.desc', '')
}

$('#top').innerHTML = topbar(tr('sessions', 'Oturumlar'))
setHeadings()

const statusEl = $('#status')
const listEl = $('#list')
const nameInput = $('#sessionName')
const exportText = $('#exportText')
const importText = $('#importText')
const localFileInput = $('#localFileInput')

let sessions = []
let statusTimer = null

function showStatus(message, kind = '') {
  statusEl.textContent = message
  statusEl.className = kind ? `notice ${kind}` : 'notice'
  statusEl.hidden = !message
  clearTimeout(statusTimer)
  if (message) statusTimer = setTimeout(() => { statusEl.hidden = true }, 6000)
}

function sessionCall(name, ...args) {
  if (!api.sessions || typeof api.sessions[name] !== 'function') {
    throw new Error('Oturum API\'si kullanılamıyor')
  }
  return api.sessions[name](...args)
}

function rowFor(session) {
  const count = Number(session.count) || 0
  const updated = session.updatedAt ? dayLabel(session.updatedAt) : '—'
  const workspace = session.workspace
    ? '<span class="badge-state done">Çalışma alanı</span>'
    : ''
  return `<div class="row" data-id="${esc(session.id)}">
    <div class="row-icon">${ICONS.archive || ICONS.folder}</div>
    <div class="row-main" data-no-i18n>
      <div class="row-title">${esc(session.name || 'Adsız oturum')} ${workspace}</div>
      <div class="row-sub">${count} sekme · ${esc(updated)}</div>
    </div>
    <div class="row-actions">
      <button class="btn" type="button" data-action="open">Aç</button>
      <button class="btn" type="button" data-action="rename">Yeniden adlandır</button>
      <button class="btn" type="button" data-action="export">JSON dışa aktar</button>
      <button class="btn danger" type="button" data-action="remove">Kaldır</button>
    </div>
  </div>`
}

function render() {
  listEl.innerHTML = sessions.length
    ? sessions.map(rowFor).join('')
    : emptyState('archive', 'Kayıtlı oturum yok', 'Açık pencereleri kaydederek ilk oturumunuzu oluşturun.')
  applyI18n()
}

async function refresh() {
  try {
    sessions = (await sessionCall('list')) || []
    render()
  } catch (err) {
    showStatus('Oturumlar okunamadı: ' + err.message, 'fail')
  }
}

$('#refreshBtn').addEventListener('click', () => refresh())

$('#saveBtn').addEventListener('click', async () => {
  const button = $('#saveBtn')
  button.disabled = true
  try {
    await sessionCall('save', nameInput.value.trim())
    nameInput.value = ''
    await refresh()
    showStatus('Oturum kaydedildi', 'done')
  } catch (err) {
    showStatus('Oturum kaydedilemedi: ' + err.message, 'fail')
  } finally {
    button.disabled = false
  }
})

nameInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') $('#saveBtn').click()
})

listEl.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]')
  if (!button || button.disabled) return
  const row = button.closest('.row')
  const id = row && row.dataset.id
  if (!id) return
  const session = sessions.find((item) => item.id === id)
  const action = button.dataset.action

  if (action === 'open') {
    try {
      await sessionCall('open', id)
      showStatus('Oturum mevcut pencereye uygulandı', 'done')
    } catch (err) {
      showStatus('Oturum açılamadı: ' + err.message, 'fail')
    }
    return
  }

  if (action === 'rename') {
    const next = window.prompt('Yeni oturum adı', (session && session.name) || '')
    if (next == null) return
    const name = next.trim()
    if (!name) return
    try {
      await sessionCall('rename', id, name)
      await refresh()
      showStatus('Oturum yeniden adlandırıldı', 'done')
    } catch (err) {
      showStatus('Oturum yeniden adlandırılamadı: ' + err.message, 'fail')
    }
    return
  }

  if (action === 'export') {
    try {
      const result = await sessionCall('export', id)
      if (!result || result.ok === false || result.error) {
        showStatus('Dışa aktarma başarısız: ' + ((result && result.error) || 'bilinmeyen hata'), 'fail')
        return
      }
      exportText.value = typeof result.text === 'string' ? result.text : ''
      exportText.scrollTop = 0
      showStatus('Oturum JSON olarak dışa aktarıldı', 'done')
    } catch (err) {
      showStatus('Dışa aktarma başarısız: ' + err.message, 'fail')
    }
    return
  }

  if (action !== 'remove') return

  if (button.dataset.armed !== '1') {
    button.dataset.armed = '1'
    button.dataset.label = button.textContent
    button.textContent = 'Emin misiniz?'
    setTimeout(() => {
      if (button.dataset.armed === '1') {
        button.dataset.armed = '0'
        button.textContent = button.dataset.label || 'Kaldır'
      }
    }, 4000)
    return
  }

  button.disabled = true
  try {
    await sessionCall('remove', id)
    await refresh()
    showStatus('Oturum kaldırıldı', 'done')
  } catch (err) {
    showStatus('Oturum kaldırılamadı: ' + err.message, 'fail')
    button.dataset.armed = '0'
    button.textContent = button.dataset.label || 'Kaldır'
    button.disabled = false
  }
})

$('#copyExportBtn').addEventListener('click', async () => {
  if (!exportText.value) {
    showStatus('Kopyalanacak JSON yok', 'warn')
    return
  }
  const ok = await copyText(exportText.value)
  showStatus(ok ? 'JSON panoya kopyalandı' : 'Panoya kopyalanamadı', ok ? 'done' : 'fail')
})

async function importSessionJSON(text, sourceLabel) {
  const value = String(text || '').trim()
  if (!value) {
    showStatus('İçe aktarılacak JSON boş', 'warn')
    return
  }
  try {
    const result = await sessionCall('import', value)
    if (!result || result.ok === false || result.error) {
      showStatus('İçe aktarma başarısız: ' + ((result && result.error) || 'bilinmeyen hata'), 'fail')
      return
    }
    await refresh()
    showStatus(`${sourceLabel} içe aktarıldı`, 'done')
  } catch (err) {
    showStatus('İçe aktarma başarısız: ' + err.message, 'fail')
  }
}

$('#importTextBtn').addEventListener('click', () => importSessionJSON(importText.value, 'JSON metni'))

/* api.pickPath() bir dosya yolu döndürür. Metni okuyan bir köprü varsa kullanılır;
 * yoksa kullanıcıdan JSON metnini yapıştırması istenir (yerel dosya seçici de sunulur). */
async function readPickedText(filePath) {
  const fileApi = api.file || {}
  for (const name of ['readText', 'read', 'readFile']) {
    if (typeof fileApi[name] !== 'function') continue
    try {
      const value = await fileApi[name](filePath)
      if (typeof value === 'string') return value
      if (value && typeof value.text === 'string') return value.text
      if (value && typeof value.content === 'string') return value.content
    } catch { /* Diğer okuyucuyu dene */ }
  }
  return null
}

$('#importFileBtn').addEventListener('click', async () => {
  if (typeof api.pickPath !== 'function') {
    showStatus('Dosya seçici kullanılamıyor', 'fail')
    return
  }
  try {
    const picked = await api.pickPath()
    if (!picked) return
    const text = await readPickedText(picked)
    if (text == null) {
      showStatus('Dosya seçildi: ' + picked + ' — içerik okunamadı; JSON metnini aşağıya yapıştırın.', 'warn')
      importText.focus()
      return
    }
    importText.value = text
    await importSessionJSON(text, 'Oturum dosyası')
  } catch (err) {
    showStatus('Dosya okunamadı: ' + err.message, 'fail')
  }
})

$('#importLocalBtn').addEventListener('click', () => localFileInput.click())

localFileInput.addEventListener('change', async () => {
  const file = localFileInput.files && localFileInput.files[0]
  if (!file) return
  try {
    const text = await file.text()
    importText.value = text
    await importSessionJSON(text, 'Oturum dosyası')
  } catch (err) {
    showStatus('Dosya okunamadı: ' + err.message, 'fail')
  } finally {
    localFileInput.value = ''
  }
})

async function init() {
  let lang = 'tr'
  try {
    const settings = await api.settings.get()
    if (settings && settings.language) lang = settings.language
  } catch { /* Varsayılan dil Türkçe */ }
  if (i18n.apply) i18n.apply(document, lang)
  setHeadings()
  await refresh()
}

init()
