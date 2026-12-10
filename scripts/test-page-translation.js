'use strict'

/* Tam sayfa çeviri sözleşmesi.
 * Enjekte edilen betiklerin korumalarını, toplu çeviri yardımcılarını,
 * menü/kısayol/arayüz bağlantılarını ve gizlilik varsayılanını denetler.
 *      npm run test:page-translation
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const {
  Translator,
  TARGETS,
  normalizeTarget,
  splitBatches,
  parseJsonArray
} = require(path.join(root, 'src', 'main', 'translate'))
const pageTranslate = require(path.join(root, 'src', 'main', 'page-translate'))
const { Store } = require(path.join(root, 'src', 'main', 'store'))

const win = read('src', 'main', 'browser-window.js')
const store = read('src', 'main', 'store.js')
const shortcuts = read('src', 'main', 'shortcuts.js')
const settings = read('src', 'pages', 'settings.js')
const renderer = read('src', 'renderer', 'app.js')
const styles = read('src', 'renderer', 'styles.css')
const translatePage = read('src', 'pages', 'translate.html')

const checks = []
function check(name, fn) {
  checks.push([name, fn])
}
function has(text, re, label) {
  assert.ok(re.test(text), `eşleşmedi: ${label || String(re)}`)
}

const translator = new Translator({ get: () => ({}) })
const missingTranslator = {}

check('ayar varsayılanı ve dil listesi tanımlı', () => {
  has(store, /pageTranslateTarget: 'tr'/, 'varsayılan hedef')
  const codes = TARGETS.map((item) => item.code)
  for (const code of ['tr', 'en', 'de', 'fr']) assert.ok(codes.includes(code), `dil yok: ${code}`)
  assert.equal(normalizeTarget('DE'), 'de')
  assert.equal(normalizeTarget('xx'), 'en')
})

check('eski profil ayarları yeni varsayılanlarla birleşiyor', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-store-'))
  const file = path.join(dir, 'store.json')
  fs.writeFileSync(file, JSON.stringify({ settings: { theme: 'dark' } }), 'utf8')
  const instance = new Store(file, {
    settings: { theme: 'light', pageTranslateTarget: 'tr', tabSleepMinutes: 5 }
  })
  assert.equal(instance.get('settings').theme, 'dark')
  assert.equal(instance.get('settings').pageTranslateTarget, 'tr')
  assert.equal(instance.get('settings').tabSleepMinutes, 5)
  fs.rmSync(dir, { recursive: true, force: true })
})

check('yerel çeviri sözlüğü çalışıyor ve ağ gerektirmiyor', async () => {
  const single = await translator.translate('hello world', 'tr')
  assert.equal(single.ok, true)
  assert.equal(single.provider, 'local')
  assert.match(single.text, /merhaba/i)
  /* http:// uç noktası reddedilir; yerel çeviriye düşer. */
  const insecure = new Translator({ get: () => ({ translationEndpoint: 'http://ornek.test/v1' }) })
  const result = await insecure.translateBatch(['hello', 'good morning'], 'tr')
  assert.equal(result.ok, true)
  assert.equal(result.provider, 'local')
})

check('toplu çeviri sırayı ve öğe sayısını koruyor', async () => {
  const result = await translator.translateBatch(['hello world', 'good morning', '123'], 'tr')
  assert.equal(result.ok, true)
  assert.equal(result.provider, 'local')
  assert.equal(result.texts.length, 3)
  assert.match(result.texts[0], /merhaba/i)
  assert.match(result.texts[1], /günaydın/i)
  assert.equal(result.texts[2], '123')
})

check('uç nokta yapılandırması yalnızca https kabul ediyor', () => {
  const secure = new Translator({
    get: () => ({ translationEndpoint: 'https://ornek.test/v1', translationKey: 'k', translationModel: '' })
  })._endpointConfig()
  assert.ok(secure)
  assert.equal(secure.endpoint, 'https://ornek.test/v1')
  assert.equal(secure.model, 'gpt-4o-mini')
  const insecure = new Translator({
    get: () => ({ translationEndpoint: 'http://ornek.test/v1' })
  })._endpointConfig()
  assert.equal(insecure, null)
})

check('istek parçalama sınırları ve başlangıç indeksleri doğru', () => {
  const byItems = splitBatches(['a', 'b', 'c', 'd', 'e'], 2, 100)
  assert.equal(byItems.length, 3)
  assert.deepEqual(byItems.map((batch) => batch.start), [0, 2, 4])
  const byChars = splitBatches(['aaaa', 'bbbb', 'cc'], 10, 6)
  assert.equal(byChars.length, 2)
  assert.deepEqual(byChars.map((batch) => batch.start), [0, 1])
  assert.deepEqual(byChars[1].texts, ['bbbb', 'cc'])
})

