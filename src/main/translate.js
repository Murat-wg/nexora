'use strict'

const TARGETS = [
  { code: 'tr', name: 'Türkçe' },
  { code: 'en', name: 'English' },
  { code: 'de', name: 'Deutsch' },
  { code: 'fr', name: 'Français' }
]

// İngilizce <-> Türkçe temel sözlük ( kelime, karşılık ).
const WORD_PAIRS = [
  ['hello', 'merhaba'], ['hi', 'selam'], ['thanks', 'teşekkürler'], ['please', 'lütfen'],
  ['yes', 'evet'], ['no', 'hayır'], ['maybe', 'belki'], ['now', 'şimdi'],
  ['today', 'bugün'], ['tomorrow', 'yarın'], ['yesterday', 'dün'], ['morning', 'sabah'],
  ['evening', 'akşam'], ['night', 'gece'], ['day', 'gün'], ['week', 'hafta'],
  ['month', 'ay'], ['year', 'yıl'], ['time', 'zaman'], ['good', 'iyi'],
  ['bad', 'kötü'], ['great', 'harika'], ['nice', 'güzel'], ['big', 'büyük'],
  ['small', 'küçük'], ['new', 'yeni'], ['old', 'eski'], ['fast', 'hızlı'],
  ['slow', 'yavaş'], ['hot', 'sıcak'], ['cold', 'soğuk'], ['open', 'aç'],
  ['close', 'kapat'], ['start', 'başla'], ['stop', 'dur'], ['search', 'ara'],
  ['find', 'bul'], ['save', 'kaydet'], ['delete', 'sil'], ['remove', 'kaldır'],
  ['create', 'oluştur'], ['add', 'ekle'], ['edit', 'düzenle'], ['send', 'gönder'],
  ['receive', 'al'], ['read', 'oku'], ['write', 'yaz'], ['speak', 'konuş'],
  ['listen', 'dinle'], ['see', 'gör'], ['look', 'bak'], ['go', 'git'],
  ['come', 'gel'], ['run', 'koş'], ['walk', 'yürü'], ['work', 'çalış'],
  ['play', 'oynat'], ['book', 'kitap'], ['page', 'sayfa'], ['browser', 'tarayıcı'],
  ['internet', 'internet'], ['file', 'dosya'], ['folder', 'klasör'], ['password', 'şifre'],
  ['user', 'kullanıcı'], ['name', 'ad'], ['email', 'e-posta'], ['address', 'adres'],
  ['home', 'ev'], ['school', 'okul'], ['city', 'şehir'], ['country', 'ülke'],
  ['world', 'dünya'], ['life', 'hayat'], ['friend', 'arkadaş'], ['family', 'aile'],
  ['child', 'çocuk'], ['water', 'su'], ['food', 'yemek'], ['coffee', 'kahve'],
  ['tea', 'çay'], ['money', 'para'], ['price', 'fiyat'], ['free', 'ücretsiz'],
  ['help', 'yardım'], ['problem', 'sorun'], ['answer', 'cevap'], ['question', 'soru'],
  ['language', 'dil'], ['word', 'kelime'], ['text', 'metin'], ['translation', 'çeviri'],
  ['translate', 'çevir'], ['learn', 'öğren'], ['know', 'bil'], ['think', 'düşün'],
  ['need', 'ihtiyaç'], ['want', 'istemek'], ['like', 'beğen'], ['love', 'sev'],
  ['happy', 'mutlu'], ['sad', 'üzgün'], ['easy', 'kolay'], ['hard', 'zor'],
  ['right', 'doğru'], ['wrong', 'yanlış'], ['never', 'asla'], ['again', 'tekrar'],
  ['very', 'çok'], ['more', 'daha'], ['less', 'az'], ['here', 'burada'],
  ['there', 'orada'], ['all', 'tüm'], ['some', 'bazı']
]

