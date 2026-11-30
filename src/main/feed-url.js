'use strict'

/* Güncelleme feed adresleri için ortak güvenlik kuralları.
   Ana süreç, derleme sarmalayıcısı ve yayın betiği aynı kararı kullanır;
   böylece bir katmanda reddedilen yer tutucu diğerinde kabul edilmez. */

const PLACEHOLDER_LABELS = ['example', 'ornek']

function isPlaceholderHost(host) {
  const value = String(host == null ? '' : host).toLowerCase()
  return PLACEHOLDER_LABELS.some((label) => (
    value === label ||
    value.endsWith('.' + label) ||
    value === label + '.com' ||
    value.endsWith('.' + label + '.com')
  ))
}

function isLocalHost(host) {
  const value = String(host == null ? '' : host).toLowerCase()
  return value === 'localhost' || value === '127.0.0.1' || value === '[::1]' || value === '::1'
}

/**
 * @param {unknown} raw
 * @param {{allowLocalHTTP?: boolean, trimTrailingSlash?: boolean}} options
 * @returns {{url?: string, error?: string}}
 */
function validateFeedURL(raw, options = {}) {
  const value = String(raw == null ? '' : raw).trim()
  if (!value) return { error: 'adres boş' }

  let url
  try {
    url = new URL(value)
  } catch {
    return { error: 'geçerli bir URL değil' }
  }
  if (url.username || url.password) return { error: 'kullanıcı bilgisi içeremez' }
  if (isPlaceholderHost(url.hostname)) return { error: 'placeholder (example/ornek) olamaz' }

  if (url.protocol === 'https:') {
    /* geçerli */
  } else if (url.protocol === 'http:' && options.allowLocalHTTP && isLocalHost(url.hostname)) {
    /* yalnızca çalışma zamanı / yerel yayın testi */
  } else {
    return { error: 'yalnızca https:// olabilir' }
  }

  const href = url.href
  return { url: options.trimTrailingSlash ? href.replace(/\/+$/, '') : href }
}

/** Çalışma zamanı: HTTPS veya yerel test sunucusu. */
function safeFeedURL(raw) {
  const result = validateFeedURL(raw, { allowLocalHTTP: true })
  return result.error ? null : result.url
}

module.exports = { isPlaceholderHost, isLocalHost, validateFeedURL, safeFeedURL }
