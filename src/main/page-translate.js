'use strict'

/* Sayfa içi (tam sayfa) çeviri yardımcıları.
 *
 * Akış üç adımdır:
 *   1. COLLECT_SCRIPT: görünür metin düğümlerini toplar ve sayfada
 *      `window.__nexoraPageTranslate` kaydını kurar.
 *   2. translateCollected: metinleri (başlık dahil) çeviri servisine yollar.
 *   3. buildApplyScript: çevirileri düğümlere uygular; özgün değerleri
 *      geri yükleme için saklar. RESTORE_SCRIPT özgün sayfayı geri getirir.
 *
 * Betikler `String.raw` ile yazılır: ters bölü içeren düzenli ifadeler
 * (`\p{L}`, `\s`) sayfada bozulmadan çalışsın.
 */

const MAX_NODES = 600
const MAX_TEXT_LENGTH = 4000

/* Çevrilmeyecek öğeler: kod, medya, form denetimleri ve gömülü belgeler.
   `BUTTON`, `A`, `LABEL` gibi görünür metin taşıyan öğeler çevrilir. */
const SKIP_TAGS = [
  'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION',
  'CODE', 'PRE', 'KBD', 'SAMP', 'VAR', 'SVG', 'MATH', 'CANVAS', 'VIDEO', 'AUDIO',
  'IFRAME', 'OBJECT', 'EMBED', 'MAP', 'AREA'
]

/** Kısa/sayısal/sembolik metinler çevrilmez. */
function isTranslatableText(value) {
  const text = typeof value === 'string' ? value : ''
  if (text.trim().length < 2) return false
  return /\p{L}/u.test(text)
}

