'use strict'

$('#top').innerHTML = topbar('Dosya')

const target = new URLSearchParams(location.search).get('path') || ''
const TYPE_LABELS = {
  exe: 'Yürütülebilir dosya',
  pdf: 'PDF belgesi',
  png: 'PNG görsel',
  jpg: 'JPEG görsel',
  jpeg: 'JPEG görsel',
  mp3: 'Ses dosyası',
  mp4: 'Video dosyası',
  doc: 'Word belgesi',
  docx: 'Word belgesi',
  xls: 'Excel çalışma kitabı',
  xlsx: 'Excel çalışma kitabı',
  ppt: 'PowerPoint sunumu',
  pptx: 'PowerPoint sunumu',
  odt: 'OpenDocument metin',
  ods: 'OpenDocument tablo',
  odp: 'OpenDocument sunum',
  rtf: 'Zengin metin belgesi',
  csv: 'Virgülle ayrılmış veri'
}
const EXECUTABLE_RE = /^(exe|bat|cmd|com|scr|msi|msp|mst|hta|ps1|psm1|pif|vbs|vbe|js|jse|wsf|wsh|scf|lnk|appref-ms|cpl|sys|drv|ocx)$/i
const OFFICE_RE = /^(docx?|xlsx?|pptx?|odt|ods|odp|rtf|csv)$/i

async function load() {
  const info = await api.file.info(target)
  if (!info || info.error) {
    $('#card').innerHTML = emptyState('file', 'Dosya bulunamadı', (info && info.error) || 'Dosya taşınmış veya silinmiş olabilir.')
    return
  }

  const ext = String(info.ext || '').toLowerCase()
  $('#name').textContent = info.name
  $('#meta').textContent = `${TYPE_LABELS[ext] || (ext ? ext.toUpperCase() + ' dosyası' : 'Dosya')} • ${fmtBytes(info.size)}`
  $('#path').textContent = info.path

  const executable = EXECUTABLE_RE.test(ext)
  const office = OFFICE_RE.test(ext)
  $('#actions').innerHTML = `
    <button class="btn" data-file-action="show">${ICONS.folder} Klasörde göster</button>
    ${executable || office ? '' : `<button class="btn primary" data-file-action="system">${ICONS.open} Sistem uygulamasıyla aç</button>`}
    ${executable ? '<div class="desc" style="flex-basis:100%">Yürütülebilir dosyalar güvenlik nedeniyle Nexora tarafından çalıştırılmaz.</div>' : ''}
    ${office ? '<div class="desc" style="flex-basis:100%">Ofis belgeleri makro içerebilir; Nexora bunları sistem uygulamasında açmaz.</div>' : ''}
  `
}

$('#actions').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-file-action]')
  if (!button) return
  const action = button.dataset.fileAction
  const result = action === 'show'
    ? await api.file.show(target)
    : await api.file.system(target)
  if (result && result.error) {
    button.textContent = result.error
    setTimeout(load, 2000)
  } else if (action === 'system') {
    button.textContent = 'Açıldı'
    setTimeout(load, 1500)
  }
})

load()
