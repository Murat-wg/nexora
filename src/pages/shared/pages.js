'use strict'

/* Nexora dahili sayfaları için ortak yardımcılar. */

const api = window.nexora || {}
const $ = (sel, root = document) => root.querySelector(sel)
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)]

const ICONS = {
  search: `<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="7" cy="7" r="4.4" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.3 10.3L14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  clock: `<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="5.7" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M8 4.7V8l2.3 1.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`,
  bookmark: `<svg viewBox="0 0 16 16" width="15" height="15"><path d="M4.2 2.8h7.6v10.6L8 10.7l-3.8 2.7z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>`,
  bookmarkFilled: `<svg viewBox="0 0 16 16" width="15" height="15"><path d="M4.2 2.8h7.6v10.6L8 10.7l-3.8 2.7z" fill="currentColor"/></svg>`,
  download: `<svg viewBox="0 0 16 16" width="15" height="15"><path d="M8 2.6v7.1M5 7l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 12.6h10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`,
  settings: `<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 1.9v2M8 12.1v2M1.9 8h2M12.1 8h2M3.7 3.7l1.4 1.4M10.9 10.9l1.4 1.4M12.3 3.7l-1.4 1.4M5.1 10.9l-1.4 1.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`,
  trash: `<svg viewBox="0 0 16 16" width="14" height="14"><path d="M3.4 4.6h9.2M6.2 4.6V3.2h3.6v1.4M4.6 4.6l.5 8.2h5.8l.5-8.2" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/></svg>`,
  folder: `<svg viewBox="0 0 16 16" width="14" height="14"><path d="M2.4 4.4h4l1.2 1.5h5.9v6.3a1 1 0 0 1-1 1H3.4a1 1 0 0 1-1-1z" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/></svg>`,
  open: `<svg viewBox="0 0 16 16" width="14" height="14"><path d="M9.2 3.2h3.6v3.6M12.8 3.2L7.6 8.4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 9.6v2.8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5.4a1 1 0 0 1 1-1h2.8" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"/></svg>`,
  pause: `<svg viewBox="0 0 16 16" width="14" height="14"><rect x="4.4" y="3.4" width="2.4" height="9.2" rx="1" fill="currentColor"/><rect x="9.2" y="3.4" width="2.4" height="9.2" rx="1" fill="currentColor"/></svg>`,
  play: `<svg viewBox="0 0 16 16" width="14" height="14"><path d="M5 3.6l7 4.4-7 4.4z" fill="currentColor"/></svg>`,
  close: `<svg viewBox="0 0 16 16" width="13" height="13"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  globe: `<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M2.6 8h10.8M8 2.4c1.6 1.6 2.4 3.4 2.4 5.6S9.6 11.9 8 13.6C6.4 11.9 5.6 10.1 5.6 8S6.4 4 8 2.4z" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>`,
  alert: `<svg viewBox="0 0 24 24" width="24" height="24"><path d="M12 4l8.4 15H3.6z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M12 9.6v4.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="12" cy="16.6" r="1" fill="currentColor"/></svg>`,
  shield: `<svg viewBox="0 0 24 24" width="24" height="24"><path d="M12 3.4l7 2.6v5.6c0 4.4-2.9 7.7-7 9-4.1-1.3-7-4.6-7-9V6z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M9 12.1l2.2 2.2 4-4.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  plus: `<svg viewBox="0 0 16 16" width="15" height="15"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
  arrowLeft: `<svg viewBox="0 0 16 16" width="15" height="15"><path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  puzzle: `<svg viewBox="0 0 16 16" width="15" height="15"><path d="M2.5 3.2h3.1a1 1 0 0 1 2 0v.6a1 1 0 0 0 2 0v-.6h3.9v3.2h-.6a1 1 0 0 0 0 2h.6v4.2h-3.9a1 1 0 0 1-2 0v-.6a1 1 0 0 0-2 0v.6H2.5V8.1h.6a1 1 0 0 0 0-2h-.6z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>`,
  archive: `<svg viewBox="0 0 16 16" width="15" height="15"><rect x="2.2" y="2.6" width="11.6" height="3" rx="0.8" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M3.2 5.6h9.6v7.2a0.8 0.8 0 0 1-0.8 0.8H4a0.8 0.8 0 0 1-0.8-0.8z" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M6.7 8.2h2.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`,
  file: `<svg viewBox="0 0 16 16" width="15" height="15"><path d="M4 2.2h5l3 3v8.6H4z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M9 2.2v3h3" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M6 9h4M6 11h3" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/></svg>`,
  hash: `<svg viewBox="0 0 16 16" width="14" height="14"><path d="M6.2 2.6L5 13.4M11 2.6L9.8 13.4M2.7 6h10.9M2.4 10h10.9" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"/></svg>`,
  copy: `<svg viewBox="0 0 16 16" width="14" height="14"><rect x="5.2" y="5.2" width="8" height="8" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M10.8 5.2V3.9a1.1 1.1 0 0 0-1.1-1.1H3.9a1.1 1.1 0 0 0-1.1 1.1v5.8a1.1 1.1 0 0 0 1.1 1.1h1.3" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>`,
  schedule: `<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 2.2v4M12.2 8h-4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`
}

