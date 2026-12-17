'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const {
  MAX_SUBSCRIPTIONS,
  MAX_TOTAL_SUBSCRIPTION_RULES,
  normalizeSubscriptionUrl,
  sanitizeTitle,
  subscriptionId,
  fetchFilterList,
  sanitizeStoredSubscriptions
} = require('./adblock-subscriptions')

const BUILTIN_FILTERS = path.join(__dirname, '..', 'adblock', 'filters.txt')

function hostnameOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
}

function parsePattern(value) {
  const text = String(value || '').trim().toLowerCase()
  if (text.startsWith('||')) {
    const rest = text.slice(2)
    const match = /^([^\^/]+)([\^/].*)?$/.exec(rest)
    if (!match) return { match: 'contains', value: rest }
    return {
      match: 'domain',
      host: match[1],
      suffix: (match[2] || '').replace(/^\^/, '') || null
    }
  }
  if (text.startsWith('|')) return { match: 'prefix', value: text.slice(1) }
  return { match: 'contains', value: text.replace(/\^$/, '') }
}

function matchPattern(pattern, url) {
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
    if (pattern.match === 'domain') {
      const hostMatch = host === pattern.host || host.endsWith('.' + pattern.host)
      if (!hostMatch) return false
      if (!pattern.suffix) return true
      const tail = (parsed.pathname + parsed.search).toLowerCase()
      return tail.includes(pattern.suffix)
    }
    if (pattern.match === 'prefix') return url.toLowerCase().startsWith(pattern.value)
    return !!pattern.value && url.toLowerCase().includes(pattern.value)
  } catch {
    return false
  }
}

function compileRule(raw) {
  const line = String(raw || '').trim()
  if (!line) return null
  const hash = line.indexOf('##')
  if (hash >= 0) {
    const left = line.slice(0, hash).trim()
    const selector = line.slice(hash + 2).trim()
    if (left.startsWith('#') || !selector) return null
    return {
      raw: line,
      kind: 'element',
      domains: left ? left.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean) : ['*'],
      selector
    }
  }
  if (line.startsWith('#')) return null
  if (line.startsWith('@@')) {
    const inner = line.slice(2).trim()
    return { raw: line, kind: 'exception', ...parsePattern(inner) }
  }
  return { raw: line, kind: 'url', ...parsePattern(line) }
}

function loadBuiltin() {
  try {
    return fs.readFileSync(BUILTIN_FILTERS, 'utf8').split(/\r?\n/)
  } catch {
    return []
  }
}

/** Yerel, çevrimdışı reklam engelleyici. Ağ isteklerini ve sayfa öğelerini filtreler. */
class AdBlockManager extends EventEmitter {
  constructor(store) {
    super()
    this.store = store
    const saved = store.get('adblock', {})
    this.data = {
      allowed: Array.isArray(saved.allowed) ? saved.allowed.slice() : [],
      filters: Array.isArray(saved.filters) ? saved.filters.slice() : [],
      subscriptions: sanitizeStoredSubscriptions(saved.subscriptions),
      blocked: Number(saved.blocked) || 0,
      requests: Number(saved.requests) || 0
    }
    this.rules = []
    this.attached = new WeakSet()
    this.dynamicCheck = null
    this._timer = null
    this.rebuild()
  }

  get enabled() {
    return !!this.store.get('settings').adBlock
  }

  rebuild() {
    const subscriptionRules = this.subscriptionRules().slice(0, MAX_TOTAL_SUBSCRIPTION_RULES)
    this.rules = [...loadBuiltin(), ...this.data.filters, ...subscriptionRules]
      .map(compileRule)
      .filter(Boolean)
  }

  /** Etkin aboneliklerin önbelleğe alınmış kuralları. */
  subscriptionRules() {
    return this.data.subscriptions
      .filter((sub) => sub.enabled)
      .flatMap((sub) => sub.rules)
  }

  persist() {
    this.store.set('adblock', this.data)
  }

  changed() {
    if (this._timer) return
    this._timer = setTimeout(() => {
      this._timer = null
      this.persist()
      this.emit('changed', this.status())
    }, 400)
  }

