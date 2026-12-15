'use strict'

/* 10+ dil desteği sözleşmesi: 12 arayüz dili (tr, en, de, fr, es, it, pt, ru,
 * ar, ja, zh, ko), eksiksiz sözlük kapsaması, strings.json ↔ i18n.js eşliği,
 * dil kodu normalizasyonu, geri düşüş zinciri, RTL yönü ve ayarlar seçicisi.
 *      npm run test:i18n-languages
 */

const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const shared = require(path.join(root, 'src', 'pages', 'shared', 'i18n'))
const mainI18n = require(path.join(root, 'src', 'main', 'i18n'))
const strings = JSON.parse(read('src', 'pages', 'shared', 'strings.json'))
const i18nSource = read('src', 'pages', 'shared', 'i18n.js')
const settingsUi = read('src', 'pages', 'settings.js')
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

const EXPECTED = ['tr', 'en', 'de', 'fr', 'es', 'it', 'pt', 'ru', 'ar', 'ja', 'zh', 'ko']

check('en az 10 dil var ve Almanca/Fransızca dahil', () => {
  const langs = Object.keys(shared.dictionary)
  assert.ok(langs.length >= 10, `dil sayısı ${langs.length}`)
  assert.equal(langs.length, 12)
  for (const code of EXPECTED) assert.ok(langs.includes(code), `eksik dil: ${code}`)
  assert.deepEqual([...shared.languages].sort(), [...EXPECTED].sort())
  assert.equal(mainI18n.languages.length, 12)
})

check('her dil Türkçe sözlükteki tüm anahtarları eksiksiz çeviriyor', () => {
  const keys = Object.keys(strings.tr)
  assert.ok(keys.length >= 85)
  for (const code of EXPECTED) {
    const table = strings[code]
    assert.ok(table && typeof table === 'object', `tablo yok: ${code}`)
    assert.deepEqual(Object.keys(table), keys, `${code} anahtar sırası/kümesi farklı`)
    for (const key of keys) {
      assert.equal(typeof table[key], 'string', `${code}.${key} metin değil`)
      assert.ok(table[key].trim().length > 0, `${code}.${key} boş`)
    }
    /* Yeni eklenen diller İngilizce/Türkçe kopyası olmamalı (teknik adlar hariç). */
    if (!['tr', 'en'].includes(code)) {
      const translated = keys.filter((k) => !['webgpu', 'httpsFirst'].includes(k))
      const sameAsEn = translated.filter((k) => table[k] === strings.en[k]).length
      assert.ok(sameAsEn <= 12, `${code}: çok fazla çevrilmemiş metin (${sameAsEn})`)
    }
  }
  for (const key of ['verticalTabs', 'httpsFirst', 'memorySaver', 'readerTts']) {
    assert.ok(strings.tr[key], `yeni anahtar yok: ${key}`)
    for (const code of EXPECTED) assert.ok(strings[code][key], `${code}.${key} eksik`)
  }
})

check('i18n.js gömülü sözlüğü strings.json ile birebir aynı', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(shared.dictionary)), strings)
  const start = i18nSource.indexOf('  const dictionary = ')
  const end = i18nSource.indexOf('  const ATTRS = ')
  assert.ok(start > 0 && end > start, 'gömülü sözlük bulunamadı')
  const literal = i18nSource.slice(start + '  const dictionary = '.length, end).trim()
  const inline = JSON.parse(literal)
  assert.deepEqual(inline, strings)
})

check('dil kodu normalizasyonu bölge eklerini taban koda indiriyor', () => {
  const cases = {
    tr: 'tr',
    'tr-TR': 'tr',
    en: 'en',
    'en-US': 'en',
    'DE-de': 'de',
    'fr-CA': 'fr',
    es: 'es',
    'it-IT': 'it',
    'pt_BR': 'pt',
    'ru-RU': 'ru',
    'ar-EG': 'ar',
    'ja-JP': 'ja',
    'zh-CN': 'zh',
    'zh-TW': 'zh',
    'ko-KR': 'ko',
    bilinmeyen: 'tr',
    '': 'tr',
    null: 'tr'
  }
  for (const [input, expected] of Object.entries(cases)) {
    assert.equal(shared.normalize(input), expected, `shared.normalize(${JSON.stringify(input)})`)
    assert.equal(mainI18n.normalize(input), expected, `main.normalize(${JSON.stringify(input)})`)
  }
})

