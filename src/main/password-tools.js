'use strict'

/**
 * Parola üretimi, güç tahmini ve Have I Been Pwned k-anonimlik denetimi.
 *
 * Üretim tamamen yereldir. Sızıntı denetiminde yalnızca SHA-1 özetinin ilk
 * beş onaltılık karakteri HTTPS üzerinden gönderilir; parola ve özetin kalanı
 * cihazdan çıkmaz.
 */

const crypto = require('node:crypto')

const MIN_LENGTH = 8
const MAX_LENGTH = 128
const DEFAULT_LENGTH = 20
const MAX_PASSWORD_LENGTH = 1024
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const BREACH_ENDPOINT = 'https://api.pwnedpasswords.com/range/'
const AMBIGUOUS = /[Il1O0o]/g

const CHAR_SETS = {
  lower: 'abcdefghijklmnopqrstuvwxyz',
  upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  digits: '0123456789',
  symbols: '!@#$%^&*()-_=+[]{};:,.?/'
}

const COMMON_PASSWORDS = new Set([
  '1234', '12345', '123456', '1234567', '12345678', '123456789',
  '1234567890', '111111', '000000', '121212', '654321', 'abc123',
  'password', 'password1', 'passw0rd', 'qwerty', 'qwerty123', 'qwertyuiop',
  'admin', 'admin123', 'welcome', 'letmein', 'monkey', 'dragon',
  'football', 'baseball', 'master', 'sunshine', 'princess', 'iloveyou',
  'trustno1', 'whatever', 'shadow', 'superman', 'batman', 'michael',
  'mustang', 'harley', 'hunter', 'ranger', 'buster', 'soccer',
  'şifre', 'parola', 'merhaba', 'istanbul', 'galatasaray', 'fenerbahçe',
  'beşiktaş', 'trabzonspor', 'ankara', 'izmir'
])

function selectedSets(options) {
  const source = options && typeof options === 'object' ? options : {}
  const avoidAmbiguous = source.avoidAmbiguous !== false
  const sets = []
  for (const key of ['lower', 'upper', 'digits', 'symbols']) {
    if (source[key] === false) continue
    const chars = avoidAmbiguous ? CHAR_SETS[key].replace(AMBIGUOUS, '') : CHAR_SETS[key]
    if (chars) sets.push({ key, chars })
  }
  return sets
}

function randomIndex(randomInt, size) {
  if (!Number.isInteger(size) || size <= 0) return 0
  /* crypto.randomInt üst sınırı dışlar; modulo yanlılığı oluşmaz. */
  return randomInt(0, size)
}

function shuffle(values, randomInt) {
  for (let index = values.length - 1; index > 0; index -= 1) {
    const swap = randomIndex(randomInt, index + 1)
    const value = values[index]
    values[index] = values[swap]
    values[swap] = value
  }
  return values
}

/**
 * Kriptografik rastgele parola üretir. Seçilen her karakter kümesinden en az
 * bir karakter garanti edilir; kalan karakterler tüm kümelerden seçilir.
 */
function generatePassword(options = {}, deps = {}) {
  const source = options && typeof options === 'object' ? options : {}
  const length = source.length === undefined ? DEFAULT_LENGTH : Number(source.length)
  if (!Number.isInteger(length)) {
    return { ok: false, password: '', error: 'Uzunluk tam sayı olmalı' }
  }
  if (length < MIN_LENGTH || length > MAX_LENGTH) {
    return { ok: false, password: '', error: `Uzunluk ${MIN_LENGTH}–${MAX_LENGTH} arasında olmalı` }
  }

  const sets = selectedSets(source)
  if (!sets.length) {
    return { ok: false, password: '', error: 'En az bir karakter kümesi seçilmeli' }
  }
  if (length < sets.length) {
    return { ok: false, password: '', error: `Seçili kümeler için uzunluk en az ${sets.length} olmalı` }
  }

  const randomInt = typeof deps.randomInt === 'function' ? deps.randomInt : crypto.randomInt
  const all = sets.map((set) => set.chars).join('')
  const chars = sets.map((set) => set.chars[randomIndex(randomInt, set.chars.length)])
  while (chars.length < length) {
    chars.push(all[randomIndex(randomInt, all.length)])
  }
  shuffle(chars, randomInt)

  return {
    ok: true,
    password: chars.join(''),
    length,
    classes: sets.map((set) => set.key)
  }
}