  status() {
    return {
      enabled: this.enabled,
      blocked: this.data.blocked,
      requests: this.data.requests,
      allowed: [...this.data.allowed],
      filters: [...this.data.filters],
      subscriptions: this.data.subscriptions.map((sub) => ({
        id: sub.id,
        url: sub.url,
        title: sub.title,
        enabled: sub.enabled,
        updated: sub.updated,
        ruleCount: sub.rules.length
      })),
      subscriptionRules: this.subscriptionRules().length,
      rules: this.rules.filter((r) => r.kind === 'url').length,
      elementRules: this.rules.filter((r) => r.kind === 'element').length
    }
  }

  setEnabled(value) {
    const settings = this.store.get('settings')
    settings.adBlock = !!value
    this.store.set('settings', settings)
    this.persist()
    this.emit('changed', this.status())
    return this.status()
  }

  isAllowed(host) {
    const value = String(host || '').toLowerCase().replace(/^www\./, '')
    return this.data.allowed.some((item) => {
      const allowed = String(item).toLowerCase().replace(/^www\./, '')
      return !!allowed && (value === allowed || value.endsWith('.' + allowed))
    })
  }

  check(url, resourceType) {
    if (!this.enabled) return { blocked: false, reason: '' }
    const host = hostnameOf(url)
    if (!host) return { blocked: false, reason: '' }
    /* Ana gezinme ve indirme istekleri ('other') asla engellenmez;
       indirmeler kullanıcı tarafından başlatılmış dosya istekleridir. */
    if (resourceType === 'main_frame' || resourceType === 'other') {
      return { blocked: false, reason: '' }
    }
    if (this.isAllowed(host)) return { blocked: false, reason: 'İzin listesi' }

    for (const rule of this.rules) {
      if (rule.kind !== 'exception') continue
      if (matchPattern(rule, url)) return { blocked: false, reason: rule.raw }
    }
    for (const rule of this.rules) {
      if (rule.kind !== 'url') continue
      if (matchPattern(rule, url)) return { blocked: true, reason: rule.raw }
    }
    return { blocked: false, reason: '' }
  }

  record(url, blocked) {
    if (!this.enabled) return
    this.data.requests++
    if (blocked) this.data.blocked++
    this.changed()
  }

  /* chrome.declarativeNetRequest köprüsü, ek bir webRequest dinleyicisi
     kaydetmek yerine mevcut reklam filtresi dinleyicisine kural sorar. */
  setDynamicChecker(fn) {
    this.dynamicCheck = typeof fn === 'function' ? fn : null
  }

