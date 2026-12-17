'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

/** Sadece http/https origin'leri kabul eder; diğerleri boş döner. */
function normalizeOrigin(value) {
  try {
    const u = new URL(String(value == null ? '' : value).trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    return u.origin
  } catch {
    return ''
  }
}

function newId() {
  try {
    return crypto.randomUUID()
  } catch {
    return `${Date.now().toString(36)}-${crypto.randomBytes(8).toString('hex')}`
  }
}

function validRecord(item) {
  return !!item && typeof item === 'object' &&
    typeof item.id === 'string' && !!item.id &&
    typeof item.origin === 'string' && !!item.origin &&
    typeof item.cipher === 'string'
}

/**
 * Profil bazlı, safeStorage ile şifrelenmiş parola deposu.
 * Parola yalnızca AES şifreli olarak diske yazılır; günlüklere hiçbir zaman
 * şifresiz metin veya şifreli veri gönderilmez.
 */
class PasswordManager {
  constructor(filePath) {
    this.file = String(filePath || '')
    this.entries = null
    this.safeStorage = null
    try {
      const electron = require('electron')
      if (electron && typeof electron === 'object' && electron.safeStorage) {
        this.safeStorage = electron.safeStorage
      }
    } catch {
      /* Electron dışında çalışırken şifreleme devre dışı */
    }
  }

  available() {
    try {
      return !!this.safeStorage && !!this.safeStorage.isEncryptionAvailable()
    } catch {
      return false
    }
  }

  _load() {
    if (this.entries) return this.entries
    let entries = []
    try {
      const raw = fs.readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '')
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        entries = parsed.filter(validRecord).map((item) => ({
          id: item.id,
          origin: normalizeOrigin(item.origin) || item.origin,
          username: typeof item.username === 'string' ? item.username : '',
          cipher: item.cipher,
          created: Number(item.created) || Date.now(),
          updated: Number(item.updated) || Number(item.created) || Date.now(),
          uses: Number(item.uses) || 0
        }))
      }
    } catch {
      entries = []
    }
    this.entries = entries
    return entries
  }

  /** Geçici dosyaya yazıp yeniden adlandırarak atomik kayıt sağlar. */
  _write(entries) {
    this.entries = entries
    try {
      const dir = path.dirname(this.file || 'passwords.json')
      fs.mkdirSync(dir, { recursive: true })
      const temp = path.join(
        dir,
        `.${path.basename(this.file || 'passwords.json')}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
      )
      try {
        fs.writeFileSync(temp, JSON.stringify(entries, null, 2), 'utf8')
        try {
          fs.renameSync(temp, this.file)
        } catch (err) {
          // Windows'ta hedef dosya bazen doğrudan değiştirilemez.
          if (!err || !['EPERM', 'EACCES', 'EEXIST'].includes(err.code)) throw err
          try { fs.rmSync(this.file, { force: true }) } catch { /* yoksay */ }
          fs.renameSync(temp, this.file)
        }
      } finally {
        try { fs.rmSync(temp, { force: true }) } catch { /* yoksay */ }
      }
      return true
    } catch {
      return false
    }
  }

  _encrypt(password) {
    try {
      if (!this.safeStorage || !this.available()) return null
      return this.safeStorage.encryptString(password).toString('base64')
    } catch {
      return null
    }
  }

  _decrypt(cipher) {
    try {
      if (!this.safeStorage) return null
      return String(this.safeStorage.decryptString(Buffer.from(cipher, 'base64')))
    } catch {
      return null
    }
  }

  list() {
    try {
      return this._load().map((entry) => ({
        id: entry.id,
        origin: entry.origin,
        username: entry.username,
        created: entry.created,
        updated: entry.updated,
        uses: entry.uses
      }))
    } catch {
      return []
    }
  }

  find(origin) {
    try {
      const target = normalizeOrigin(origin)
      if (!target) return []
      return this._load()
        .filter((entry) => entry.origin === target)
        .map((entry) => ({ id: entry.id, username: entry.username }))
    } catch {
      return []
    }
  }

  _revealById(id) {
    try {
      const entries = this._load()
      const entry = entries.find((item) => item.id === String(id))
      if (!entry) return null
      const password = this._decrypt(entry.cipher)
      if (password === null) return null
      entry.uses = (Number(entry.uses) || 0) + 1
      this._write(entries)
      return {
        id: entry.id,
        origin: entry.origin,
        username: entry.username,
        password
      }
    } catch {
      return null
    }
  }

  get(id, expectedOrigin) {
    try {
      const target = normalizeOrigin(expectedOrigin)
      if (!target) return null
      const entry = this._load().find((item) => item.id === String(id))
      if (!entry || entry.origin !== target) return null
      return this._revealById(id)
    } catch {
      return null
    }
  }

  /** Yalnızca dahili parola sayfası için; arayüz IPC koruması zorunludur. */
  reveal(id) {
    try {
      return this._revealById(id)
    } catch {
      return null
    }
  }

  /**
   * Parolayı kullanım sayacını artırmadan döndürür. Yalnızca ana süreçteki
   * sızıntı denetimi gibi işlemler içindir; IPC'ye doğrudan bağlanmaz.
   */
  peek(id) {
    try {
      const entry = this._load().find((item) => item.id === String(id))
      if (!entry) return null
      const password = this._decrypt(entry.cipher)
      if (password === null) return null
      return {
        id: entry.id,
        origin: entry.origin,
        username: entry.username,
        password
      }
    } catch {
      return null
    }
  }

  save(input) {
    try {
      const origin = normalizeOrigin(input && input.origin)
      if (!origin) return { ok: false, id: null, error: 'Geçersiz site adresi' }
      if (!input || typeof input.password !== 'string') {
        return { ok: false, id: null, error: 'Parola metin olmalı' }
      }
      const username = typeof input.username === 'string' ? input.username : ''
      const cipher = this._encrypt(input.password)
      if (!cipher) return { ok: false, id: null, error: 'Şifreleme kullanılamıyor' }

      const entries = this._load()
      const now = Date.now()
      const existing = entries.find((item) => item.origin === origin && item.username === username)
      let id
      if (existing) {
        id = existing.id
        existing.cipher = cipher
        existing.updated = now
      } else {
        id = newId()
        entries.push({
          id,
          origin,
          username,
          cipher,
          created: now,
          updated: now,
          uses: 0
        })
      }
      if (!this._write(entries)) return { ok: false, id: null, error: 'Parola kaydedilemedi' }
      return { ok: true, id, error: '' }
    } catch {
      return { ok: false, id: null, error: 'Parola kaydedilemedi' }
    }
  }

  remove(id) {
    try {
      const target = String(id)
      const entries = this._load().filter((item) => item.id !== target)
      return { ok: this._write(entries) }
    } catch {
      return { ok: false }
    }
  }

  clear() {
    try {
      return { ok: this._write([]) }
    } catch {
      return { ok: false }
    }
  }
}

module.exports = { PasswordManager }
