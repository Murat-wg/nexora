'use strict'

const TYPES = ['camera', 'microphone', 'notifications', 'geolocation']
const TYPE_SET = new Set(TYPES)
const STORE_KEY = 'sitePermissions'

/** http/https URL veya origin değerinden origin çıkarır. */
function urlToOrigin(value) {
  try {
    const u = new URL(String(value == null ? '' : value).trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    return u.origin
  } catch {
    return ''
  }
}

function normalizeDecision(value) {
  return value === 'allow' || value === 'block' ? value : null
}

/** Site izinlerini profile özel Store içinde tutar. */
class PermissionManager {
  constructor(store) {
    this.store = store
  }

  urlToOrigin(url) {
    return urlToOrigin(url)
  }

  _all() {
    try {
      const data = this.store.get(STORE_KEY, {})
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
    } catch {
      return {}
    }
  }

  _save(data) {
    try {
      this.store.set(STORE_KEY, data)
      return true
    } catch {
      return false
    }
  }

  list() {
    try {
      const data = this._all()
      return Object.keys(data)
        .filter((origin) => origin)
        .sort((a, b) => a.localeCompare(b))
        .map((origin) => {
          const entry = data[origin] && typeof data[origin] === 'object' ? data[origin] : {}
          const row = { origin }
          for (const type of TYPES) row[type] = normalizeDecision(entry[type])
          return row
        })
    } catch {
      return []
    }
  }

  decision(origin, type) {
    try {
      if (!TYPE_SET.has(type)) return null
      const key = urlToOrigin(origin)
      if (!key) return null
      const entry = this._all()[key]
      return entry && typeof entry === 'object' ? normalizeDecision(entry[type]) : null
    } catch {
      return null
    }
  }

  set(origin, type, decision) {
    try {
      if (!TYPE_SET.has(type)) return false
      const key = urlToOrigin(origin)
      const value = normalizeDecision(decision)
      if (!key || !value) return false
      const data = this._all()
      const entry = data[key] && typeof data[key] === 'object' ? { ...data[key] } : {}
      entry[type] = value
      data[key] = entry
      return this._save(data)
    } catch {
      return false
    }
  }

  remove(origin, type) {
    try {
      if (!TYPE_SET.has(type)) return false
      const key = urlToOrigin(origin)
      if (!key) return false
      const data = this._all()
      const entry = data[key] && typeof data[key] === 'object' ? { ...data[key] } : null
      if (!entry || !Object.prototype.hasOwnProperty.call(entry, type)) return true
      delete entry[type]
      if (TYPES.some((item) => entry[item] !== undefined)) data[key] = entry
      else delete data[key]
      return this._save(data)
    } catch {
      return false
    }
  }

  clear() {
    return this._save({})
  }

  removeOrigin(origin) {
    try {
      const key = urlToOrigin(origin)
      if (!key) return false
      const data = this._all()
      if (!Object.prototype.hasOwnProperty.call(data, key)) return true
      delete data[key]
      return this._save(data)
    } catch {
      return false
    }
  }

  /** Electron izin isteğini bizim izin tiplerimize çevirir. */
  mapElectronPermission(permission, details) {
    try {
      const name = String(permission || '').toLowerCase()
      if (name === 'geolocation' || name === 'geolocation-background') {
        return ['geolocation']
      }
      if (name === 'notifications') return ['notifications']
      if (name === 'camera') return ['camera']
      if (name === 'microphone' || name === 'audio') return ['microphone']
      if (name !== 'media') return []
      const raw = details && Array.isArray(details.mediaTypes)
        ? details.mediaTypes
        : (details && details.mediaType ? [details.mediaType] : [])
      const types = raw.map((item) => String(item || '').toLowerCase())
      const out = []
      if (types.includes('video')) out.push('camera')
      if (types.includes('audio')) out.push('microphone')
      return out
    } catch {
      return []
    }
  }
}

module.exports = { PermissionManager }