  attachSession(sess) {
    if (this.attached.has(sess)) return
    this.attached.add(sess)
    sess.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*'] },
      (details, callback) => {
        const verdict = this.check(details.url, details.resourceType)
        const dynamicBlocked = !verdict.blocked && this.dynamicCheck
          ? !!this.dynamicCheck(details.url, details.resourceType)
          : false
        if (verdict.blocked || dynamicBlocked) {
          this.record(details.url, true)
          console.log('[nexora] reklam engellendi:', details.url, verdict.reason || 'declarativeNetRequest')
          callback({ cancel: true })
          return
        }
        if (this.enabled && details.resourceType !== 'main_frame') this.record(details.url, false)
        callback({ cancel: false })
      }
    )
  }

  cssFor(url) {
    if (!this.enabled) return ''
    const host = hostnameOf(url)
    if (!host || this.isAllowed(host)) return ''
    const selectors = this.rules
      .filter((rule) => {
        if (rule.kind !== 'element') return false
        return rule.domains.some((d) => d === '*' || host === d || host.endsWith('.' + d))
      })
      .map((rule) => rule.selector)
    return selectors.length ? selectors.join(',') + ' { display: none !important; }' : ''
  }

  addAllow(domain) {
    const value = String(domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').split(/[/?#]/)[0].replace(/^www\./, '')
    if (!value || this.data.allowed.includes(value)) return this.status()
    this.data.allowed.push(value)
    this.persist()
    this.emit('changed', this.status())
    return this.status()
  }

  removeAllow(domain) {
    this.data.allowed = this.data.allowed.filter((d) => d !== domain)
    this.persist()
    this.emit('changed', this.status())
    return this.status()
  }

  addFilter(rule) {
    const value = String(rule || '').trim()
    if (!value || value.startsWith('#') || this.data.filters.includes(value)) return this.status()
    this.data.filters.push(value)
    this.rebuild()
    this.persist()
    this.emit('changed', this.status())
    return this.status()
  }

  removeFilter(rule) {
    this.data.filters = this.data.filters.filter((r) => r !== rule)
    this.rebuild()
    this.persist()
    this.emit('changed', this.status())
    return this.status()
  }

  /* ------------------------- filtre abonelikleri ------------------------ */

  commit() {
    this.rebuild()
    this.persist()
    this.emit('changed', this.status())
  }

  addSubscription(url, title) {
    const normalized = normalizeSubscriptionUrl(url)
    if (!normalized.ok) return { ok: false, error: normalized.error, status: this.status() }
    if (this.data.subscriptions.length >= MAX_SUBSCRIPTIONS) {
      return { ok: false, error: `En fazla ${MAX_SUBSCRIPTIONS} abonelik eklenebilir`, status: this.status() }
    }
    if (this.data.subscriptions.some((sub) => sub.url === normalized.url)) {
      return { ok: false, error: 'Bu abonelik zaten ekli', status: this.status() }
    }
    const entry = {
      id: subscriptionId(normalized.url),
      url: normalized.url,
      title: sanitizeTitle(title, normalized.url),
      enabled: true,
      updated: 0,
      rules: []
    }
    this.data.subscriptions.push(entry)
    this.commit()
    return { ok: true, id: entry.id, status: this.status() }
  }

  removeSubscription(id) {
    const before = this.data.subscriptions.length
    this.data.subscriptions = this.data.subscriptions.filter((sub) => sub.id !== String(id))
    if (this.data.subscriptions.length === before) {
      return { ok: false, error: 'Abonelik bulunamadı', status: this.status() }
    }
    this.commit()
    return { ok: true, status: this.status() }
  }

  setSubscriptionEnabled(id, value) {
    const entry = this.data.subscriptions.find((sub) => sub.id === String(id))
    if (!entry) return { ok: false, error: 'Abonelik bulunamadı', status: this.status() }
    entry.enabled = !!value
    this.commit()
    return { ok: true, status: this.status() }
  }

  async refreshSubscription(id, deps = {}) {
    const entry = this.data.subscriptions.find((sub) => sub.id === String(id))
    if (!entry) return { ok: false, error: 'Abonelik bulunamadı', status: this.status() }
    const result = await fetchFilterList(entry.url, deps)
    if (!result.ok) {
      /* Hata durumunda önceki önbellek korunur. */
      return { ok: false, id: entry.id, error: result.error, status: this.status() }
    }
    entry.rules = result.rules
    entry.updated = Date.now()
    this.commit()
    return {
      ok: true,
      id: entry.id,
      ignored: result.ignored || 0,
      truncated: !!result.truncated,
      status: this.status()
    }
  }

  async refreshAllSubscriptions(deps = {}) {
    const results = []
    for (const entry of this.data.subscriptions.filter((sub) => sub.enabled)) {
      results.push(await this.refreshSubscription(entry.id, deps))
    }
    return {
      ok: results.every((item) => item.ok),
      refreshed: results.filter((item) => item.ok).length,
      failed: results.filter((item) => !item.ok).length,
      status: this.status()
    }
  }

  resetStats() {
    this.data.blocked = 0
    this.data.requests = 0
    this.persist()
    this.emit('changed', this.status())
    return this.status()
  }

  test(url) {
    const verdict = this.check(String(url || ''), 'xmlhttprequest')
    return { url: String(url || ''), blocked: verdict.blocked, reason: verdict.reason || (this.enabled ? 'Eşleşen kural yok' : 'Engelleyici kapalı') }
  }
}

module.exports = { AdBlockManager, compileRule, matchPattern, hostnameOf }
