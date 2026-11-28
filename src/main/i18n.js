'use strict'

/* CommonJS i18n helpers for the main process. The dictionary is shared with
 * the renderer via src/pages/shared/i18n.js (inlined there for file:// use). */

const dict = require('../pages/shared/i18n.js').dictionary

function normalize(lang) {
  const value = String(lang == null ? 'tr' : lang).toLowerCase()
  return value === 'en' || value.indexOf('en-') === 0 ? 'en' : 'tr'
}

function lookup(table, key) {
  return table && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined
}

function language(settings) {
  return (settings && settings.language) || 'tr'
}

function t(key, lang = 'tr') {
  const table = dict[normalize(lang)] || dict.tr
  return lookup(table, key) || lookup(dict.tr, key) || key
}

function hasKey(key, lang) {
  return !!(lookup(dict[normalize(lang)], key) || lookup(dict.tr, key))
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

module.exports = { t, language, translateObject, dictionary: dict }
