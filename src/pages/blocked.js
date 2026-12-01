'use strict'

const params = new URLSearchParams(location.search)
const targetUrl = params.get('url') || ''
const blockedHost = params.get('host') || ''
const reason = params.get('reason') || 'safe-browsing'

const REASONS = {
  'safe-browsing': 'Bu adres zararlı yazılım veya kimlik avı tehdidi listesinde.',
  malware: 'Bu adres zararlı yazılım dağıttığı için işaretlenmiş.',
  phishing: 'Bu adres kullanıcı bilgilerini çalmaya çalışan bir site olarak işaretlenmiş.'
}

$('#icon').innerHTML = ICONS.shield
$('#title').textContent = 'Güvenli olmayan site engellendi'
$('#detail').textContent = (REASONS[reason] || REASONS['safe-browsing']) +
  ' Devam etmek cihazınızı ve kişisel bilgilerinizi riske atabilir.'
$('#url').textContent = targetUrl || 'Bilinmeyen adres'
$('#code').textContent = blockedHost
  ? `Engellenen alan adı: ${blockedHost}`
  : 'Engellenen adres'

if (!targetUrl) {
  $('#proceed').hidden = true
}

$('#back').addEventListener('click', () => {
  if (history.length > 1) history.back()
  else location.href = 'nexora://newtab'
})

$('#home').addEventListener('click', () => {
  location.href = 'nexora://newtab'
})

let proceedArmed = false
let proceedTimer = null

$('#proceed').addEventListener('click', async () => {
  if (!targetUrl) return
  const button = $('#proceed')
  const notice = $('#notice')
  /* Yanlışlıkla tek tıkla riskli siteye geçilmesini önlemek için iki adım. */
  if (!proceedArmed) {
    proceedArmed = true
    button.textContent = 'Emin misiniz? Yine de aç'
    clearTimeout(proceedTimer)
    proceedTimer = setTimeout(() => {
      proceedArmed = false
      if (button) button.textContent = 'Yine de aç'
    }, 5000)
    return
  }
  clearTimeout(proceedTimer)
  button.disabled = true
  try {
    const ok = await api.safeBrowsing.continue(targetUrl)
    if (!ok) {
      notice.textContent = 'Bu adres için devam kararı uygulanamadı. Sayfayı yenileyip tekrar deneyin.'
      notice.hidden = false
      button.disabled = false
      proceedArmed = false
      button.textContent = 'Yine de aç'
    }
  } catch (err) {
    notice.textContent = 'Devam edilemedi: ' + (err && err.message ? err.message : 'bilinmeyen hata')
    notice.hidden = false
    button.disabled = false
    proceedArmed = false
    button.textContent = 'Yine de aç'
  }
})

if (blockedHost) {
  document.title = `Site engellendi — ${blockedHost}`
}
