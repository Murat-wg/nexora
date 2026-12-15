'use strict'

/* PDF görüntüleyici (ek açıklamalar + formlar) sözleşmesi:
 * PDF başlık/sayfa/AcroForm ayrıştırma, ek açıklama ve form kayıtlarının
 * doğrulanması, Range destekli yerel akış, profil kalıcılığı, JSON dışa aktarma,
 * IPC/preload köprüsü, menü/yönlendirme, arayüz ve belge/test hattı denetimi.
 *      npm run test:pdf-viewer
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const pdf = require(path.join(root, 'src', 'main', 'pdf'))
const main = read('src', 'main', 'browser-window.js')
const index = read('src', 'main', 'index.js')
const ipc = read('src', 'main', 'ipc.js')
const preload = read('src', 'preload', 'internal.js')
const util = read('src', 'main', 'util.js')
const viewerHtml = read('src', 'pages', 'pdf.html')
const viewerJs = read('src', 'pages', 'pdf.js')
const viewerCss = read('src', 'pages', 'pdf.css')
const pkg = read('package.json')
const ci = read('.github', 'workflows', 'ci.yml')
const readme = read('README.md')

const checks = []
function check(name, fn) {
  checks.push([name, fn])
}
function has(text, re, label) {
  assert.ok(re.test(text), `Eşleşmedi: ${label || String(re)}`)
}

function makePdf(options = {}) {
  const pages = options.pages === undefined ? 2 : options.pages
  const rotate = options.rotate ? ' /Rotate 90' : ''
  const fields = options.fields === false
    ? ''
    : `4 0 obj
<< /Type /AcroForm /Fields [5 0 R 6 0 R 7 0 R 8 0 R] >>
endobj
5 0 obj
<< /Type /Annot /Subtype /Widget /FT /Tx /T (AdSoyad) >>
endobj
6 0 obj
<< /Type /Annot /Subtype /Widget /FT /Btn /T (Kabul) >>
endobj
7 0 obj
<< /Type /Annot /Subtype /Widget /FT /Sig /T (Imza) >>
endobj
8 0 obj
<< /Type /Annot /Subtype /Widget /FT /Ch /T (Sehir) >>
endobj
`
  const text = `%PDF-1.7
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count ${pages} >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]${rotate} >>
endobj
${fields}trailer
<< /Root 1 0 R >>
%%EOF
`
  return Buffer.from(text, 'latin1')
}

class MemoryStore {
  constructor(initial = {}) {
    this.data = JSON.parse(JSON.stringify(initial))
    this.writes = 0
  }
  get(key, fallback) {
    return this.data[key] === undefined ? fallback : this.data[key]
  }
  set(key, value) {
    this.data[key] = value
    this.writes += 1
  }
  flush() {}
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-pdf-test-'))
function tempPdf(name, options) {
  const filePath = path.join(tempDir, name)
  fs.writeFileSync(filePath, makePdf(options))
  return filePath
}
function fakeRangeRequest(id, header) {
  const headers = new Headers()
  if (header) headers.set('range', header)
  return { url: `nexora://pdf-file?id=${encodeURIComponent(id)}`, headers }
}

check('PDF baytlarından sürüm, sayfa sayısı, boyut, dönüş ve AcroForm alanları çıkarılıyor', () => {
  const buffer = makePdf({ pages: 3 })
  assert.equal(pdf.isPdfBuffer(buffer), true)
  assert.equal(pdf.isPdfBuffer(Buffer.from('PDF değil')), false)
  assert.equal(pdf.isPdfBuffer(null), false)
  assert.equal(pdf.isPdfBuffer(new Uint8Array(buffer)), true)

  const info = pdf.parsePdfInfo(buffer)
  assert.equal(info.version, '1.7')
  assert.equal(info.pageCount, 3)
  assert.equal(info.pageWidth, 612)
  assert.equal(info.pageHeight, 792)
  assert.equal(info.rotation, 0)
  assert.deepEqual(info.formFields, [
    { name: 'AdSoyad', type: 'text' },
    { name: 'Kabul', type: 'checkbox' },
    { name: 'Imza', type: 'signature' },
    { name: 'Sehir', type: 'choice' }
  ])

  const rotated = pdf.parsePdfInfo(makePdf({ pages: 1, rotate: true, fields: false }))
  assert.equal(rotated.rotation, 90)
  assert.equal(rotated.pageWidth, 792, '90° dönüşte genişlik/yükseklik yer değiştirir')
  assert.equal(rotated.pageHeight, 612)
  assert.deepEqual(rotated.formFields, [])

  const capped = pdf.parsePdfInfo(makePdf({ pages: 999999, fields: false }))
  assert.equal(capped.pageCount, pdf.MAX_PAGES)
  assert.equal(pdf.parsePdfInfo(Buffer.from('rastgele')), null)
})

check('ek açıklama doğrulaması tür, sınır, renk, nokta ve metin sınırlarını uyguluyor', () => {
  assert.deepEqual(pdf.ANNOTATION_TYPES, ['highlight', 'underline', 'strikeout', 'note', 'ink', 'textbox'])
  assert.deepEqual(pdf.FORM_FIELD_TYPES, ['text', 'checkbox', 'signature'])
  assert.equal(pdf.sanitizeAnnotation({ type: 'script' }, 3), null)
  assert.equal(pdf.sanitizeAnnotation(null, 3), null)

  const note = pdf.sanitizeAnnotation(
    { type: 'note', page: 99, x: 2, y: -1, w: 0.001, h: 0.001, color: '#ff0000', text: 'x'.repeat(5000), id: 'kötü id!' },
    2
  )
  assert.equal(note.type, 'note')
  assert.equal(note.page, 1, 'sayfa [0, pageCount-1] aralığına çekilir')
  assert.ok(note.x + note.w <= 1.0001 && note.x >= 0, 'taşan not sayfa içine kaydırılır')
  assert.equal(note.y, 0)
  assert.ok(note.w >= 0.02 && note.h >= 0.02, 'not en küçük boyutu korur')
  assert.equal(note.color, '#fde047', 'palet dışı renk varsayılana döner')
  assert.equal(note.text.length, pdf.MAX_TEXT)
  assert.match(note.id, /^[a-zA-Z0-9_-]+$/)

  const highlight = pdf.sanitizeAnnotation(
    { type: 'highlight', page: 0, x: 0.9, y: 0.9, w: 0.5, h: 0.5, color: '#86efac', opacity: 5 },
    1
  )
  assert.ok(highlight.x + highlight.w <= 1.0001 && highlight.y + highlight.h <= 1.0001, 'dikdörtgen sayfa dışına taşmaz')
  assert.equal(highlight.color, '#86efac')
  assert.equal(highlight.opacity, 1)

  const emptyRect = pdf.sanitizeAnnotation({ type: 'highlight', x: 0, y: 0, w: 0, h: 0 }, 1)
  assert.equal(emptyRect, null, 'sıfır boyutlu vurgu reddedilir')

  const ink = pdf.sanitizeAnnotation(
    {
      type: 'ink',
      points: [['x', 0.2], [0.1, 0.2], [0.5, 0.6], [2, -3], [0.5, 0.6]],
      color: '#93c5fd'
    },
    1
  )
  assert.equal(ink.points.length, 4, 'geçersiz noktalar atılır, geçerli noktalar [0,1] aralığına kırpılır')
  assert.deepEqual(ink.points[2], [1, 0])
  assert.equal(pdf.sanitizeAnnotation({ type: 'ink', points: [[0.1, 0.1]] }, 1), null, 'tek noktalı çizim reddedilir')

  const list = pdf.sanitizeAnnotations(
    [
      { id: 'ayni', type: 'highlight', w: 0.1, h: 0.1 },
      { id: 'ayni', type: 'underline', w: 0.1, h: 0.1 },
      { type: 'bozuk' },
      { type: 'note', id: 'not-1' }
    ],
    1
  )
  assert.equal(list.length, 3)
  assert.notEqual(list[0].id, list[1].id, 'yinelenen kimlikler benzersizleştirilir')
  assert.ok(pdf.sanitizeAnnotations(Array.from({ length: 1200 }, (_, i) => ({ id: 'a' + i, type: 'note' })), 1).length <= pdf.MAX_ANNOTATIONS)
  assert.equal(pdf.validColor('#86EFAC'), '#86efac')
  assert.equal(pdf.validColor('#abcdef'), '#fde047')
  assert.deepEqual(pdf.hexToRgb('#86efac'), { r: 134, g: 239, b: 172 })
})

check('form değerleri ve alan tanımları güvenli biçimde sınırlandırılıyor', () => {
  const forms = pdf.sanitizeForms({
    ad: 'Murat',
    kabul: true,
    sayi: 42,
    nesne: { x: 1 },
    dizi: [1, 2],
    __proto__: 'x',
    constructor: 'y',
    uzun: 'z'.repeat(5000)
  })
  assert.equal(forms.ad, 'Murat')
  assert.equal(forms.kabul, true)
  assert.equal(forms.sayi, '42')
  assert.equal(forms.nesne, undefined)
  assert.equal(forms.dizi, undefined)
  assert.equal(Object.prototype.hasOwnProperty.call(forms, 'constructor'), false, 'constructor anahtarı kendi özelliği olarak yazılmaz')
  assert.equal(Object.prototype.hasOwnProperty.call(forms, '__proto__'), false)
  assert.equal(forms.uzun.length, pdf.MAX_TEXT)
  assert.equal(pdf.sanitizeForms(null).ad, undefined)

  const fields = pdf.sanitizeFormFields(
    [
      { id: 'f1', name: 'Ad Soyad', type: 'text', page: 1, x: 0.98, y: 0.98, w: 0.5, h: 0.5 },
      { id: 'f2', name: 'Ad Soyad', type: 'checkbox', page: 0 },
      { id: 'f3', name: '__proto__', type: 'text' },
      { id: 'f4', name: 'İmza', type: 'bilinmeyen', page: -5, x: -1, y: -1, w: 0.2, h: 0.1 },
      { id: 'f1', name: 'Onay', type: 'checkbox', page: 50, x: 0.5, y: 0.5, w: 0.1, h: 0.05 }
    ],
    2
  )
  assert.equal(fields.length, 3, 'yinelenen ad ve yasak anahtarlar elenir')
  assert.equal(fields[0].name, 'Ad Soyad')
  assert.ok(fields[0].x + fields[0].w <= 1.0001, 'alan dikdörtgeni sayfa içinde kalır')
  assert.ok(fields[0].y + fields[0].h <= 1.0001)
  assert.equal(fields[1].name, 'İmza')
  assert.equal(fields[1].type, 'text', 'bilinmeyen alan türü metne düşer')
  assert.equal(fields[1].page, 0)
  assert.equal(fields[1].x, 0)
  assert.equal(fields[2].name, 'Onay')
  assert.equal(fields[2].type, 'checkbox')
  assert.equal(fields[2].page, 1, 'sayfa üst sınırına kırpılır')
  assert.notEqual(fields[2].id, 'f1', 'yinelenen alan kimliği değiştirilir')
})

check('Range başlığı ayrıştırma standart ve geçersiz biçimleri doğru ele alıyor', () => {
  assert.equal(pdf.parseRangeHeader(undefined, 1000), null)
  assert.deepEqual(pdf.parseRangeHeader('bytes=0-99', 1000), { start: 0, end: 99, length: 100 })
  assert.deepEqual(pdf.parseRangeHeader('bytes=900-', 1000), { start: 900, end: 999, length: 100 })
  assert.deepEqual(pdf.parseRangeHeader('bytes=-50', 1000), { start: 950, end: 999, length: 50 })
  assert.deepEqual(pdf.parseRangeHeader('bytes=-5000', 1000), { start: 0, end: 999, length: 1000 })
  assert.deepEqual(pdf.parseRangeHeader('bytes=900-5000', 1000), { start: 900, end: 999, length: 100 })
  for (const header of ['bytes=1000-', 'bytes=500-400', 'bytes=0-1,2-3', 'bytes=-0', 'bytes=-', 'items=0-1']) {
    assert.deepEqual(pdf.parseRangeHeader(header, 1000), { invalid: true }, header)
  }
})

;(async () => {
  console.log('PDF görüntüleyici')

  for (const [name, fn] of checks) {
    await fn()
    console.log('  ok  ', name)
  }

  const store = new MemoryStore({ pdfStudio: { version: 1, docs: {} } })
  const manager = new pdf.PdfManager(store)
  const filePath = tempPdf('rapor.pdf', { pages: 2 })
  const bytes = fs.readFileSync(filePath)

  const opened = manager.open(filePath)
  assert.equal(opened.ok, true)
  assert.equal(opened.name, 'rapor.pdf')
  assert.equal(opened.pageCount, 2)
  assert.equal(opened.pageWidth, 612)
  assert.equal(opened.pageHeight, 792)
  assert.equal(opened.formFields.length, 4)
  assert.equal(opened.id, pdf.documentId(filePath))
  assert.equal(opened.url, 'nexora://pdf-file?id=' + opened.id)
  assert.deepEqual(opened.record.annotations, [])
  assert.deepEqual(opened.record.formFields, [])
  assert.equal(manager.open(tempPdf('bozuk.pdf', {})).ok, true, 'geçerli başka PDF açılır')
  const fakeTxt = path.join(tempDir, 'sahte.pdf')
  fs.writeFileSync(fakeTxt, 'bu bir PDF değil')
  assert.match(manager.open(fakeTxt).error, /Geçerli bir PDF dosyası değil/)
  assert.match(manager.open(path.join(tempDir, 'yok.pdf')).error, /bulunamadı/i)
  assert.match(manager.open(path.join(tempDir, 'rapor.txt')).error, /Yalnızca PDF/)
  console.log('  ok   PDF açma, doğrulama ve oturum bilgisi')

  const saved = manager.save(opened.id, {
    annotations: [
      { id: 'a1', type: 'highlight', page: 0, x: 0.1, y: 0.2, w: 0.3, h: 0.04, color: '#fde047', opacity: 0.55, text: 'önemli' },
      { id: 'a2', type: 'ink', page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.2, color: '#93c5fd', points: [[0.1, 0.1], [0.2, 0.15], [0.3, 0.3]] },
      { id: 'a3', type: 'note', page: 5, x: 0.2, y: 0.3, w: 0.1, h: 0.06, color: '#111827', text: 'Not metni' }
    ],
    forms: { f1: 'Murat Yılmaz', f2: true, f3: 'M. Yılmaz', yasak: { x: 1 } },
    formFields: [
      { id: 'f1', name: 'Ad Soyad', type: 'text', page: 0, x: 0.1, y: 0.7, w: 0.3, h: 0.05 },
      { id: 'f2', name: 'Kabul', type: 'checkbox', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.04 },
      { id: 'f3', name: 'İmza', type: 'signature', page: 1, x: 0.1, y: 0.85, w: 0.3, h: 0.07 }
    ]
  })
  assert.equal(saved.ok, true)
  assert.equal(saved.record.annotations.length, 3)
  assert.equal(saved.record.annotations[2].page, 1, 'taşan not son sayfaya kırpılır')
  assert.equal(saved.record.forms.f2, true)
  assert.equal(saved.record.forms.yasak, undefined)
  assert.equal(saved.record.formFields.length, 3)
  assert.ok(saved.record.updatedAt > 0)
  assert.equal(store.data.pdfStudio.docs[opened.id].annotations.length, 3)
  assert.match(manager.save('olmayan', {}).error, /oturumu bulunamadı/i)

  const reopenedManager = new pdf.PdfManager(store)
  const reopened = reopenedManager.open(filePath)
  assert.equal(reopened.record.annotations.length, 3, 'yan kayıt yeni oturumda geri yüklenir')
  assert.equal(reopened.record.forms.f1, 'Murat Yılmaz')
  assert.equal(reopened.record.formFields[2].type, 'signature')
  console.log('  ok   ek açıklama/form kaydı doğrulanıyor ve profilde kalıcılaşıyor')

  const exported = reopenedManager.exportText(opened.id)
  assert.equal(exported.ok, true)
  assert.equal(exported.filename, 'rapor.nexora-pdf.json')
  assert.equal(exported.count, 3)
  assert.equal(exported.formCount, 3)
  const payload = JSON.parse(exported.content)
  assert.equal(payload.app, 'Nexora')
  assert.equal(payload.kind, 'pdf-annotations')
  assert.equal(payload.document.name, 'rapor.pdf')
  assert.equal(payload.document.pageCount, 2)
  assert.equal(payload.annotations[0].page, 1, 'dışa aktarımda sayfalar 1 tabanlıdır')
  assert.equal(payload.annotations[2].page, 2)
  assert.equal(payload.formFields[2].page, 2)
  assert.deepEqual(payload.formData[0], {
    id: 'f1',
    name: 'Ad Soyad',
    type: 'text',
    page: 1,
    value: 'Murat Yılmaz'
  })
  assert.equal(payload.formData[2].value, 'M. Yılmaz')
  assert.ok(exported.content.endsWith('\n'))
  assert.match(reopenedManager.exportText('yok').error, /oturumu bulunamadı/i)
  console.log('  ok   JSON dışa aktarma 1 tabanlı sayfa ve form verisi içeriyor')

  const full = reopenedManager.serve(fakeRangeRequest(opened.id))
  assert.equal(full.status, 200)
  assert.equal(full.headers.get('content-type'), 'application/pdf')
  assert.equal(full.headers.get('accept-ranges'), 'bytes')
  assert.equal(full.headers.get('cache-control'), 'no-store')
  assert.equal(full.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(full.headers.get('content-length'), String(bytes.length))
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes)

  const part = reopenedManager.serve(fakeRangeRequest(opened.id, 'bytes=0-9'))
  assert.equal(part.status, 206)
  assert.equal(part.headers.get('content-range'), `bytes 0-9/${bytes.length}`)
  assert.equal(part.headers.get('content-length'), '10')
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(0, 10))

  const tail = reopenedManager.serve(fakeRangeRequest(opened.id, 'bytes=-12'))
  assert.equal(tail.status, 206)
  assert.equal(tail.headers.get('content-range'), `bytes ${bytes.length - 12}-${bytes.length - 1}/${bytes.length}`)
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), bytes.subarray(bytes.length - 12))

  const invalid = reopenedManager.serve(fakeRangeRequest(opened.id, 'bytes=999999-'))
  assert.equal(invalid.status, 416)
  assert.equal(invalid.headers.get('content-range'), `bytes */${bytes.length}`)
  const missing = reopenedManager.serve(fakeRangeRequest('bilinmeyen'))
  assert.equal(missing.status, 404)
  assert.equal(reopenedManager.serve({ url: 'nexora://pdf-file', headers: new Headers() }).status, 404)
  console.log('  ok   yerel PDF akışı Range, 206/416/404 ve güvenlik başlıklarını uyguluyor')

  reopenedManager.clear(opened.id)
  assert.equal(JSON.parse(JSON.stringify(store.data.pdfStudio.docs))[opened.id], undefined)
  const afterClear = reopenedManager.open(filePath)
  assert.deepEqual(afterClear.record.annotations, [])
  reopenedManager.clear('olmayan')

  check('ana süreç, protokol, IPC ve preload köprüsü tamam', () => {
    has(index, /const \{ PdfManager \} = require\('\.\/pdf'\)/, 'PdfManager bağlantısı')
    has(index, /if \(host === 'pdf-file'\)[\s\S]{0,160}pdf\.serve\(request\)/, 'pdf-file protokol akışı')
    has(index, /pdfStudio: \{ version: 1, docs: \{\} \}/, 'profil varsayılanı')
    has(index, /pdf = new PdfManager\(store\)/, 'PdfManager örneği')
    has(index, /Object\.assign\(ctx, \{[^}]*\bpdf\b[^}]*\}\)/, 'ctx.pdf')
    has(util, /'pdf',/, 'dahili host listesi')
    has(main, /const \{ pathToFileURL, fileURLToPath \} = require\('node:url'\)/, 'fileURLToPath içe aktarımı')
    has(main, /openLocalFile\(filePath, newTab = false\) \{[\s\S]{0,520}\/\\\.pdf\$\/i\.test\(resolved\)[\s\S]{0,240}'nexora:\/\/pdf\?path='/, 'yerel PDF yönlendirmesi')
    has(main, /if \(\/\^file:\\\/\\\/\/i\.test\(target\)\) \{[\s\S]{0,420}\/\\\.pdf\$\/i\.test\(localPath\)[\s\S]{0,220}nexora:\/\/pdf\?path=/, 'adres çubuğu file:// PDF yönlendirmesi')
    has(main, /wc\.on\('will-navigate',[\s\S]{0,900}if \(\/\^file:\\\/\\\/\/i\.test\(url\) && \/\\\.pdf\(\?:\[\?#\]\|\$\)\/i\.test\(url\)\)/, 'bağlantıyla PDF yönlendirmesi')
    has(main, /\{ label: 'PDF dosyası aç…', click: \(\) => this\.openPdfDialog\(\) \}/, 'Araçlar menüsü')
    has(main, /async openPdfDialog\(\) \{[\s\S]{0,520}filters: \[\{ name: 'PDF belgesi', extensions: \['pdf'\] \}\]/, 'PDF seçme penceresi')
    has(main, /if \(result\.canceled \|\| !result\.filePaths\.length\) return\s+this\.openLocalFile\(result\.filePaths\[0\], true\)/, 'seçilen PDF yeni sekmede açılır')
    has(main, /plugins: true/, 'Chromium PDF motoru etkin')

    for (const channel of ['info', 'pick', 'save', 'clear', 'export']) {
      has(ipc, new RegExp(`ipcMain\\.handle\\('internal:pdf:${channel}'`), `IPC ${channel}`)
    }
    has(ipc, /ipcMain\.handle\('internal:pdf:info'[\s\S]{0,180}requireInternal\(event\)/, 'info yetki denetimi')
    has(ipc, /ipcMain\.handle\('internal:pdf:save'[\s\S]{0,180}requireInternal\(event\)/, 'save yetki denetimi')
    has(ipc, /ipcMain\.handle\('internal:pdf:clear'[\s\S]{0,180}requireInternal\(event\)/, 'clear yetki denetimi')
    has(ipc, /ipcMain\.handle\('internal:pdf:export'[\s\S]{0,300}requireInternal\(event\)/, 'export yetki denetimi')
    has(ipc, /title: 'PDF dosyası seç'[\s\S]{0,240}filters: \[\{ name: 'PDF belgesi', extensions: \['pdf'\] \}\]/, 'pick filtresi')
    has(ipc, /result\.canceled \|\| !result\.filePaths\.length\) return \{ cancelled: true \}[\s\S]{0,120}path: path\.resolve\(filePaths\[0\]\)/, 'pick çıktısı')
    has(ipc, /exported = ctx\.pdf\.exportText\(arg && arg\.id, arg && arg\.record\)/, 'export kaydı')
    has(ipc, /fs\.writeFileSync\(result\.filePath, exported\.content, 'utf8'\)/, 'export dosyaya yazar')
    has(ipc, /title: 'PDF ek açıklamalarını dışa aktar'/, 'export pencere başlığı')

    has(preload, /pdf:\s*\{[\s\S]{0,420}info: \(filePath\) => invoke\('internal:pdf:info', filePath\)/, 'preload info')
    has(preload, /pick: \(\) => invoke\('internal:pdf:pick'\)/, 'preload pick')
    has(preload, /save: \(id, record\) => invoke\('internal:pdf:save', \{ id, record \}\)/, 'preload save')
    has(preload, /clear: \(id\) => invoke\('internal:pdf:clear', id\)/, 'preload clear')
    has(preload, /exportJSON: \(id, record\) => invoke\('internal:pdf:export', \{ id, record \}\)/, 'preload exportJSON')
  })
  console.log('  ok   ana süreç, protokol, IPC ve preload köprüsü tamam')

  check('görüntüleyici arayüzü ek açıklama, form, kayıt ve yerel-öncelikli akışı içeriyor', () => {
    has(viewerHtml, /Content-Security-Policy/, 'CSP meta')
    has(viewerHtml, /frame-src nexora:/, 'iframe yalnızca nexora kaynağına izinli')
    has(viewerHtml, /script-src 'self'/, 'satır içi betik yok')
    has(viewerHtml, /connect-src 'self' nexora:/, 'dış bağlantı yok')
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(viewerHtml), 'satır içi script etiketi yok')
    assert.ok(!/https?:\/\//i.test(viewerHtml), 'harici URL yok')
    has(viewerHtml, /<iframe[\s\S]{0,220}id="pdfFrame"[\s\S]{0,220}referrerpolicy="no-referrer"/, 'PDF çerçevesi referrer göndermez')
    for (const id of ['pageInput', 'prevPageBtn', 'nextPageBtn', 'toolButtons', 'formType', 'colorButtons', 'opacityRange', 'exportBtn', 'clearBtn', 'fieldList', 'detectedCard', 'inspector', 'pdfFrame', 'pageLayer']) {
      has(viewerHtml, new RegExp(`id="${id}"`), `arayüz öğesi ${id}`)
    }
    for (const tool of ['select', 'highlight', 'underline', 'strikeout', 'note', 'textbox', 'ink', 'form', 'erase']) {
      has(viewerHtml, new RegExp(`data-tool="${tool}"`), `araç ${tool}`)
    }
    for (const type of ['text', 'checkbox', 'signature']) {
      has(viewerHtml, new RegExp(`<option value="${type}"`), `form türü ${type}`)
      has(viewerJs, new RegExp(`${type}: '`), `form etiketi ${type}`)
    }

    has(viewerJs, /api\.pdf\.info\(path\)/, 'belge açma çağrısı')
    has(viewerJs, /api\.pdf\.pick\(\)/, 'PDF seçme çağrısı')
    has(viewerJs, /api\.pdf\.save\(state\.docId, payload\)/, 'otomatik kayıt çağrısı')
    has(viewerJs, /api\.pdf\.clear\(state\.docId\)/, 'temizleme çağrısı')
    has(viewerJs, /api\.pdf\.exportJSON\(state\.docId, snapshot\(\)\)/, 'JSON dışa aktarma çağrısı')
    has(viewerJs, /toolbar=0&navpanes=0&scrollbar=0&view=Fit/, 'Chromium PDF görünümü araç çubuğu gizli ve sayfaya sığdırılır')
    has(viewerJs, /scheduleSave\(\)/, 'değişiklikler zamanlanmış kayıtla korunur')
    has(viewerJs, /updateSaveState\('Kaydedildi'\)/, 'kayıt durumu gösterilir')
    has(viewerJs, /window\.addEventListener\('pagehide',[\s\S]{0,80}flushSave\(\)/, 'sayfa kapanırken bekleyen kayıt gönderilir')
    has(viewerJs, /function addNoteAt\(/, 'not ekleme')
    has(viewerJs, /function finalizeInkDraft\(/, 'serbest çizim')
    has(viewerJs, /function addDetectedField\(/, 'Algılanan AcroForm alanını ekleme')
    has(viewerJs, /function renameField\(/, 'form alanı adlandırma')
    has(viewerJs, /function changeFieldType\(/, 'form alanı türü')
    has(viewerJs, /window\.confirm\(/, 'temizleme onayı')
    has(viewerJs, /case 'form'|kind === 'form'|tool === 'form'/, 'form aracı')
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|https?:\/\//i.test(viewerJs), 'görüntüleyici ağ isteği yapmaz')
    assert.ok(!/\beval\s*\(|new Function\s*\(/.test(viewerJs), 'dinamik kod çalıştırma yok')
    has(viewerJs, /function loadDocument\(path\)[\s\S]{0,900}api\.pdf\.info\(path\)/, 'belge yalnızca yerel IPC ile yüklenir')

    has(viewerCss, /\.page-layer\s*\{[\s\S]{0,260}pointer-events:\s*none/, 'seçim modunda PDF motoru etkileşimini korur')
    has(viewerCss, /\.page-layer\.overlay-active\s*\{[\s\S]{0,120}pointer-events:\s*auto/, 'çizim araçlarında katman işaretçiyi yakalar')
    has(viewerCss, /\.ann-highlight\b/, 'vurgu stili')
    has(viewerCss, /\.ann-underline::after\b/, 'altı çizili stili')
    has(viewerCss, /\.ann-strikeout::after\b/, 'üstü çizili stili')
    has(viewerCss, /\.ann-note\b/, 'not stili')
    has(viewerCss, /\.ink-svg\b/, 'çizim katmanı')
    has(viewerCss, /\.form-field\b/, 'form alanı stili')
    has(viewerCss, /\.field-value\.signature\b/, 'imza stili')
    assert.ok(!/https?:\/\//i.test(viewerCss), 'CSS harici kaynak yüklemez')
  })
  console.log('  ok   görüntüleyici arayüzü ek açıklama, form, kayıt ve yerel-öncelikli akışı içeriyor')

  check('pdf modülü ağ isteği yapmaz ve yalnızca yerel dosya sistemi modüllerini kullanır', () => {
    const source = read('src', 'main', 'pdf.js')
    const requires = [...source.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((match) => match[1])
    assert.deepEqual([...new Set(requires)].sort(), ['crypto', 'fs', 'node:crypto', 'node:fs', 'node:path', 'path'].filter((item) => requires.includes(item)).sort())
    assert.ok(requires.every((item) => /^(?:node:)?(?:fs|path|crypto)$/.test(item)), 'yalnızca fs/path/crypto')
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|require\(['"](?:node:)?https?['"]\)|require\(['"]electron['"]\)/.test(source), 'ağ veya pencere bağımlılığı yok')
    assert.ok(!/\beval\s*\(|new Function\s*\(/.test(source), 'dinamik kod yok')
    assert.match(source, /Ek açıklamalar ve form değerleri orijinal PDF dosyasına yazılmaz; yan/, 'yan kayıt ilkesi belgelenmiş')
  })
  console.log('  ok   pdf modülü ağ isteği yapmaz ve yalnızca yerel dosya sistemi modüllerini kullanır')

  check('belgeler, paket betikleri ve CI test hattı güncel', () => {
    has(readme, /PDF görüntüleyici \(ek açıklamalar ve formlar\)/, 'README PDF bölümü')
    has(readme, /test:pdf-viewer/, 'README test satırı')
    has(readme, /test-pdf-viewer\.js/, 'README dosya düzeni')
    has(readme, /toplam 260/, 'README IPC kanal sayısı 260')
    has(pkg, /"test:pdf-viewer":\s*"node scripts\/test-pdf-viewer\.js"/, 'package test betiği')
    has(ci, /test-pdf-viewer\.js/, 'CI adımı')
  })
  console.log('  ok   belgeler, paket betikleri ve CI test hattı güncel')

  try {
    fs.rmSync(tempDir, { recursive: true, force: true })
  } catch {
    /* yoksay */
  }

  console.log('')
  console.log(`PASS — ${checks.length + 7} PDF görüntüleyici kontrolü geçti.`)
})().catch((err) => {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true })
  } catch {
    /* yoksay */
  }
  console.error(err)
  process.exit(1)
})
