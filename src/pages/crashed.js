'use strict'

const params = new URLSearchParams(location.search)
const targetUrl = params.get('url') || ''
const reason = params.get('reason') || 'crashed'
const exitCode = Number(params.get('code') || 0)

const REASONS = {
  crashed: 'Bu sekmenin işlem süreci beklenmedik şekilde sona erdi.',
  oom: 'Sayfa çok fazla bellek kullandığı için işlem süreci işletim sistemi tarafından sonlandırıldı.',
  killed: 'İşlem süreci işletim sistemi veya bir güvenlik yazılımı tarafından sonlandırıldı.',
  'launch-failed': 'Sayfa için yeni bir işlem süreci başlatılamadı.',
  'integrity-failure': 'İşlem sürecinin bütünlüğü doğrulanamadığı için çalıştırılmadı.',
  'abnormal-exit': 'İşlem süreci beklenmeyen bir çıkış koduyla sona erdi.'
}

const DETAILS = {
  oom: 'Sekmeyi kapatıp yeniden açmak veya diğer sekmeleri kapatmak belleği boşaltabilir.',
  killed: 'Güvenlik yazılımınızın Nexora işlemlerini engellemediğinden emin olun.',
  'launch-failed': 'Uygulamayı yeniden başlatmayı deneyin.',
  'integrity-failure': 'Uygulamayı yeniden başlatmayı deneyin.',
  'abnormal-exit': 'Sorun sürerse uygulamayı yeniden başlatın.'
}

function safeTarget(value) {
  try {
    const url = new URL(value)
    return /^(https?|file|nexora):/.test(url.protocol) ? url.toString() : ''
  } catch {
    return ''
  }
}

const retryUrl = safeTarget(targetUrl)

$('#icon').innerHTML = ICONS.alert
$('#title').textContent = reason === 'oom' ? 'Sayfa bellek yetersizliğinden kapandı' : 'Sayfa çöktü'
$('#detail').textContent = (REASONS[reason] || REASONS.crashed) +
  ' ' + (DETAILS[reason] || 'Sayfayı yeniden yükleyerek devam edebilirsiniz.')
$('#url').textContent = retryUrl || 'Bilinmeyen adres'

const codeParts = []
if (reason) codeParts.push(`Neden: ${reason}`)
if (exitCode) codeParts.push(`Çıkış kodu: ${exitCode}`)
$('#code').textContent = codeParts.join(' — ') || 'Süreç sonlandı'

if (!retryUrl) {
  $('#retry').hidden = true
}

$('#retry').addEventListener('click', async () => {
  if (!retryUrl) return
  const button = $('#retry')
  const notice = $('#notice')
  button.disabled = true
  try {
    location.href = retryUrl
  } catch (err) {
    notice.textContent = 'Sayfa yeniden yüklenemedi: ' + (err && err.message ? err.message : 'bilinmeyen hata')
    notice.hidden = false
    button.disabled = false
  }
})

$('#home').addEventListener('click', () => {
  location.href = 'nexora://newtab'
})

$('#back').addEventListener('click', () => {
  if (history.length > 1) history.back()
  else location.href = 'nexora://newtab'
})

if (retryUrl) {
  try {
    document.title = `Sayfa çöktü — ${new URL(retryUrl).hostname}`
  } catch {
    /* yoksay */
  }
}