const PHRASE_PAIRS = [
  ['thank you very much', 'çok teşekkür ederim'], ['thank you', 'teşekkür ederim'],
  ['thanks a lot', 'çok teşekkürler'], ['good morning', 'günaydın'],
  ['good afternoon', 'iyi günler'], ['good evening', 'iyi akşamlar'],
  ['good night', 'iyi geceler'], ['good luck', 'bol şans'],
  ['how are you', 'nasılsın'], ['what is your name', 'adın ne'],
  ['what time is it', 'saat kaç'], ['nice to meet you', 'tanışmak güzel'],
  ['see you later', 'görüşürüz'], ['see you', 'görüşürüz'],
  ['take care', 'kendine iyi bak'], ['excuse me', 'affedersiniz'],
  ['no problem', 'sorun değil'], ['you are welcome', 'bir şey değil'],
  ['well done', 'harika iş'], ['turn on', 'aç'], ['turn off', 'kapat'],
  ['log in', 'giriş yap'], ['log out', 'çıkış yap'], ['sign in', 'giriş yap'],
  ['sign out', 'çıkış yap'], ['new tab', 'yeni sekme'], ['search engine', 'arama motoru'],
  ['open file', 'dosya aç'], ['save file', 'dosyayı kaydet'],
  ['have a nice day', 'iyi günler']
]

// Birkaç Almanca/Fransızca karşılık: [en, de, fr, tr].
const SMALL_PAIRS = [
  ['hello', 'hallo', 'bonjour', 'merhaba'],
  ['thank you', 'danke', 'merci', 'teşekkür ederim'],
  ['thanks', 'danke', 'merci', 'teşekkürler'],
  ['please', 'bitte', "s'il vous plaît", 'lütfen'],
  ['yes', 'ja', 'oui', 'evet'],
  ['no', 'nein', 'non', 'hayır'],
  ['goodbye', 'auf wiedersehen', 'au revoir', 'hoşça kal'],
  ['good morning', 'guten morgen', 'bonjour', 'günaydın'],
  ['water', 'wasser', 'eau', 'su'],
  ['coffee', 'kaffee', 'café', 'kahve'],
  ['bread', 'brot', 'pain', 'ekmek'],
  ['book', 'buch', 'livre', 'kitap'],
  ['house', 'haus', 'maison', 'ev'],
  ['city', 'stadt', 'ville', 'şehir'],
  ['friend', 'freund', 'ami', 'arkadaş'],
  ['love', 'liebe', 'amour', 'sevgi']
]

const TR_HINTS = [
  've', 'bir', 'ile', 'bu', 'daha', 'nerede', 'ne', 'neden', 'merhaba', 'evet',
  'kapat', 'kaydet', 'sil', 'iyi', 'su', 'yemek', 'para', 'sorun', 'cevap',
  'soru', 'dil', 'kelime', 'metin', 'sayfa', 'aramak', 'bul', 'git', 'gel',
  'yaz', 'oku', 'bak', 'dur', 'yeni', 'eski', 'güzel', 'çok'
]

function normalizeTarget(target) {
  const value = String(target == null ? '' : target).toLowerCase()
  return TARGETS.some((item) => item.code === value) ? value : 'en'
}

function buildMap(rows, from, to) {
  const map = new Map()
  for (const row of rows) {
    const key = String(row[from] == null ? '' : row[from]).toLocaleLowerCase('tr')
    const value = String(row[to] == null ? '' : row[to])
    if (key && value && !map.has(key)) map.set(key, value)
  }
  return map
}

function mergeMaps(...maps) {
  const out = new Map()
  for (const map of maps) {
    for (const [key, value] of map) if (!out.has(key)) out.set(key, value)
  }
  return out
}

const WORD_MAPS = {
  tr: mergeMaps(buildMap(WORD_PAIRS, 0, 1), buildMap(SMALL_PAIRS, 0, 3), buildMap(SMALL_PAIRS, 1, 3), buildMap(SMALL_PAIRS, 2, 3)),
  en: mergeMaps(buildMap(WORD_PAIRS, 1, 0), buildMap(SMALL_PAIRS, 3, 0), buildMap(SMALL_PAIRS, 1, 0), buildMap(SMALL_PAIRS, 2, 0)),
  de: mergeMaps(buildMap(SMALL_PAIRS, 0, 1), buildMap(SMALL_PAIRS, 3, 1)),
  fr: mergeMaps(buildMap(SMALL_PAIRS, 0, 2), buildMap(SMALL_PAIRS, 3, 2))
}