check('JSON dizi ayrıştırıcısı kod bloğu ve açıklamayı tolere ediyor', () => {
  assert.deepEqual(parseJsonArray('```json\n["a", "b"]\n```'), ['a', 'b'])
  assert.deepEqual(parseJsonArray('İşte çeviri: ["x", "y"] umarım olur'), ['x', 'y'])
  assert.equal(parseJsonArray('metin yok'), null)
  assert.equal(parseJsonArray('{"a":1}'), null)
})

check('çevrilebilir metin filtresi sayı ve sembolleri atlıyor', () => {
  assert.equal(pageTranslate.isTranslatableText('12345'), false)
  assert.equal(pageTranslate.isTranslatableText('...'), false)
  assert.equal(pageTranslate.isTranslatableText(''), false)
  assert.equal(pageTranslate.isTranslatableText('a'), false)
  assert.equal(pageTranslate.isTranslatableText('hello'), true)
  assert.equal(pageTranslate.isTranslatableText('çok güzel'), true)
})

check('toplama betiği kod/medya öğelerini atlıyor ve düğümleri kaydediyor', () => {
  const script = pageTranslate.COLLECT_SCRIPT
  for (const tag of ['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE', 'IFRAME']) {
    assert.ok(script.includes(tag), `atlama listesinde yok: ${tag}`)
  }
  has(script, /__nexoraPageTranslate/, 'durum kaydı')
  has(script, /NodeFilter\.SHOW_TEXT/, 'metin düğümleri')
  has(script, /\\p\{L\}/, 'harf sınıfı kaçışı korunmuş')
  has(script, new RegExp(String(pageTranslate.MAX_NODES)), 'düğüm sınırı')
  has(script, /isContentEditable/, 'düzenlenebilir alan koruması')
  has(script, /translate.*no/, 'translate=no koruması')
})

check('uygulama betiği özgün değerleri saklıyor ve boşlukları koruyor', () => {
  const script = pageTranslate.buildApplyScript({
    items: [{ id: 3, text: 'merhaba' }],
    title: 'Başlık',
    provider: 'local'
  }, 'tr')
  has(script, /state\.original\.set\(node, before\)/, 'özgün kayıt')
  has(script, /match\(\/\^\\s\*\/\)/, 'baştaki boşluk')
  has(script, /isConnected/, 'kopuk düğüm koruması')
  has(script, /"id":3/, 'öğe kimliği')
  has(script, /"title":"Başlık"/, 'başlık')
  has(script, /"target":"tr"/, 'hedef dil')
})

check('uygulama betiği satır ayırıcılarını kaçışlıyor', () => {
  const literal = pageTranslate.jsLiteral({ text: 'a\u2028b\u2029c' })
  assert.ok(!literal.includes('\u2028'), 'U+2028 kaçışlanmadı')
  assert.ok(!literal.includes('\u2029'), 'U+2029 kaçışlanmadı')
  assert.deepEqual(JSON.parse(literal), { text: 'a\u2028b\u2029c' })
})

check('geri yükleme betiği metni, başlığı ve dil etiketini geri getiriyor', () => {
  const script = pageTranslate.RESTORE_SCRIPT
  has(script, /node\.nodeValue = value/, 'metin geri yükleme')
  has(script, /document\.title = state\.titleOriginal/, 'başlık geri yükleme')
  has(script, /setAttribute\('lang', state\.documentLang\)/, 'dil geri yükleme')
  has(script, /removeAttribute\('data-nexora-translated'\)/, 'işaret temizliği')
  has(script, /window\.__nexoraPageTranslate = null/, 'durum temizliği')
})

check('durum betiği çeviri sayısını ve hedefi bildiriyor', () => {
  const script = pageTranslate.STATE_SCRIPT
  has(script, /translated: false/, 'başlangıç durumu')
  has(script, /state\.original\.size/, 'öğe sayısı')
  has(script, /state\.target \|\| null/, 'hedef dil')
})

check('enjekte edilen betikler sözdizimi hatası içermiyor', () => {
  const scripts = {
    COLLECT: pageTranslate.COLLECT_SCRIPT,
    RESTORE: pageTranslate.RESTORE_SCRIPT,
    STATE: pageTranslate.STATE_SCRIPT,
    APPLY: pageTranslate.buildApplyScript({ items: [{ id: 0, text: 'merhaba' }], title: 'Başlık' }, 'tr')
  }
  for (const [name, script] of Object.entries(scripts)) {
    assert.doesNotThrow(() => Function(script), `derlenemedi: ${name}`)
  }
})