check('main süreç çeviri ve geri düşüş zinciri çalışıyor', () => {
  assert.equal(mainI18n.t('settings', 'de'), 'Einstellungen')
  assert.equal(mainI18n.t('settings', 'fr'), 'Paramètres')
  assert.equal(mainI18n.t('settings', 'de-DE'), 'Einstellungen')
  assert.equal(mainI18n.t('settings', 'es'), 'Configuración')
  assert.equal(mainI18n.t('settings', 'ja'), '設定')
  assert.equal(mainI18n.t('settings', 'bilinmeyen'), 'Ayarlar')
  assert.equal(mainI18n.t('bilinmeyen-anahtar', 'de'), 'bilinmeyen-anahtar')
  assert.equal(mainI18n.language({ language: 'pt-BR' }), 'pt')
  assert.deepEqual(mainI18n.translateObject(['settings', 'bilinmeyen'], 'de'), ['Einstellungen', 'bilinmeyen'])
  assert.equal(mainI18n.hasKey('verticalTabs', 'ko'), true)
})

check('arayüz çevirisi ve Arapça sağdan sola yön', () => {
  const el = { lang: '', dir: '' }
  const saved = global.document
  const savedT = global.NexoraI18n
  try {
    global.document = { documentElement: el }
    global.window = { NexoraI18n: shared }
    shared.apply(null, 'ar')
    assert.equal(el.lang, 'ar')
    assert.equal(el.dir, 'rtl')
    shared.apply(null, 'de')
    assert.equal(el.lang, 'de')
    assert.equal(el.dir, 'ltr')
    assert.equal(shared.isRTL('ar'), true)
    assert.equal(shared.isRTL('ar-EG'), true)
    assert.equal(shared.isRTL('de'), false)
    assert.equal(shared.setLanguage('fr-FR'), 'fr')
    assert.equal(shared.t('save'), 'Enregistrer')
    assert.equal(shared.t('readerTts'), 'Lecture vocale')
  } finally {
    global.document = saved
    global.NexoraI18n = savedT
    shared.setLanguage('tr')
  }
  has(i18nSource, /RTL_LANGUAGES\s*=\s*\{\s*ar:\s*true\s*\}/, 'RTL dili')
  has(i18nSource, /document\.documentElement\.dir = RTL_LANGUAGES\[code\] \? 'rtl' : 'ltr'/, 'yön ataması')
})

check('ayarlar dil seçicisi 12 dili ve yön uygulamasını içeriyor', () => {
  for (const code of EXPECTED) {
    has(settingsUi, new RegExp(`\\['${code}',\\s*'[^']+'\\]`), `seçenek: ${code}`)
  }
  for (const name of ['Deutsch', 'Français', 'Español', 'Italiano', 'Português', 'Русский', 'العربية', '日本語', '中文', '한국어']) {
    has(settingsUi, new RegExp(name), `yerel ad: ${name}`)
  }
  has(settingsUi, /i18n\.applyDirection\(select\.value\)/, 'dil değişiminde yön')
})

check('belgeler ve test hattı güncel', () => {
  has(readme, /Çoklu dil desteği|10\+ dil|12 arayüz dili/, 'README dil bölümü')
  has(readme, /test:i18n-languages/, 'README test satırı')
  has(pkg, /"test:i18n-languages":\s*"node scripts\/test-i18n-languages\.js"/, 'package script')
  has(ci, /test-i18n-languages\.js/, 'CI adımı')
})

;(async () => {
  console.log('Çoklu dil desteği')
  for (const [name, fn] of checks) {
    await fn()
    console.log('  ok  ', name)
  }
  console.log('')
  console.log(`PASS — ${checks.length} çoklu dil kontrolü geçti.`)
})().catch((err) => {
  console.error(err)
  process.exit(1)
})
