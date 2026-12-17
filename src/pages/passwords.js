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
  $('#top h1').textContent = tr('passwords', 'Şifreler')
  $('#pageTitle').textContent = tr('passwords.title', 'Şifreler')
  $('#pageDesc').textContent = tr('passwords.desc', '')
}

$('#top').innerHTML = topbar(tr('passwords', 'Şifreler'))
setHeadings()

const statusEl = $('#status')
const availabilityEl = $('#availabilityNotice')
const listEl = $('#list')
const originInput = $('#originInput')
const usernameInput = $('#usernameInput')
const passwordInput = $('#passwordInput')
const saveBtn = $('#saveBtn')
const cancelEditBtn = $('#cancelEditBtn')
const formTitle = $('#formTitle')
const revealCard = $('#revealCard')
const revealValue = $('#revealValue')
const clearBtn = $('#clearBtn')
const genLength = $('#genLength')
const genLengthValue = $('#genLengthValue')
const genOutput = $('#genOutput')
const genStrengthBar = $('#genStrengthBar')
const genStrengthText = $('#genStrengthText')
const formStrengthBar = $('#formStrengthBar')
const formStrengthText = $('#formStrengthText')
const breachBtn = $('#breachBtn')
const breachNotice = $('#breachNotice')

let entries = []
let editingId = null
let available = false
let statusTimer = null
let formStrengthTimer = null
let formStrengthToken = 0
let generateTimer = null
let generateToken = 0
const breachResults = new Map()

function showStatus(message, kind = '') {
  statusEl.textContent = message
  statusEl.className = kind ? `notice ${kind}` : 'notice'
  statusEl.hidden = !message
  clearTimeout(statusTimer)
  if (message) statusTimer = setTimeout(() => { statusEl.hidden = true }, 6000)
}

function passwordCall(name, ...args) {
  if (!api.passwords || typeof api.passwords[name] !== 'function') {
    throw new Error('Şifre API\'si kullanılamıyor')
  }
  return api.passwords[name](...args)
}

function paintStrength(bar, label, strength) {
  if (!bar || !label) return
  const result = strength && typeof strength === 'object' ? strength : null
  if (!result || !result.length) {
    bar.dataset.score = '0'
    bar.style.width = '0'
    label.textContent = '—'
    return
  }
  const score = Math.max(0, Math.min(4, Number(result.score) || 0))
  const widths = [8, 28, 50, 75, 100]
  bar.dataset.score = String(score)
  bar.style.width = `${widths[score]}%`
  label.textContent = result.bits
    ? `${result.label} · ~${result.bits} bit`
    : result.label
}

function scheduleFormStrength() {
  clearTimeout(formStrengthTimer)
  if (!passwordInput.value) {
    formStrengthToken += 1
    paintStrength(formStrengthBar, formStrengthText, null)
    return
  }
  formStrengthTimer = setTimeout(async () => {
    const token = ++formStrengthToken
    try {
      const result = await passwordCall('strength', passwordInput.value)
      if (token !== formStrengthToken) return
      paintStrength(formStrengthBar, formStrengthText, result)
    } catch {
      if (token === formStrengthToken) paintStrength(formStrengthBar, formStrengthText, null)
    }
  }, 140)
}

function generatorOptions() {
  return {
    length: Number(genLength.value),
    lower: $('#genLower').checked,
    upper: $('#genUpper').checked,
    digits: $('#genDigits').checked,
    symbols: $('#genSymbols').checked,
    avoidAmbiguous: $('#genAvoid').checked
  }
}

async function generatePasswordNow() {
  const token = ++generateToken
  try {
    const result = await passwordCall('generate', generatorOptions())
    if (token !== generateToken) return
    if (!result || !result.ok || typeof result.password !== 'string') {
      showStatus('Parola üretilemedi: ' + ((result && result.error) || 'bilinmeyen hata'), 'fail')
      return
    }
    genOutput.value = result.password
    const strength = await passwordCall('strength', result.password)
    if (token !== generateToken) return
    paintStrength(genStrengthBar, genStrengthText, strength)
  } catch (err) {
    showStatus('Parola üretilemedi: ' + err.message, 'fail')
  }
}

function scheduleGenerate() {
  clearTimeout(generateTimer)
  generateTimer = setTimeout(generatePasswordNow, 130)
}

function showBreachNotice(message, kind = '') {
  breachNotice.textContent = message
  breachNotice.className = kind ? `notice ${kind}` : 'notice'
  breachNotice.hidden = !message
}

function resetBreachNotice() {
  showBreachNotice('')
}

function breachMessage(count, note) {
  if (count > 0) {
    return `Bu parola bilinen sızıntılarda ${count.toLocaleString('tr-TR')} kez görüldü. Parolayı değiştirin. ${note}`
  }
  return `Bu parola bilinen sızıntılarda bulunamadı. ${note}`
}


function hideReveal() {
  revealValue.textContent = ''
  revealCard.hidden = true
}

