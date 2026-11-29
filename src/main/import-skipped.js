'use strict'

/* İçe aktarmada geri kurulamayan öğelerin neden ve örnek kaydı.
   Yalnızca süreç içi bellek tutar; ağ veya disk yazması yapmaz.
   Dönen şekil: { total, groups: [{ reason, label, count }],
                  entries: [{ url, reason, count }] } */

const MAX_ENTRIES = 120

const LABELS = {
  protocol: 'Desteklenmeyen adres türü',
  parse: 'Adres ayrıştırılamadı',
  empty: 'Boş veya geçersiz adres',
  limit: 'Çok uzun adres',
  duplicate: 'Yinelenen öğe',
  cap: 'İçe aktarma sınırı aşıldı',
  file: 'Dosya okunamadı',
  permission: 'Joker izin deseni desteklenmedi'
}

function createSkipped() {
  const entries = []
  const index = new Map()
  const totals = Object.create(null)
  let total = 0

  function add(reason, url, count = 1) {
    if (!Object.prototype.hasOwnProperty.call(LABELS, reason)) return
    const amount = Number.isFinite(Number(count)) && Number(count) > 0 ? Math.floor(Number(count)) : 1
    total += amount
    totals[reason] = (totals[reason] || 0) + amount
    const safe = typeof url === 'string' ? url.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 160) : ''
    const key = `${reason}|${safe}`
    if (index.has(key)) {
      index.get(key).count += amount
      return
    }
    /* Örnek kapasitesi dolduğunda toplam sayılmaya devam eder. */
    if (entries.length >= MAX_ENTRIES) return
    const entry = { url: safe, reason, count: amount }
    index.set(key, entry)
    entries.push(entry)
  }

  function merge(value) {
    if (!value || typeof value !== 'object') return
    for (const entry of Array.isArray(value.entries) ? value.entries : []) {
      add(entry && entry.reason, entry && entry.url, entry && entry.count)
    }
    if (!Array.isArray(value.entries) && value.groups) {
      for (const group of value.groups) add(group && group.reason, '', group && group.count)
    }
  }

  function result() {
    const groups = Object.entries(totals)
      .map(([reason, count]) => ({ reason, label: LABELS[reason], count }))
      .sort((a, b) => b.count - a.count)
    return {
      total,
      groups,
      entries: entries.map((entry) => ({ ...entry }))
    }
  }

  return { add, merge, result }
}

function emptySkipped() {
  return createSkipped().result()
}

/* Renderer'dan gelen veriyi yeniden biçimlendirmeden geçer; yalnızca bilinen
   alanları kopyalar, keyfi anahtarları arayüze taşımaz. */
function normalizeSkipped(value) {
  const holder = createSkipped()
  if (!value || typeof value !== 'object') return holder
  const entries = Array.isArray(value.entries) ? value.entries : []
  for (const entry of entries.slice(0, MAX_ENTRIES)) {
    holder.add(entry && entry.reason, entry && entry.url, entry && entry.count)
  }
  if (!entries.length && Array.isArray(value.groups)) {
    for (const group of value.groups.slice(0, Object.keys(LABELS).length)) {
      holder.add(group && group.reason, '', group && group.count)
    }
  }
  return holder
}

module.exports = { createSkipped, emptySkipped, normalizeSkipped, SKIP_LABELS: LABELS }
