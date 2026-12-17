'use strict'

/* Okuyucu modu ve sesli okuma (TTS) sözleşmesi.
 * CSS'in sayfayı sadeleştirmesini, sesli okumanın tamamen yerel
 * `speechSynthesis` ile çalışmasını, ağ isteği yapmamasını ve arayüz
 * bağlarını denetler.
 *      npm run test:reader-tts
 */

const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const reader = require(path.join(root, 'src', 'main', 'reader'))
const browserWindow = read('src', 'main', 'browser-window.js')
const shortcuts = read('src', 'main', 'shortcuts.js')
const pkg = read('package.json')
const ci = read('.github', 'workflows', 'ci.yml')
const readme = read('README.md')

const checks = []
function check(name, fn) {
  checks.push([name, fn])
}
function has(text, re, label) {
  assert.ok(re.test(text), `eşleşmedi: ${label || String(re)}`)
}

check('okuyucu CSS sayfa gürültüsünü gizliyor ve okunabilir genişlik veriyor', () => {
  const css = reader.READER_CSS
  for (const selector of ['nav', 'header', 'aside', 'footer', '[role=\'navigation\']', '[class*=\'advert\']']) {
    has(css, new RegExp(selector.replace(/[[\]'*]/g, '\\$&')), `gizlenmeli: ${selector}`)
  }
  has(css, /max-width:\s*720px/, 'okuma genişliği')
  has(css, /font-family:\s*Georgia/, 'serif yazı tipi')
  has(css, /\.nexora-reader-bar/, 'okuyucu çubuğu stili')
  has(css, /position:\s*fixed/, 'çubuk sabit konum')
  has(css, /z-index:\s*2147483647/, 'çubuk en üstte')
})

check('sesli okuma yalnızca yerel speechSynthesis kullanıyor', () => {
  const script = reader.READER_BAR_SCRIPT
  has(script, /speechSynthesis/, 'speechSynthesis')
  has(script, /SpeechSynthesisUtterance/, 'utterance')
  has(script, /synth\.cancel\(\)/, 'iptal')
  has(script, /synth\.pause\(\)/, 'duraklat')
  has(script, /synth\.resume\(\)/, 'devam')
  has(script, /voiceschanged/, 'ses listesi')
  has(script, /__nexoraReaderTTS/, 'sayfa denetleyicisi')
  has(script, /cloneNode\(true\)/, 'içerik kopyası')
  has(script, /nav, header, footer, aside, script, style, noscript, form/, 'gürültü ayıklama')
  assert.ok(!/\bfetch\s*\(/.test(script), 'ağ isteği olmamalı')
  assert.ok(!/XMLHttpRequest|WebSocket|EventSource/.test(script), 'ağ API\'si olmamalı')
  assert.ok(!/https?:\/\//.test(script), 'uzak adres olmamalı')
})

check('metin parçalama uzun cümleleri bölüyor ve sınırlı', () => {
  const script = reader.READER_BAR_SCRIPT
  has(script, /MAX_CHUNK\s*=\s*180/, 'parça sınırı')
  has(script, /MAX_TEXT\s*=\s*100000/, 'metin sınırı')
  has(script, /splitText/, 'parçalayıcı')
  has(script, /slice\(0, MAX_TEXT\)/, 'üst sınır')
})

check('readerTtsScript yalnızca izinli eylemleri çalıştırıyor', () => {
  for (const action of ['start', 'toggle', 'stop', 'status']) {
    const script = reader.readerTtsScript(action)
    has(script, new RegExp(`api\\['${action}'\\]`), `eylem: ${action}`)
    assert.ok(!/fetch|XMLHttpRequest/.test(script), 'ağ API\'si olmamalı')
  }
  const injected = reader.readerTtsScript('kötü; alert(1)')
  has(injected, /api\['status'\]/, 'geçersiz eylem status\'a düşer')
  assert.ok(!injected.includes('alert(1)'), 'eylem enjeksiyonu engellenir')

  const rated = reader.readerTtsScript('start', { rate: 9 })
  has(rated, /rate\.value = '2'/, 'hız üst sınırı')
  const low = reader.readerTtsScript('start', { rate: -5 })
  has(low, /rate\.value = '0.5'/, 'hız alt sınırı')
})

check('kapatma betiği sesi ve çubuğu temizliyor', () => {
  const script = reader.READER_TEARDOWN_SCRIPT
  has(script, /api\.stop/, 'okuma durur')
  has(script, /speechSynthesis\.cancel/, 'sentez iptal')
  has(script, /delete window\.__nexoraReaderTTS/, 'denetleyici silinir')
  has(script, /\.nexora-reader-bar/, 'çubuk kaldırılır')
})

check('uygulama okuyucu modunu ve sesli okumayı bağlıyor', () => {
  has(browserWindow, /READER_BAR_SCRIPT/, 'çubuk betiği')
  has(browserWindow, /READER_TEARDOWN_SCRIPT/, 'kapatma betiği')
  has(browserWindow, /readerTtsScript/, 'TTS betiği')
  has(browserWindow, /async readerTts\(/, 'readerTts metodu')
  has(browserWindow, /Sesli oku \/ duraklat/, 'menü öğesi')
  has(browserWindow, /Ctrl\+Alt\+Shift\+R/, 'menü kısayolu')
  has(browserWindow, /this\.readerTts\('stop'\)/, 'durdurma bağlantısı')
  has(browserWindow, /!tab\.reader/, 'okuyucu modu denetimi')
  has(shortcuts, /call\('readerTts', 'toggle'\)/, 'klavye kısayolu')
  has(browserWindow, /Okuyucu modu açıldı; çubuktan sesli okuyabilirsiniz/, 'kullanıcı bildirimi')
})

check('belgeler ve test hattı güncel', () => {
  has(readme, /Sesli okuma/, 'README sesli okuma bölümü')
  has(readme, /test:reader-tts/, 'README test satırı')
  has(pkg, /"test:reader-tts":\s*"node scripts\/test-reader-tts\.js"/, 'package script')
  has(ci, /test-reader-tts\.js/, 'CI adımı')
})

;(async () => {
  console.log('Okuyucu modu ve sesli okuma')
  for (const [name, fn] of checks) {
    await fn()
    console.log('  ok  ', name)
  }
  console.log('')
  console.log(`PASS — ${checks.length} okuyucu/TTS kontrolü geçti.`)
})().catch((err) => {
  console.error(err)
  process.exit(1)
})