/** Parolanın karakter çeşitliliğine göre yaklaşık entropi ve Türkçe etiket. */
function estimateStrength(password) {
  const value = typeof password === 'string' ? password : String(password == null ? '' : password)
  if (!value) {
    return { score: 0, label: 'yok', bits: 0, length: 0, pool: 0, common: false }
  }
  const normalized = value.trim().toLocaleLowerCase('tr')
  if (COMMON_PASSWORDS.has(normalized)) {
    return { score: 0, label: 'çok zayıf', bits: 0, length: value.length, pool: 0, common: true }
  }
  /* Aynı karakterin tekrarı gerçek entropiyi olduğundan büyük gösterir. */
  if (/^(.)\1+$/.test(value)) {
    return { score: 0, label: 'çok zayıf', bits: 0, length: value.length, pool: 1, common: false }
  }

  let pool = 0
  if (/[a-zçğıöşü]/.test(value)) pool += 29
  if (/[A-ZÇĞİÖŞÜ]/.test(value)) pool += 29
  if (/[0-9]/.test(value)) pool += 10
  if (/[^A-Za-z0-9ÇĞİÖŞÜçğıöşü]/.test(value)) pool += 32
  if (!pool) pool = 1

  const bits = Math.round(value.length * Math.log2(pool))
  let score = 0
  let label = 'çok zayıf'
  if (bits >= 85) {
    score = 4
    label = 'çok güçlü'
  } else if (bits >= 65) {
    score = 3
    label = 'güçlü'
  } else if (bits >= 45) {
    score = 2
    label = 'orta'
  } else if (bits >= 28) {
    score = 1
    label = 'zayıf'
  }
  return { score, label, bits, length: value.length, pool, common: false }
}

function sha1Hex(value) {
  return crypto.createHash('sha1').update(String(value), 'utf8').digest('hex')
}

/** HIBP yanıtındaki `ÖNEK:KULLANIM` satırlarından istenen öneki bulur. */
function parseBreachResponse(body, suffix) {
  const wanted = String(suffix == null ? '' : suffix).trim().toUpperCase()
  if (!wanted) return 0
  for (const line of String(body == null ? '' : body).split(/\r?\n/)) {
    const row = line.trim()
    if (!row) continue
    const separator = row.indexOf(':')
    if (separator <= 0) continue
    if (row.slice(0, separator).trim().toUpperCase() !== wanted) continue
    const count = Number(row.slice(separator + 1).trim())
    return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
  }
  return 0
}

function breachError(message) {
  return { ok: false, count: 0, error: message || 'Sızıntı denetimi yapılamadı' }
}

/**
 * Parolayı HIBP k-anonimlik aralığıyla denetler.
 * `options.endpoint` yalnızca testler için özelleştirilebilir; yine de HTTPS
 * zorunludur. Parola hiçbir koşulda istek gövdesine/URL'sine yazılmaz.
 */
async function checkPasswordBreach(password, options = {}) {
  if (typeof password !== 'string' || !password) {
    return breachError('Parola gerekli')
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return breachError('Parola çok uzun')
  }

  const source = options && typeof options === 'object' ? options : {}
  let base
  try {
    base = new URL(String(source.endpoint || BREACH_ENDPOINT))
  } catch {
    return breachError('Geçersiz sızıntı servisi adresi')
  }
  if (base.protocol !== 'https:' || !base.hostname) {
    return breachError('Sızıntı servisi yalnızca HTTPS olabilir')
  }
  if (base.username || base.password) {
    return breachError('Sızıntı servisi adresinde kimlik bilgisi olamaz')
  }
  if (!base.pathname.endsWith('/')) base.pathname += '/'

  const digest = sha1Hex(password).toUpperCase()
  const prefix = digest.slice(0, 5)
  const suffix = digest.slice(5)
  const url = new URL(prefix, base)

  const fetchImpl = typeof source.fetchImpl === 'function'
    ? source.fetchImpl
    : (typeof fetch === 'function' ? fetch : null)
  if (!fetchImpl) return breachError('Sızıntı denetimi bu ortamda kullanılamıyor')

  const timeoutMs = Math.min(15000, Math.max(1000, Number(source.timeoutMs) || 8000))
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
  try {
    const response = await fetchImpl(url.href, {
      method: 'GET',
      headers: {
        'Add-Padding': 'true',
        'User-Agent': 'Nexora-Password-Check/1.0'
      },
      redirect: 'error',
      signal: controller ? controller.signal : undefined
    })
    if (!response || response.ok === false) {
      return breachError('Sızıntı servisi yanıt vermedi')
    }
    const contentLength = Number(
      response.headers && typeof response.headers.get === 'function'
        ? response.headers.get('content-length')
        : 0
    )
    if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
      return breachError('Sızıntı servisi yanıtı çok büyük')
    }
    const body = await response.text()
    if (typeof body !== 'string' || body.length > MAX_RESPONSE_BYTES) {
      return breachError('Sızıntı servisi yanıtı geçersiz')
    }
    return {
      ok: true,
      count: parseBreachResponse(body, suffix),
      prefix,
      checkedAt: Date.now()
    }
  } catch {
    return breachError('Sızıntı servisine ulaşılamadı')
  } finally {
    if (timer) clearTimeout(timer)
  }
}

module.exports = {
  MIN_LENGTH,
  MAX_LENGTH,
  DEFAULT_LENGTH,
  MAX_PASSWORD_LENGTH,
  BREACH_ENDPOINT,
  CHAR_SETS,
  generatePassword,
  estimateStrength,
  sha1Hex,
  parseBreachResponse,
  checkPasswordBreach
}