/** JSON'u güvenli bir JS değerine çevirir (U+2028/U+2029 kaçışlanır). */
function jsLiteral(value) {
  return JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

const COLLECT_SCRIPT = String.raw`(() => {
  const state = {
    nodes: [],
    texts: [],
    original: new Map(),
    target: null,
    titleOriginal: null,
    documentLang: null
  }
  window.__nexoraPageTranslate = state
  const root = document.body
  if (!root) return { nodes: [], title: '' }
  const skip = ${jsLiteral(SKIP_TAGS)}
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node
  let guard = 0
  while ((node = walker.nextNode()) && state.nodes.length < ${MAX_NODES} && guard < 20000) {
    guard += 1
    const text = node.nodeValue || ''
    if (!/\p{L}/u.test(text)) continue
    const trimmed = text.trim()
    if (trimmed.length < 2) continue
    const parent = node.parentElement
    if (!parent) continue
    let blocked = false
    for (let el = parent; el && el !== root.parentElement; el = el.parentElement) {
      if (!el.tagName) continue
      if (skip.indexOf(el.tagName) >= 0) { blocked = true; break }
      if (el.isContentEditable) { blocked = true; break }
      if (el.hidden) { blocked = true; break }
      if (el.getAttribute && el.getAttribute('translate') === 'no') { blocked = true; break }
      if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') { blocked = true; break }
      if (el.classList && el.classList.contains('notranslate')) { blocked = true; break }
    }
    if (blocked) continue
    state.nodes.push(node)
    state.texts.push(trimmed.slice(0, ${MAX_TEXT_LENGTH}))
  }
  const title = typeof document.title === 'string' ? document.title.trim() : ''
  return {
    nodes: state.nodes.map((item, index) => ({ id: index, text: state.texts[index] })),
    title
  }
})()`

/** Toplanan metinleri çevirir; başlık ilk öğe olarak gönderilir. */
async function translateCollected(translator, collected, target) {
  const rawNodes = collected && Array.isArray(collected.nodes) ? collected.nodes : []
  const nodes = []
  for (const node of rawNodes) {
    if (!node || !Number.isInteger(node.id) || node.id < 0) continue
    const text = typeof node.text === 'string' ? node.text.trim() : ''
    if (!isTranslatableText(text)) continue
    nodes.push({ id: node.id, text })
  }
  const title = collected && isTranslatableText(collected.title) ? collected.title.trim() : ''
  const texts = nodes.map((node) => node.text)
  if (title) texts.unshift(title)
  if (!texts.length) return { ok: true, items: [], title: '', provider: 'local' }
  if (!translator || typeof translator.translateBatch !== 'function') {
    return { ok: false, items: [], title: '', error: 'Çeviri servisi kullanılamıyor' }
  }

  let result
  try {
    result = await translator.translateBatch(texts, target)
  } catch (err) {
    return { ok: false, items: [], title: '', error: (err && err.message) || 'Çeviri başarısız' }
  }
  if (!result || result.ok === false) {
    return {
      ok: false,
      items: [],
      title: '',
      provider: result && result.provider,
      error: (result && result.error) || 'Çeviri başarısız'
    }
  }
  const translated = Array.isArray(result.texts) ? result.texts : []
  if (translated.length !== texts.length) {
    return { ok: false, items: [], title: '', provider: result.provider, error: 'Çeviri yanıtı eksik' }
  }

  const offset = title ? 1 : 0
  const items = []
  for (let index = 0; index < nodes.length; index += 1) {
    const value = typeof translated[index + offset] === 'string' ? translated[index + offset].trim() : ''
    if (value && value !== nodes[index].text) items.push({ id: nodes[index].id, text: value })
  }
  const titleValue = title && typeof translated[0] === 'string' ? translated[0].trim() : ''
  return {
    ok: true,
    items,
    title: titleValue && titleValue !== title ? titleValue : '',
    provider: result.provider || 'local'
  }
}

/** Uygulama betiği: öğe kimliklerine göre metinleri değiştirir. */
function buildApplyScript(result, target) {
  const items = result && Array.isArray(result.items) ? result.items : []
  const clean = items
    .filter((item) => item && Number.isInteger(item.id) && typeof item.text === 'string' && item.text.trim())
    .map((item) => ({ id: item.id, text: item.text }))
  const payload = jsLiteral({
    items: clean,
    title: result && typeof result.title === 'string' ? result.title : '',
    target: typeof target === 'string' ? target : ''
  })

  return String.raw`(() => {
    const payload = ${payload}
    const state = window.__nexoraPageTranslate
    if (!state || !Array.isArray(state.nodes)) return 0
    let applied = 0
    for (const item of payload.items) {
      const node = state.nodes[item.id]
      if (!node || !node.isConnected) continue
      const before = node.nodeValue || ''
      if (!state.original.has(node)) state.original.set(node, before)
      const lead = (before.match(/^\s*/) || [''])[0]
      const tail = (before.match(/\s*$/) || [''])[0]
      const value = String(item.text || '').trim()
      if (!value) continue
      const next = lead + value + tail
      if (next === before) continue
      node.nodeValue = next
      applied += 1
    }
    if (payload.title) {
      if (typeof state.titleOriginal !== 'string') state.titleOriginal = document.title
      if (document.title !== payload.title) {
        document.title = payload.title
        applied += 1
      }
    }
    if (payload.target) {
      if (typeof state.documentLang !== 'string') state.documentLang = document.documentElement.getAttribute('lang') || ''
      document.documentElement.setAttribute('lang', payload.target)
      document.documentElement.setAttribute('data-nexora-translated', payload.target)
    }
    state.target = payload.target || state.target
    return applied
  })()`
}

/** Özgün metinleri, başlığı ve dil etiketini geri yükler. */
const RESTORE_SCRIPT = String.raw`(() => {
  const state = window.__nexoraPageTranslate
  if (!state) return 0
  let restored = 0
  if (state.original && typeof state.original.forEach === 'function') {
    state.original.forEach((value, node) => {
      if (node && node.isConnected) {
        node.nodeValue = value
        restored += 1
      }
    })
  }
  if (typeof state.titleOriginal === 'string') document.title = state.titleOriginal
  if (typeof state.documentLang === 'string') {
    if (state.documentLang) document.documentElement.setAttribute('lang', state.documentLang)
    else document.documentElement.removeAttribute('lang')
  }
  document.documentElement.removeAttribute('data-nexora-translated')
  window.__nexoraPageTranslate = null
  return restored
})()`

/** Sayfanın çeviri durumunu (uygulama sayısı/hedef) döndürür. */
const STATE_SCRIPT = String.raw`(() => {
  const state = window.__nexoraPageTranslate
  if (!state) return { translated: false, count: 0, target: null }
  return {
    translated: true,
    count: state.original && typeof state.original.size === 'number' ? state.original.size : 0,
    target: state.target || null
  }
})()`

module.exports = {
  MAX_NODES,
  MAX_TEXT_LENGTH,
  SKIP_TAGS,
  COLLECT_SCRIPT,
  RESTORE_SCRIPT,
  STATE_SCRIPT,
  isTranslatableText,
  jsLiteral,
  translateCollected,
  buildApplyScript
}