const PHRASE_MAPS = {
  tr: mergeMaps(buildMap(PHRASE_PAIRS, 0, 1), buildMap(SMALL_PAIRS, 0, 3), buildMap(SMALL_PAIRS, 1, 3), buildMap(SMALL_PAIRS, 2, 3)),
  en: mergeMaps(buildMap(PHRASE_PAIRS, 1, 0), buildMap(SMALL_PAIRS, 3, 0), buildMap(SMALL_PAIRS, 1, 0), buildMap(SMALL_PAIRS, 2, 0)),
  de: mergeMaps(buildMap(SMALL_PAIRS, 0, 1), buildMap(SMALL_PAIRS, 3, 1)),
  fr: mergeMaps(buildMap(SMALL_PAIRS, 0, 2), buildMap(SMALL_PAIRS, 3, 2))
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const PHRASE_PATTERNS = {}
for (const lang of Object.keys(PHRASE_MAPS)) {
  PHRASE_PATTERNS[lang] = [...PHRASE_MAPS[lang].entries()]
    .sort((a, b) => b[0].length - a[0].length)
    .map(([key, value]) => ({
      re: new RegExp(`(?<![\\p{L}])${escapeRegExp(key).replace(/ /g, '\\s+')}(?![\\p{L}])`, 'giu'),
      value
    }))
}

/** Kaynak kelimenin büyük/küçük harf düzenini çeviriye uyarlar. */
function matchCase(replacement, original) {
  if (original.length > 1 && original === original.toLocaleUpperCase('tr')) {
    return replacement.toLocaleUpperCase('tr')
  }
  const first = original.charAt(0)
  if (first && first === first.toLocaleUpperCase('tr') && first !== first.toLocaleLowerCase('tr')) {
    return replacement.charAt(0).toLocaleUpperCase('tr') + replacement.slice(1)
  }
  return replacement
}

function isHttps(value) {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

/* Uzak çeviri yanıtından JSON dizisini ayıklar. Model kod bloğu veya
   açıklama eklediyse ilk `[` ile son `]` arasındaki bölüm denenir. */
function parseJsonArray(content) {
  if (typeof content !== 'string') return null
  let body = content.trim()
  if (!body) return null
  body = body.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()
  const first = body.indexOf('[')
  const last = body.lastIndexOf(']')
  const candidate = first >= 0 && last > first ? body.slice(first, last + 1) : body
  try {
    const value = JSON.parse(candidate)
    return Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

/* Metinleri sırayı bozmadan parçalara ayırır; her parça tek istekte gider. */
function splitBatches(values, maxItems = 30, maxChars = 3500) {
  const list = Array.isArray(values) ? values : []
  const batches = []
  let current = null
  for (let index = 0; index < list.length; index += 1) {
    const text = typeof list[index] === 'string' ? list[index] : ''
    const size = text.length
    const wouldOverflow = current && (
      current.texts.length >= maxItems ||
      current.chars + size > maxChars
    )
    if (!current || wouldOverflow) {
      current = { start: index, texts: [], chars: 0 }
      batches.push(current)
    }
    current.texts.push(text)
    current.chars += size
  }
  return batches
}

/** Yerel sözlük ve isteğe bağlı OpenAI uyumlu çeviri servisi. */
class Translator {
  constructor(store) {
    this.store = store
  }

  languages() {
    return TARGETS.map((item) => ({ ...item }))
  }

  detect(text) {
    try {
      const value = String(text == null ? '' : text)
      if (/[ğüşıöçĞÜŞİÖÇ]/.test(value)) return 'tr'
      const words = ` ${value.toLocaleLowerCase('tr').replace(/[^\p{L}]+/gu, ' ').trim()} `
      if (!words.trim()) return 'en'
      for (const hint of TR_HINTS) {
        if (words.includes(` ${hint} `)) return 'tr'
      }
      return 'en'
    } catch {
      return 'en'
    }
  }

  /** Bilinmeyen kelimeler olduğu gibi kalır. */
  localTranslate(text, target) {
    try {
      const lang = normalizeTarget(target)
      let out = String(text == null ? '' : text)
      for (const item of PHRASE_PATTERNS[lang]) {
        out = out.replace(item.re, (match) => matchCase(item.value, match))
      }
      const words = WORD_MAPS[lang]
      return out.replace(/[\p{L}]+/gu, (word) => {
        const translated = words.get(word.toLocaleLowerCase('tr'))
        return translated ? matchCase(translated, word) : word
      })
    } catch {
      return String(text == null ? '' : text)
    }
  }

  _settings() {
    try {
      const settings = this.store.get('settings', {})
      return settings && typeof settings === 'object' ? settings : {}
    } catch {
      return {}
    }
  }

  /* HTTPS uç noktası yapılandırılmışsa döndürür; değilse null (yerel). */
  _endpointConfig() {
    const settings = this._settings()
    const endpoint = typeof settings.translationEndpoint === 'string'
      ? settings.translationEndpoint.trim()
      : ''
    // Güvensiz adreslere hiçbir metin gönderilmez.
    if (!endpoint || !isHttps(endpoint)) return null
    const key = typeof settings.translationKey === 'string' ? settings.translationKey.trim() : ''
    const model = typeof settings.translationModel === 'string' && settings.translationModel.trim()
      ? settings.translationModel.trim()
      : 'gpt-4o-mini'
    return { endpoint, key, model }
  }

  async _request(cfg, messages, signal) {
    let net = null
    try {
      const electron = require('electron')
      if (electron && typeof electron === 'object') net = electron.net
    } catch { /* Electron yok */ }
    if (!net || typeof net.fetch !== 'function') throw new Error('endpoint-yok')
    const headers = { 'content-type': 'application/json' }
    if (cfg.key) headers.authorization = `Bearer ${cfg.key}`
    const response = await net.fetch(cfg.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: cfg.model, messages, temperature: 0 }),
      signal
    })
    if (!response || !response.ok) throw new Error('endpoint-durum')
    const data = await response.json()
    const content = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : ''
    if (typeof content !== 'string' || !content) throw new Error('cevap-bos')
    return content
  }

  async translate(text, target, opts = {}) {
    const value = typeof text === 'string' ? text : ''
    const lang = normalizeTarget(target)
    const cfg = this._endpointConfig()

    if (!cfg) {
      try {
        return { ok: true, text: this.localTranslate(value, lang), provider: 'local' }
      } catch {
        return { ok: false, text: '', provider: 'local', error: 'Yerel çeviri başarısız' }
      }
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20000)
    try {
      const source = opts && typeof opts.source === 'string' ? opts.source : this.detect(value)
      const content = await this._request(cfg, [
        {
          role: 'system',
          content: `Translate the user's text from ${source} to ${lang}. Return only the translated text.`
        },
        { role: 'user', content: value }
      ], controller.signal)
      return { ok: true, text: content, provider: 'endpoint' }
    } catch (err) {
      const aborted = err && (err.name === 'AbortError' || err.name === 'TimeoutError')
      return {
        ok: false,
        text: '',
        provider: 'endpoint',
        error: aborted ? 'Çeviri zaman aşımına uğradı' : 'Çeviri servisi yanıt vermedi'
      }
    } finally {
      clearTimeout(timer)
    }
  }

  /* Tam sayfa çevirisi için toplu çeviri: sıra ve öğe sayısı korunur.
     Uç nokta yoksa her metin yerel sözlükle çevrilir (ağ çağrısı yok). */
  async translateBatch(texts, target) {
    const values = Array.isArray(texts) ? texts.map((text) => (typeof text === 'string' ? text : '')) : []
    const lang = normalizeTarget(target)
    const cfg = this._endpointConfig()

    if (!cfg) {
      try {
        return { ok: true, texts: values.map((value) => this.localTranslate(value, lang)), provider: 'local' }
      } catch {
        return { ok: false, texts: [], provider: 'local', error: 'Yerel çeviri başarısız' }
      }
    }
    if (!values.length) return { ok: true, texts: [], provider: 'endpoint' }

    const out = new Array(values.length)
    const batches = splitBatches(values)
    const source = this.detect(values.join(' '))
    try {
      for (const batch of batches) {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 20000)
        let content
        try {
          content = await this._request(cfg, [
            {
              role: 'system',
              content: `Translate every string in the JSON array from ${source} to ${lang}. ` +
                'Keep the same order and the same number of items; do not merge or split items. ' +
                'Return ONLY a JSON array of translated strings, without explanations or code fences.'
            },
            { role: 'user', content: JSON.stringify(batch.texts) }
          ], controller.signal)
        } finally {
          clearTimeout(timer)
        }
        const parsed = parseJsonArray(content)
        if (!parsed || parsed.length !== batch.texts.length) throw new Error('cevap-bicim')
        for (let index = 0; index < batch.texts.length; index += 1) {
          const value = parsed[index]
          out[batch.start + index] = typeof value === 'string' ? value : String(value == null ? '' : value)
        }
      }
      return { ok: true, texts: out, provider: 'endpoint' }
    } catch (err) {
      const aborted = err && (err.name === 'AbortError' || err.name === 'TimeoutError')
      return {
        ok: false,
        texts: [],
        provider: 'endpoint',
        error: aborted ? 'Çeviri zaman aşımına uğradı' : 'Çeviri servisi yanıt vermedi'
      }
    }
  }
}

module.exports = { Translator, TARGETS, normalizeTarget, splitBatches, parseJsonArray }
