'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')

// Electron ana sürecinde gerçek app; düz Node/test ortamında tanımsız olabilir.
let electronApp = null
try {
  const electron = require('electron')
  if (electron && electron.app) electronApp = electron.app
} catch {}

const DEFAULT_PROFILE_ID = 'default'
const REGISTRY_FILE = 'profiles.json'
const STORE_FILE = 'nexora.json'
const ID_RE = /^[a-zA-Z0-9_-]{1,80}$/
const NAME_MAX = 40

function userDataPath() {
  if (electronApp && typeof electronApp.getPath === 'function') {
    try { return electronApp.getPath('userData') } catch {}
  }
  return path.join(process.env.APPDATA || os.homedir(), 'Nexora')
}

const validId = (id) => typeof id === 'string' && ID_RE.test(id)
const cleanName = (value) => typeof value === 'string' ? value.trim().slice(0, NAME_MAX) : ''

function validName(value) {
  if (typeof value !== 'string') return null
  const clean = value.trim()
  return clean.length >= 1 && clean.length <= NAME_MAX ? clean : null
}

function newId() {
  try {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch {}
  return `${Date.now().toString(36)}-${crypto.randomBytes(8).toString('hex')}`
}

/**
 * Profilleri <userData>/profiles.json içinde tutar.
 * Varsayılan profil eski yolları (nexora.json / persist:nexora) korur;
 * diğer profiller Profiles/<id> altında ve ayrı partition'da yaşar.
 * Bu sınıf hiçbir zaman nexora.json dosyasını silmez veya üzerine yazmaz.
 */
class ProfileManager {
  constructor(userData) {
    this.userData = userData || userDataPath()
    this.registryFile = path.join(this.userData, REGISTRY_FILE)
    this.registry = this._readRegistry()
    this.ensureActive()
  }

  _readRegistry() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.registryFile, 'utf8'))
      return parsed && typeof parsed === 'object' ? parsed : null
    } catch { return null }
  }

  _writeRegistry() {
    try {
      fs.mkdirSync(this.userData, { recursive: true })
      fs.writeFileSync(this.registryFile, JSON.stringify(this.registry, null, 2), 'utf8')
      return true
    } catch (err) {
      console.error('[nexora] profil kaydı yazılamadı:', err.message)
      return false
    }
  }

  _record(id, name, createdAt, updatedAt) {
    const created = Number(createdAt) || Date.now()
    const fallback = id === DEFAULT_PROFILE_ID ? 'Default' : id
    return { id, name: cleanName(name) || fallback, createdAt: created, updatedAt: Number(updatedAt) || created }
  }

  /** Bozuk/eksik kaydı güvenli varsayılan duruma getirir (dahili kullanım). */
  ensureActive() {
    const seen = new Set()
    const profiles = []
    const raw = this.registry && Array.isArray(this.registry.profiles) ? this.registry.profiles : []
    for (const item of raw) {
      if (!item || typeof item !== 'object' || !validId(item.id) || seen.has(item.id)) continue
      seen.add(item.id)
      profiles.push(this._record(item.id, item.name, item.createdAt, item.updatedAt))
    }
    if (!seen.has(DEFAULT_PROFILE_ID)) {
      profiles.unshift(this._record(DEFAULT_PROFILE_ID, 'Default', Date.now(), Date.now()))
    }
    let activeId = this.registry && typeof this.registry.activeId === 'string'
      ? this.registry.activeId
      : DEFAULT_PROFILE_ID
    if (!validId(activeId) || !seen.has(activeId)) activeId = DEFAULT_PROFILE_ID

    const next = { activeId, profiles }
    const changed = JSON.stringify(next) !== JSON.stringify(this.registry)
    this.registry = next
    if (changed) this._writeRegistry()
    return next
  }

  storeFile(id) {
    if (!validId(id)) return null
    return id === DEFAULT_PROFILE_ID ? path.join(this.userData, STORE_FILE)
      : path.join(this.userData, 'Profiles', id, STORE_FILE)
  }

  partition(id) {
    if (!validId(id)) return null
    return id === DEFAULT_PROFILE_ID ? 'persist:nexora' : `persist:nexora-${id}`
  }

  _dir(id) {
    return validId(id) && id !== DEFAULT_PROFILE_ID ? path.join(this.userData, 'Profiles', id) : null
  }

  _public(p) {
    return {
      id: p.id, name: p.name, active: p.id === this.registry.activeId,
      storeFile: this.storeFile(p.id), partition: this.partition(p.id),
      createdAt: p.createdAt, updatedAt: p.updatedAt
    }
  }

  list() {
    this.ensureActive()
    return this.registry.profiles.map((p) => this._public(p)).sort((a, b) => {
      if (a.id === DEFAULT_PROFILE_ID) return -1
      if (b.id === DEFAULT_PROFILE_ID) return 1
      return a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
    })
  }

  active() {
    this.ensureActive()
    const found = this.registry.profiles.find((p) => p.id === this.registry.activeId)
    return found ? this._public(found) : null
  }

  current() { return this.active() }

  resolve(id) {
    if (!validId(id)) return null
    this.ensureActive()
    const found = this.registry.profiles.find((p) => p.id === id)
    return found ? this._public(found) : null
  }

  create(name) {
    const clean = validName(name)
    if (!clean) return { ok: false, error: 'Geçersiz profil adı (1-40 karakter).' }
    this.ensureActive()
    let id
    do { id = newId() } while (this.registry.profiles.some((p) => p.id === id))
    const dir = this._dir(id)
    if (!dir) return { ok: false, error: 'Geçersiz profil kimliği.' }
    try { fs.mkdirSync(dir, { recursive: true }) } catch (err) { return { ok: false, error: err.message } }
    const now = Date.now()
    this.registry.profiles.push({ id, name: clean, createdAt: now, updatedAt: now })
    this._writeRegistry()
    return { ok: true, profile: this.resolve(id) }
  }

  rename(id, name) {
    const clean = validName(name)
    if (!clean) return { ok: false, error: 'Geçersiz profil adı (1-40 karakter).' }
    if (!validId(id)) return { ok: false, error: 'Geçersiz profil kimliği.' }
    this.ensureActive()
    const found = this.registry.profiles.find((p) => p.id === id)
    if (!found) return { ok: false, error: 'Profil bulunamadı.' }
    found.name = clean
    found.updatedAt = Date.now()
    this._writeRegistry()
    return { ok: true, profile: this.resolve(id) }
  }

  remove(id) {
    if (!validId(id)) return { ok: false, error: 'Geçersiz profil kimliği.' }
    this.ensureActive()
    if (id === DEFAULT_PROFILE_ID) return { ok: false, error: 'Varsayılan profil silinemez.' }
    if (id === this.registry.activeId) return { ok: false, error: 'Aktif profil silinemez.' }
    if (!this.registry.profiles.some((p) => p.id === id)) return { ok: false, error: 'Profil bulunamadı.' }
    const dir = this._dir(id)
    try { if (dir) fs.rmSync(dir, { recursive: true, force: true }) } catch (err) { return { ok: false, error: err.message } }
    this.registry.profiles = this.registry.profiles.filter((p) => p.id !== id)
    this._writeRegistry()
    return { ok: true }
  }

  setActive(id) {
    if (!validId(id)) return { ok: false, error: 'Geçersiz profil kimliği.' }
    this.ensureActive()
    if (!this.registry.profiles.some((p) => p.id === id)) return { ok: false, error: 'Profil bulunamadı.' }
    if (this.registry.activeId !== id) {
      this.registry.activeId = id
      this._writeRegistry()
    }
    return { ok: true, profile: this.resolve(id), restart: true }
  }
}

module.exports = { ProfileManager, DEFAULT_PROFILE_ID }
