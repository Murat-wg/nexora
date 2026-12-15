'use strict'

/* CommonJS i18n helpers for the main process. The dictionary is shared with
 * the renderer via src/pages/shared/i18n.js (inlined there for file:// use).
 * 12 arayüz dili desteklenir: tr, en, de, fr, es, it, pt, ru, ar, ja, zh, ko. */

const shared = require('../pages/shared/i18n.js')
const dict = shared.dictionary

/* Dil kodunu (ör. "de-DE", "pt_BR", "zh-CN") desteklenen taban koda indirger. */
function normalize(lang) {
  return shared.normalize(lang == null ? 'tr' : lang)
}

function lookup(table, key) {
  return table && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined
}

function language(settings) {
  return normalize((settings && settings.language) || 'tr')
}

/* Çeviri sırası: seçili dil → İngilizce → Türkçe → anahtar. */
function t(key, lang = 'tr') {
  const table = dict[normalize(lang)] || dict.tr
  return lookup(table, key) || lookup(dict.en, key) || lookup(dict.tr, key) || key
}

function hasKey(key, lang) {
  const code = normalize(lang)
  return !!(lookup(dict[code], key) || lookup(dict.en, key) || lookup(dict.tr, key))
}

/* Translate the values of simple label objects/arrays; unknown strings pass through. */
function translateObject(obj, lang = 'tr') {
  if (Array.isArray(obj)) return obj.map((item) => translateObject(item, lang))
  if (obj && typeof obj === 'object') {
    const result = {}
    Object.keys(obj).forEach((key) => {
      result[key] = translateObject(obj[key], lang)
    })
    return result
  }
  if (typeof obj === 'string' && hasKey(obj, lang)) return t(obj, lang)
  return obj
}

module.exports = {
  t,
  language,
  normalize,
  hasKey,
  translateObject,
  languages: shared.languages,
  dictionary: dict
}
