'use strict'

/**
 * DNS-over-HTTPS (DoH) yapılandırması.
 *
 * DoH varsayılan olarak kapalıdır: Nexora çalışırken hiçbir DNS sunucusuna
 * özel bağlantı kurulmaz. Kullanıcı Ayarlar → Güvenlik ve performans
 * bölümünden bir sağlayıcı seçtiğinde Chromium'un yerleşik çözücüsü
 * `app.configureHostResolver` ile yapılandırılır.
 */

const MAX_SERVERS = 5
const MAX_URL_LENGTH = 2048

const DOH_PROVIDERS = Object.freeze({
  off: { label: 'Kapalı', mode: 'off', servers: [] },
  automatic: { label: 'Otomatik (sistem)', mode: 'automatic', servers: [] },
  cloudflare: {
    label: 'Cloudflare',
    mode: 'secure',
    servers: ['https://cloudflare-dns.com/dns-query']
  },
  google: {
    label: 'Google',
    mode: 'secure',
    servers: ['https://dns.google/dns-query']
  },
  quad9: {
    label: 'Quad9',
    mode: 'secure',
    servers: ['https://dns.quad9.net/dns-query']
  },
  custom: { label: 'Özel', mode: 'secure', servers: [] }
})

function normalizeDohServers(input) {
  const values = Array.isArray(input)
    ? input
    : String(input == null ? '' : input).split(/[\s,;]+/)
  const servers = []
  const seen = new Set()
  for (const raw of values) {
    const value = String(raw == null ? '' : raw).trim()
    if (!value) continue
    if (value.length > MAX_URL_LENGTH) return { ok: false, error: 'DoH adresi çok uzun' }
    let url
    try {
      url = new URL(value)
    } catch {
      return { ok: false, error: 'DoH adresi geçersiz' }
    }
    if (url.protocol !== 'https:') return { ok: false, error: 'DoH adresi yalnızca https:// olabilir' }
    if (url.username || url.password) return { ok: false, error: 'DoH adresinde kimlik bilgisi olamaz' }
    if (!url.hostname) return { ok: false, error: 'DoH adresi geçersiz' }
    const href = url.href
    if (seen.has(href)) continue
    seen.add(href)
    servers.push(href)
    if (servers.length > MAX_SERVERS) return { ok: false, error: `En fazla ${MAX_SERVERS} DoH sunucusu eklenebilir` }
  }
  return { ok: true, servers }
}

/**
 * Ayardan Chromium `configureHostResolver` seçeneklerini üretir.
 * Geçersiz/eksik yapılandırmada güvenli biçimde `off` döner.
 */
function resolveDohSettings(settings = {}) {
  const providerKey = String(settings.dohProvider || 'off')
  const provider = DOH_PROVIDERS[providerKey] || DOH_PROVIDERS.off
  if (provider.mode === 'off') {
    return { ok: true, mode: 'off', servers: [], provider: 'off' }
  }
  const custom = normalizeDohServers(settings.dohServers)
  if (!custom.ok) return { ok: false, mode: 'off', servers: [], provider: providerKey, error: custom.error }
  let servers = provider.servers.slice()
  if (providerKey === 'custom' || providerKey === 'automatic') servers = custom.servers
  servers = servers.filter((item, index, list) => list.indexOf(item) === index).slice(0, MAX_SERVERS)
  if (provider.mode === 'secure' && !servers.length) {
    return {
      ok: false,
      mode: 'off',
      servers: [],
      provider: providerKey,
      error: 'Güvenli DoH için en az bir sunucu adresi gerekli'
    }
  }
  return { ok: true, mode: provider.mode, servers, provider: providerKey }
}

/** Electron `app.configureHostResolver` çağrısını güvenli biçimde uygular. */
function applyDoh(app, settings = {}) {
  const resolved = resolveDohSettings(settings)
  if (!resolved.ok) return resolved
  if (!app || typeof app.configureHostResolver !== 'function') {
    return { ok: false, mode: resolved.mode, servers: resolved.servers, error: 'Bu Electron sürümünde desteklenmiyor' }
  }
  const options = { secureDnsMode: resolved.mode }
  if (resolved.servers.length) options.secureDnsServers = resolved.servers
  try {
    app.configureHostResolver(options)
    return { ok: true, mode: resolved.mode, servers: resolved.servers, provider: resolved.provider }
  } catch (err) {
    return { ok: false, mode: resolved.mode, servers: resolved.servers, error: err.message }
  }
}

module.exports = {
  MAX_SERVERS,
  MAX_URL_LENGTH,
  DOH_PROVIDERS,
  normalizeDohServers,
  resolveDohSettings,
  applyDoh
}