function resetForm() {
  editingId = null
  originInput.value = ''
  usernameInput.value = ''
  passwordInput.value = ''
  formTitle.textContent = 'Şifre ekle'
  saveBtn.textContent = 'Kaydet'
  cancelEditBtn.hidden = true
  clearTimeout(formStrengthTimer)
  formStrengthToken += 1
  paintStrength(formStrengthBar, formStrengthText, null)
  resetBreachNotice()
}

function rowFor(entry) {
  const uses = Number(entry.uses) || 0
  const updated = entry.updated ? dayLabel(entry.updated) : '—'
  const breach = breachResults.get(entry.id)
  const badge = breach
    ? `<span class="badge-state ${breach.count > 0 ? 'fail' : 'done'}" title="Have I Been Pwned denetimi">${breach.count > 0
      ? `${breach.count.toLocaleString('tr-TR')} sızıntı`
      : 'Temiz'}</span>`
    : ''
  return `<div class="row" data-id="${esc(entry.id)}">
    <div class="row-icon">${ICONS.globe}</div>
    <div class="row-main" data-no-i18n>
      <div class="row-title">${esc(entry.origin || '—')}</div>
      <div class="row-sub">${esc(entry.username || '—')} · ${uses} kullanım · ${esc(updated)} ${badge}</div>
    </div>
    <div class="row-actions">
      <button class="btn" type="button" data-action="reveal">Göster</button>
      <button class="btn" type="button" data-action="breach">Sızıntı</button>
      <button class="btn" type="button" data-action="edit">Düzenle</button>
      <button class="btn danger" type="button" data-action="remove">Kaldır</button>
    </div>
  </div>`
}

function render() {
  listEl.innerHTML = entries.length
    ? entries.map(rowFor).join('')
    : emptyState('shield', 'Kayıtlı şifre yok', 'Bir site için kullanıcı adı ve şifre kaydedin.')
  applyI18n()
}

async function refresh() {
  try {
    entries = (await passwordCall('list')) || []
    render()
  } catch (err) {
    showStatus('Şifreler okunamadı: ' + err.message, 'fail')
  }
}

saveBtn.addEventListener('click', async () => {
  if (!available) {
    showStatus('Şifre deposu kullanılamıyor', 'fail')
    return
  }
  const origin = originInput.value.trim()
  const username = usernameInput.value.trim()
  const password = passwordInput.value
  if (!origin || (!password && !editingId)) {
    showStatus('Site adresi ve şifre gerekli', 'warn')
    return
  }
  saveBtn.disabled = true
  try {
    let finalPassword = password
    if (editingId && !password) {
      /* Düzenlemede şifre boş bırakıldıysa mevcut değeri koruyoruz; ekrana göstermiyoruz. */
      const current = await passwordCall('reveal', editingId)
      if (!current || typeof current.password !== 'string') throw new Error('Mevcut şifre okunamadı')
      finalPassword = current.password
    }
    const result = await passwordCall('save', { origin, username, password: finalPassword })
    if (!result || result.ok === false || result.error) {
      showStatus('Şifre kaydedilemedi: ' + ((result && result.error) || 'bilinmeyen hata'), 'fail')
      return
    }
    passwordInput.value = ''
    resetForm()
    hideReveal()
    await refresh()
    showStatus('Şifre kaydedildi', 'done')
  } catch (err) {
    showStatus('Şifre kaydedilemedi: ' + err.message, 'fail')
  } finally {
    saveBtn.disabled = false
  }
})

passwordInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') saveBtn.click()
})

passwordInput.addEventListener('input', scheduleFormStrength)

genLength.addEventListener('input', () => {
  genLengthValue.textContent = genLength.value
  scheduleGenerate()
})

for (const id of ['genLower', 'genUpper', 'genDigits', 'genSymbols', 'genAvoid']) {
  $('#' + id).addEventListener('change', scheduleGenerate)
}

$('#genBtn').addEventListener('click', generatePasswordNow)

$('#genCopy').addEventListener('click', async () => {
  if (!genOutput.value) return
  const copied = await copyText(genOutput.value)
  showStatus(copied ? 'Parola panoya kopyalandı' : 'Parola kopyalanamadı', copied ? 'done' : 'fail')
})

$('#genUse').addEventListener('click', async () => {
  if (!genOutput.value) await generatePasswordNow()
  if (!genOutput.value) return
  passwordInput.value = genOutput.value
  scheduleFormStrength()
  passwordInput.focus()
  passwordInput.select()
  showStatus('Parola forma aktarıldı', 'done')
})

