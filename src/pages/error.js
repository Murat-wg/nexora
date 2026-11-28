'use strict'

const params = new URLSearchParams(location.search)
const targetUrl = params.get('url') || ''
const code = Number(params.get('code') || 0)
const description = params.get('desc') || ''

const ERRORS = {
  '-105': ['Sunucu bulunamadı', 'Bu adresin sunucusuna ulaşılamadı. Adresi doğru yazdığınızdan emin olun.'],
  '-106': ['İnternet bağlantısı yok', 'Nexora çevrimiçi değil. Ağ bağlantınızı kontrol edin.'],
  '-7': ['Bağlantı zaman aşımına uğradı', 'Sunucu çok uzun süre yanıt vermedi. Yeniden deneyin.'],
  '-118': ['Bağlantı zaman aşımına uğradı', 'Sunucuya ulaşılamadı. İnternet bağlantınızı kontrol edin.'],
  '-101': ['Bağlantı sıfırlandı', 'Sunucu bağlantıyı beklenmedik şekilde kapattı.'],
  '-102': ['Bağlantı reddedildi', 'Sunucu bağlantı isteğini reddetti.'],
  '-109': ['Adrese ulaşılamıyor', 'Sunucuya giden ağ yolu bulunamadı.'],
  '-200': ['Güvenli bağlantı kurulamadı', 'Sitenin sertifikası geçersiz. Bu siteye devam etmek güvenli olmayabilir.'],
  '-201': ['Sertifika geçersiz', 'Sitenin güvenlik sertifikası doğrulanamadı.'],
  '-202': ['Sertifika yetkisiz', 'Sitenin sertifikası güvenilir bir otorite tarafından imzalanmamış.'],
  '-300': ['Geçersiz adres', 'Girilen adres geçerli bir web adresi değil.'],
  '-324': ['Boş yanıt', 'Sunucu herhangi bir veri göndermeden bağlantıyı kapattı.'],
  '-501': ['Güvenli olmayan yanıt', 'Sunucunun yanıtı beklenen güvenlik düzeyini karşılamıyor.']
}

const entry = ERRORS[String(code)] || ['Bu sayfa yüklenemedi', 'Sayfa yüklenirken beklenmeyen bir hata oluştu.']

$('#icon').innerHTML = code === -200 || code === -201 || code === -202 ? ICONS.shield : ICONS.alert
$('#title').textContent = entry[0]
$('#detail').textContent = entry[1]
$('#url').textContent = targetUrl || 'Bilinmeyen adres'
$('#code').textContent = `Hata kodu: ${code || 'bilinmiyor'}${description ? ' — ' + description : ''}`

$('#retry').addEventListener('click', () => {
  if (targetUrl) location.href = targetUrl
  else history.back()
})

$('#home').addEventListener('click', () => {
  location.href = 'nexora://newtab'
})

$('#back').addEventListener('click', () => history.back())

if (targetUrl) {
  try {
    document.title = `${entry[0]} — ${new URL(targetUrl).hostname}`
  } catch {
    /* yoksay */
  }
}
