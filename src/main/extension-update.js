'use strict'

/* Eklenti güncelleme bildirimlerini çözümler. update_url bir CRX ikilisi
   değil, sürüm + indirme adresi içeren bir manifest adresidir:

     JSON  { "addon": { "version": "1.2.3", "url": "https://.../x.crx" } }
     XML   <gupdate><app><updatecheck codebase="https://.../x.crx"
                                      version="1.2.3"/></app></gupdate>

   Yerel test için loopback HTTP istisnası dışında indirme adresi HTTPS
   olmak zorundadır. */

function safeUpdateURL(raw) {
  let url
  try {
    url = new URL(String(raw == null ? '' : raw).trim())
  } catch {
    return null
  }
  if (url.username || url.password) return null
  if (url.protocol === 'https:') return url.href
  if (url.protocol === 'http:') {
    const host = url.hostname.toLowerCase()
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return url.href
  }
  return null
}

function decodeEntities(value) {
  return String(value == null ? '' : value)
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
}

function attribute(tag, name) {
  const double = new RegExp('\\b' + name + '\\s*=\\s*"([^"]*)"', 'i').exec(tag)
  const single = new RegExp("\\b" + name + "\\s*=\\s*'([^']*)'", 'i').exec(tag)
  const match = double || single
  return match ? decodeEntities(match[1]) : ''
}

/** Geçerli bir bildirimde { version, url } döndürür; aksi halde null. */
function parseUpdateManifest(text) {
  const body = String(text == null ? '' : text).trim()
  if (!body) return null

  let version = ''
  let url = ''

  if (body.startsWith('<')) {
    const tag = /<updatecheck\b[^>]*>/i.exec(body)
    if (!tag) return null
    version = attribute(tag[0], 'version')
    url = attribute(tag[0], 'codebase')
  } else {
    let data
    try {
      data = JSON.parse(body)
    } catch {
      return null
    }
    const root = data && typeof data.addon === 'object' && data.addon ? data.addon : data
    if (root) {
      version = root.version
      url = root.url || root.crx || (root.update && root.update.url)
      if (!url && Array.isArray(root.addons) && root.addons.length) {
        version = root.addons[0].version || version
        url = root.addons[0].url
      }
    }
  }

  version = String(version || '').trim()
  const safe = safeUpdateURL(url)
  if (!version || !safe) return null
  return { version, url: safe }
}

module.exports = { safeUpdateURL, parseUpdateManifest }