const BRAND = `<svg viewBox="0 0 32 32" width="26" height="26">
  <defs><linearGradient id="nxg" x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#9d7bff"/><stop offset="0.55" stop-color="#6d5efc"/><stop offset="1" stop-color="#22d3ee"/>
  </linearGradient></defs>
  <rect x="1" y="1" width="30" height="30" rx="9" fill="url(#nxg)"/>
  <path d="M10 22.5V9.5h2.4l7.2 8.9V9.5H22v13h-2.4l-7.2-8.9v8.9z" fill="#fff"/>
</svg>`

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  })
}

function topbar(title, actions = '') {
  return `<div class="topbar">
    <div class="brand">${BRAND}<span>Nexora</span></div>
    <h1>${esc(title)}</h1>
    <div class="spacer"></div>
    ${actions}
  </div>`
}

/* Varsayılan kurulumda uzak favicon isteği yapılmaz: adresin ilk harfinden
   yerel bir rozet üretilir. Bu, yeni sekme/yer imleri/geçmiş sayfalarının
   soğuk açılışta cihaz dışına veri göndermemesini sağlar. */
function faviconFor(url) {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    const host = u.hostname.replace(/^www\./, '')
    if (!host) return ''
    const letter = (host[0] || '?').toLocaleUpperCase('tr-TR')
    let hash = 0
    for (const char of host) hash = (hash + char.charCodeAt(0)) % 360
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">` +
      `<rect width="32" height="32" rx="8" fill="hsl(${hash} 60% 48%)"/>` +
      `<text x="16" y="22" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" ` +
      `font-size="18" font-weight="600" fill="#fff">${esc(letter)}</text></svg>`
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  } catch {
    return ''
  }
}

function fmtBytes(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = n / 1024
  let i = 0
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024
    i++
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[i]}`
}

function fmtSpeed(bps) {
  if (!bps) return ''
  return `${fmtBytes(bps)}/sn`
}

function dayLabel(ts) {
  const date = new Date(ts)
  const now = new Date()
  const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const diff = Math.round((startOf(now) - startOf(date)) / 86400000)
  if (diff === 0) return 'Bugün'
  if (diff === 1) return 'Dün'
  if (diff < 7) return date.toLocaleDateString('tr-TR', { weekday: 'long' })
  return date.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric' })
}

function timeStr(ts) {
  return new Date(ts).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
}

function hostOf(url) {
  try {
    const u = new URL(url)
    if (u.protocol === 'nexora:') return 'nexora'
    if (u.protocol === 'file:') return 'yerel dosya'
    return u.hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

function prettyURL(url) {
  try {
    const u = new URL(url)
    if (u.protocol === 'nexora:') return 'nexora://' + u.hostname
    return u.href.replace(/^https?:\/\//, '').replace(/\/$/, '')
  } catch {
    return url || ''
  }
}

function emptyState(icon, title, text) {
  return `<div class="empty">${ICONS[icon] || ICONS.globe}<strong>${esc(title)}</strong><span>${esc(text)}</span></div>`
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/* Tema değişimini canlı izle (Electron prefers-color-scheme otomatik günceller). */
function onThemeChange(cb) {
  const query = window.matchMedia('(prefers-color-scheme: dark)')
  query.addEventListener('change', cb)
}
