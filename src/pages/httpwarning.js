'use strict'

const params = new URLSearchParams(location.search)
const targetUrl = params.get('url') || ''
const warnedHost = params.get('host') || ''

$('#icon').innerHTML = ICONS.shield
$('#url').textContent = targetUrl || 'Bilinmeyen adres'
$('#code').textContent = warnedHost
  ? `Alan adı: ${warnedHost}`
  : 'HTTPS kullanılamadı'

if (!targetUrl) {
  $('#proceed').hidden = true
  $('#proceedAlways').hidden = true
}

$('#back').addEventListener('click', () => {
  if (history.length > 1) history.back()
  else location.href = 'nexora://newtab'
})

/* Yanlışlıkla tek tıkla şifresiz bağlantıya geçilmesini önlemek için
   her iki eylem de iki adımlı onay ister. */
const armed = { days: false, always: false }
const timers = { days: null, always: null }

async function proceed(ttlDays, key, button, resetLabel) {
  if (!targetUrl) return
  const notice = $('#notice')
  if (!armed[key]) {
    armed[key] = true
    button.textContent = key === 'days' ? 'Emin misiniz? HTTP ile aç' : 'Emin misiniz? Her zaman HTTP'
    clearTimeout(timers[key])
    timers[key] = setTimeout(() => {
      armed[key] = false
      if (button && button.isConnected) button.textContent = resetLabel
    }, 5000)
    return
  }
  clearTimeout(timers[key])
  armed[key] = false
  button.disabled = true
  try {
    const ok = await api.httpsFirst.continue(targetUrl, ttlDays)
    if (!ok) {
      notice.textContent = 'HTTP kararı uygulanamadı. Sayfayı yenileyip tekrar deneyin.'
      notice.hidden = false
      button.disabled = false
      button.textContent = resetLabel
    }
  } catch (err) {
    notice.textContent = 'Devam edilemedi: ' + (err && err.message ? err.message : 'bilinmeyen hata')
    notice.hidden = false
    button.disabled = false
    button.textContent = resetLabel
  }
}

$('#proceed').addEventListener('click', () => {
  proceed(7, 'days', $('#proceed'), '7 gün boyunca HTTP ile aç')
})

$('#proceedAlways').addEventListener('click', () => {
  proceed(0, 'always', $('#proceedAlways'), 'Her zaman HTTP ile aç')
})

if (warnedHost) {
  document.title = `Güvenli bağlantı kurulamadı — ${warnedHost}`
}