check('toplanan metinler filtreleniyor, başlık ilk sırada çevriliyor', async () => {
  const result = await pageTranslate.translateCollected(translator, {
    nodes: [
      { id: 0, text: 'hello world' },
      { id: 1, text: '123' },
      { id: 2, text: '  good morning  ' }
    ],
    title: 'thank you'
  }, 'tr')
  assert.equal(result.ok, true)
  assert.equal(result.provider, 'local')
  assert.equal(result.title, 'teşekkür ederim')
  assert.deepEqual(result.items.map((item) => item.id), [0, 2])
})

check('toplama sonucu boşsa çeviri sessizce boş döner', async () => {
  const result = await pageTranslate.translateCollected(translator, { nodes: [], title: '' }, 'tr')
  assert.equal(result.ok, true)
  assert.equal(result.items.length, 0)
  assert.equal(result.title, '')
})

check('çeviri servisi yoksa Türkçe hata döner', async () => {
  const result = await pageTranslate.translateCollected(missingTranslator, {
    nodes: [{ id: 0, text: 'hello' }],
    title: ''
  }, 'tr')
  assert.equal(result.ok, false)
  assert.match(result.error, /kullanılamıyor/i)
})

check('eksik uzak yanıt uygulanmadan reddediliyor', async () => {
  const broken = { translateBatch: async () => ({ ok: true, texts: ['tek'], provider: 'endpoint' }) }
  const result = await pageTranslate.translateCollected(broken, {
    nodes: [{ id: 0, text: 'hello' }, { id: 1, text: 'world' }],
    title: ''
  }, 'tr')
  assert.equal(result.ok, false)
  assert.match(result.error, /eksik/i)
})

check('pencere çeviri yollarını, menüyü ve durum alanlarını sunuyor', () => {
  has(win, /async translatePage\(target\) \{/, 'translatePage')
  has(win, /async restorePageTranslation\(opts = \{\}\) \{/, 'restorePageTranslation')
  has(win, /COLLECT_SCRIPT/, 'toplama bağı')
  has(win, /RESTORE_SCRIPT/, 'geri yükleme bağı')
  has(win, /'Sayfayı çevir'/, 'menü girdisi')
  has(win, /'Özgün sayfayı göster'/, 'geri dönüş girdisi')
  has(win, /Ctrl\+Alt\+Shift\+T/, 'hızlandırıcı')
  has(win, /translated: !!tab\.translated/, 'durum alanı')
  has(win, /translateTarget: tab\.translateTarget \|\| null/, 'hedef alanı')
  has(win, /tab\.translated = false[\s\S]{0,200}tab\.translateTarget = null/, 'gezinme sıfırlaması')
  has(win, /Sayfa yüklenirken çevrilemez/, 'yükleme koruması')
  has(win, /sleeping = true[\s\S]{0,260}tab\.translated = false/, 'uyku sıfırlaması')
})

check('kısayol Shift+T ile etkin sayfayı çeviriyor', () => {
  has(shortcuts, /if \(key === 't'\) \{\s*if \(shift\) return call\('translatePage'\)/, 'shift dalı')
})

check('ayarlar sayfasında hedef dil seçimi var', () => {
  has(settings, /selectControl\('pageTranslateTarget'/, 'seçim')
  has(settings, /\['tr', 'Türkçe'\]/, 'Türkçe seçeneği')
})

check('sekme çubuğu çevrilmiş sayfa rozeti gösteriyor', () => {
  has(renderer, /class="translate-badge"/, 'rozet')
  has(renderer, /classList\.toggle\('translated', !!tab\.translated\)/, 'sınıf')
  has(styles, /\.tab\.translated \.translate-badge \{/, 'css')
})

check('çeviri sayfası sayfa çevirisini ve kısayolu anlatıyor', () => {
  has(translatePage, /Sayfayı çevir/, 'menü yolu')
  has(translatePage, /Ctrl\+Alt\+Shift\+T/, 'kısayol')
})

;(async () => {
  console.log('Tam sayfa çeviri denetimi')
  for (const [name, fn] of checks) {
    await fn()
    console.log('  ok  ', name)
  }
  console.log('')
  console.log(`PASS — ${checks.length} sayfa çevirisi kontrolü geçti.`)
})().catch((err) => {
  console.error(err)
  process.exit(1)
})