async function checkFormBreach() {
  let payload = null
  if (passwordInput.value) payload = { password: passwordInput.value }
  else if (editingId) payload = { id: editingId }
  if (!payload) {
    showBreachNotice('Denetlemek için bir parola yazın veya kayıtlı bir parolayı düzenleyin.', 'warn')
    return
  }
  const original = breachBtn.textContent
  breachBtn.disabled = true
  breachBtn.textContent = 'Denetleniyor…'
  try {
    const result = await passwordCall('checkBreach', payload)
    if (!result || !result.ok) {
      showBreachNotice('Sızıntı denetimi yapılamadı: ' + ((result && result.error) || 'bilinmeyen hata'), 'warn')
      return
    }
    if (payload.id) {
      breachResults.set(payload.id, result)
      render()
    }
    showBreachNotice(
      breachMessage(result.count, 'Yalnızca SHA-1 özetinin ilk 5 karakteri gönderildi.'),
      result.count > 0 ? 'fail' : 'done'
    )
  } catch (err) {
    showBreachNotice('Sızıntı denetimi yapılamadı: ' + err.message, 'warn')
  } finally {
    breachBtn.disabled = false
    breachBtn.textContent = original
  }
}

breachBtn.addEventListener('click', checkFormBreach)

cancelEditBtn.addEventListener('click', () => {
  resetForm()
  hideReveal()
})

$('#hideBtn').addEventListener('click', hideReveal)

listEl.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]')
  if (!button || button.disabled) return
  const row = button.closest('.row')
  const id = row && row.dataset.id
  if (!id) return
  const entry = entries.find((item) => item.id === id)
  const action = button.dataset.action

  if (action === 'reveal') {
    hideReveal()
    try {
      const result = await passwordCall('reveal', id)
      if (!result || typeof result.password !== 'string') {
        showStatus('Şifre bulunamadı', 'warn')
        return
      }
      revealValue.textContent = result.password
      revealCard.hidden = false
    } catch (err) {
      showStatus('Şifre gösterilemedi: ' + err.message, 'fail')
    }
    return
  }

  if (action === 'breach') {
    button.disabled = true
    const original = button.textContent
    button.textContent = 'Denetleniyor…'
    try {
      const result = await passwordCall('checkBreach', { id })
      if (!result || !result.ok) {
        showStatus('Sızıntı denetimi yapılamadı: ' + ((result && result.error) || 'bilinmeyen hata'), 'warn')
        button.disabled = false
        button.textContent = original
        return
      }
      breachResults.set(id, result)
      render()
      const label = (entry && entry.origin) || 'Kayıt'
      if (result.count > 0) {
        showStatus(
          `${label}: bilinen sızıntılarda ${result.count.toLocaleString('tr-TR')} kez görüldü; parolayı değiştirin`,
          'fail'
        )
      } else {
        showStatus(`${label}: bilinen sızıntılarda bulunamadı`, 'done')
      }
    } catch (err) {
      showStatus('Sızıntı denetimi yapılamadı: ' + err.message, 'warn')
      button.disabled = false
      button.textContent = original
    }
    return
  }

  if (action === 'edit') {
    editingId = id
    originInput.value = (entry && entry.origin) || ''
    usernameInput.value = (entry && entry.username) || ''
    passwordInput.value = ''
    formTitle.textContent = 'Şifreyi düzenle'
    saveBtn.textContent = 'Değişiklikleri kaydet'
    cancelEditBtn.hidden = false
    scheduleFormStrength()
    resetBreachNotice()
    originInput.focus()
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
    await passwordCall('remove', id)
    if (editingId === id) resetForm()
    hideReveal()
    await refresh()
    showStatus('Şifre kaldırıldı', 'done')
  } catch (err) {
    showStatus('Şifre kaldırılamadı: ' + err.message, 'fail')
    button.dataset.armed = '0'
    button.textContent = button.dataset.label || 'Kaldır'
    button.disabled = false
  }
})

clearBtn.addEventListener('click', async () => {
  if (clearBtn.dataset.armed !== '1') {
    clearBtn.dataset.armed = '1'
    clearBtn.dataset.label = clearBtn.textContent
    clearBtn.textContent = 'Emin misiniz?'
    setTimeout(() => {
      if (clearBtn.dataset.armed === '1') {
        clearBtn.dataset.armed = '0'
        clearBtn.textContent = clearBtn.dataset.label || 'Tümünü temizle'
      }
    }, 4000)
    return
  }
  clearBtn.disabled = true
  try {
    await passwordCall('clear')
    resetForm()
    hideReveal()
    await refresh()
    showStatus('Tüm şifreler temizlendi', 'done')
  } catch (err) {
    showStatus('Şifreler temizlenemedi: ' + err.message, 'fail')
  } finally {
    clearBtn.dataset.armed = '0'
    clearBtn.textContent = clearBtn.dataset.label || 'Tümünü temizle'
    clearBtn.disabled = false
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

  try {
    available = !!(await passwordCall('available'))
  } catch {
    available = false
  }
  availabilityEl.hidden = available
  ;[originInput, usernameInput, passwordInput, saveBtn, clearBtn].forEach((el) => { el.disabled = !available })
  genLengthValue.textContent = genLength.value
  await generatePasswordNow()
  await refresh()
}

init()
