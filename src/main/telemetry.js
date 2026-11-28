'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const MAX_LOG_BYTES = 1024 * 1024
const MAX_LOG_ROTATIONS = 2
const MAX_FILES = 20
const MAX_STRING = 2000
const LAST_LOG_LINES = 40
const SENSITIVE_KEY = /(key|pass|secret|token|credential|auth|authorization|cookie|session)/i
const SENSITIVE_QUERY = /^(key|pass|password|secret|token|credential|auth|authorization|cookie|session|api[_-]?key|access[_-]?token|refresh[_-]?token)$/i
const BEARER_RE = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi
const LONG_TOKEN_RE = /\b[A-Za-z0-9_\-]{32,}\b/g
// Serbest metindeki "şifre: abc123" / "token=xyz" gibi kısa sırlar.
const LABEL_SECRET_RE = /(şifre|parola|password|passwd|pwd|secret|token|api[_\s-]?key|apikey|syncpass|authorization|auth|cookie)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi

function getElectron() {
  try {
    return require('electron')
  } catch {
    return null
  }
}

function getApp() {
  const electron = getElectron()
  return electron && electron.app ? electron.app : null
}

function getNet() {
  const electron = getElectron()
  return electron && electron.net ? electron.net : null
}

function safeMkdir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true })
  } catch {
    /* yoksay */
  }
}

function truncateString(value, max = MAX_STRING) {
  const text = String(value == null ? '' : value)
  if (text.length <= max) return text
  return text.slice(0, max) + `...[truncated ${text.length - max}]`
}

function redactUrlString(text) {
  let value = String(text)
  // URL userinfo ve hassas query parametreleri
  value = value.replace(/\bhttps?:\/\/[^\s"'<>]+/gi, (match) => {
    try {
      const url = new URL(match)
      if (url.username || url.password) {
        url.username = '[redacted]'
        url.password = ''
      }
      for (const key of [...url.searchParams.keys()]) {
        if (SENSITIVE_QUERY.test(key) || SENSITIVE_KEY.test(key)) {
          url.searchParams.set(key, '[redacted]')
        }
      }
      return url.toString()
    } catch {
      return match.replace(/\/\/[^/@\s]+@/g, '//[redacted]@')
    }
  })
  value = value.replace(BEARER_RE, 'Bearer [redacted]')
  value = value.replace(LABEL_SECRET_RE, (match, label) => `${label}=[redacted]`)
  value = value.replace(LONG_TOKEN_RE, (token) => {
    if (/^\d+$/.test(token)) return token
    if (token.length >= 48) return '[redacted-token]'
    return token
  })
  return value
}

function redact(value, seen = new WeakSet(), depth = 0) {
  if (value == null) return value
  if (depth > 8) return '[redacted-depth]'

  if (typeof value === 'string') {
    return truncateString(redactUrlString(value))
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'function') return `[function ${value.name || 'anonymous'}]`
  if (typeof value === 'symbol') return value.toString()

  if (value instanceof Error) {
    return {
      name: redact(value.name, seen, depth + 1),
      message: redact(value.message, seen, depth + 1),
      stack: redact(value.stack, seen, depth + 1)
    }
  }

  if (Buffer.isBuffer(value)) {
    return `[buffer ${value.length}]`
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) return '[circular]'
    seen.add(value)
    return value.slice(0, 100).map((item) => redact(item, seen, depth + 1))
  }

  if (typeof value === 'object') {
    if (seen.has(value)) return '[circular]'
    seen.add(value)
    const out = {}
    const entries = Object.entries(value).slice(0, 100)
    for (const [key, val] of entries) {
      if (SENSITIVE_KEY.test(String(key))) {
        out[key] = '[redacted]'
      } else {
        out[key] = redact(val, seen, depth + 1)
      }
    }
    return out
  }

  return truncateString(String(value))
}

function isPlaceholderEndpoint(url) {
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.toLowerCase()
    return host === 'example.com' || host === 'www.example.com' || host.endsWith('.example')
  } catch {
    return false
  }
}

function isValidEndpoint(endpoint) {
  const value = String(endpoint || '').trim()
  if (!value) return false
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  if (parsed.username || parsed.password) return false
  if (isPlaceholderEndpoint(value)) return false
  return true
}

function safeReadDir(dir) {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}

function safeStat(file) {
  try {
    return fs.statSync(file)
  } catch {
    return null
  }
}

function safeUnlink(file) {
  try {
    fs.unlinkSync(file)
    return true
  } catch {
    return false
  }
}

function safeReadText(file, maxBytes = 256 * 1024) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) return ''
    const size = Math.min(stat.size, maxBytes)
    if (size <= 0) return ''
    const fd = fs.openSync(file, 'r')
    try {
      const buf = Buffer.alloc(size)
      fs.readSync(fd, buf, 0, size, Math.max(0, stat.size - size))
      return buf.toString('utf8')
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return ''
  }
}

function pruneFiles(dir, maxFiles, matcher) {
  const files = safeReadDir(dir)
    .filter((name) => matcher(name))
    .map((name) => {
      const full = path.join(dir, name)
      const stat = safeStat(full)
      return { name, full, mtime: stat ? stat.mtimeMs : 0 }
    })
    .sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name))

  for (const item of files.slice(maxFiles)) {
    safeUnlink(item.full)
  }
  return files.slice(0, maxFiles)
}

class TelemetryManager {
  constructor(store) {
    this.store = store
    this.sent = 0
    this.lastError = ''
    this._queueFlush = null
    this._dirsEnsured = false
  }

  _settings() {
    const raw = this.store && typeof this.store.get === 'function' ? this.store.get('settings') : null
    return raw && typeof raw === 'object' ? raw : {}
  }

  _saveSettings(patch) {
    if (!this.store || typeof this.store.get !== 'function' || typeof this.store.set !== 'function') return
    const current = this._settings()
    const next = { ...current, ...patch }
    this.store.set('settings', next)
  }

  _userDataDir() {
    const app = getApp()
    if (app && typeof app.getPath === 'function') {
      try {
        return app.getPath('userData')
      } catch {
        /* yoksay */
      }
    }
    return path.join(process.cwd(), '.nexora-userdata')
  }

  _logDir() {
    return path.join(this._userDataDir(), 'logs')
  }

  _logPath() {
    return path.join(this._logDir(), 'nexora.log')
  }

  _crashDir() {
    return path.join(this._userDataDir(), 'crash-reports')
  }

  _queueDir() {
    return path.join(this._userDataDir(), 'telemetry-queue')
  }

  _ensureDirs() {
    if (this._dirsEnsured) return
    safeMkdir(this._logDir())
    this._dirsEnsured = true
  }

  _ensureOptInDirs() {
    safeMkdir(this._crashDir())
    safeMkdir(this._queueDir())
  }

  _telemetryId() {
    const settings = this._settings()
    const existing = typeof settings.telemetryId === 'string' ? settings.telemetryId.trim() : ''
    if (existing) return existing
    const id = crypto.randomUUID()
    this._saveSettings({ telemetryId: id })
    return id
  }

  _enabled() {
    return this._settings().telemetryEnabled === true
  }

  _endpoint() {
    const value = this._settings().telemetryEndpoint
    return typeof value === 'string' ? value.trim() : ''
  }

  _endpointValid() {
    return isValidEndpoint(this._endpoint())
  }

  _optedIn() {
    return this._enabled() && this._endpointValid()
  }

  configure(settings) {
    if (!settings || typeof settings !== 'object') return this.status()
    const patch = {}
    if (Object.prototype.hasOwnProperty.call(settings, 'telemetryEnabled')) {
      patch.telemetryEnabled = settings.telemetryEnabled === true
    }
    if (Object.prototype.hasOwnProperty.call(settings, 'telemetryEndpoint')) {
      patch.telemetryEndpoint = typeof settings.telemetryEndpoint === 'string' ? settings.telemetryEndpoint.trim() : ''
    }
    if (Object.prototype.hasOwnProperty.call(settings, 'telemetryId')) {
      const id = typeof settings.telemetryId === 'string' ? settings.telemetryId.trim() : ''
      if (id) patch.telemetryId = id
    }
    if (Object.keys(patch).length) this._saveSettings(patch)
    if (this._optedIn()) this._ensureOptInDirs()
    return this.status()
  }

  _rotateLogsIfNeeded(nextBytes) {
    const logPath = this._logPath()
    const stat = safeStat(logPath)
    if (!stat || stat.size + nextBytes <= MAX_LOG_BYTES) return

    for (let i = MAX_LOG_ROTATIONS; i >= 1; i -= 1) {
      const src = i === 1 ? logPath : path.join(this._logDir(), `nexora.${i - 1}.log`)
      const dest = path.join(this._logDir(), `nexora.${i}.log`)
      if (!safeStat(src)) continue
      try {
        if (safeStat(dest)) fs.unlinkSync(dest)
      } catch {
        /* yoksay */
      }
      try {
        fs.renameSync(src, dest)
      } catch {
        /* yoksay */
      }
    }
  }

  _writeLog(level, message, meta) {
    this._ensureDirs()
    const entry = {
      ts: new Date().toISOString(),
      level: String(level || 'info'),
      message: truncateString(redactUrlString(String(message == null ? '' : message))),
      meta: redact(meta)
    }
    const line = JSON.stringify(entry) + '\n'
    const bytes = Buffer.byteLength(line, 'utf8')
    try {
      this._rotateLogsIfNeeded(bytes)
      fs.appendFileSync(this._logPath(), line, 'utf8')
    } catch {
      /* yerel log yazılamadıysa sessizce geç */
    }
    return entry
  }

  _recentLogLines(limit = LAST_LOG_LINES) {
    const text = safeReadText(this._logPath(), 512 * 1024)
    if (!text) return []
    const lines = text.split(/\r?\n/).filter(Boolean)
    return lines.slice(-Math.max(0, limit)).map((line) => {
      try {
        return redact(JSON.parse(line))
      } catch {
        return truncateString(redactUrlString(line))
      }
    })
  }

  _writeJsonFile(dir, prefix, obj) {
    safeMkdir(dir)
    const name = `${prefix}-${Date.now()}-${process.pid}-${Math.random().toString(16).slice(2, 8)}.json`
    const file = path.join(dir, name)
    const payload = JSON.stringify(redact(obj), null, 2)
    fs.writeFileSync(file, payload, 'utf8')
    return file
  }

  _listJsonFiles(dir) {
    return safeReadDir(dir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => {
        const full = path.join(dir, name)
        const stat = safeStat(full)
        return { name, full, mtime: stat ? stat.mtimeMs : 0, size: stat ? stat.size : 0 }
      })
      .sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name))
  }

  info(message, meta) {
    return this._writeLog('info', message, meta)
  }

  warn(message, meta) {
    return this._writeLog('warn', message, meta)
  }

  error(message, meta) {
    return this._writeLog('error', message, meta)
  }

  _appVersion() {
    const app = getApp()
    if (app && typeof app.getVersion === 'function') {
      try { return app.getVersion() } catch { /* yoksay */ }
    }
    try {
      const pkg = require('../../package.json')
      return pkg && pkg.version ? String(pkg.version) : ''
    } catch {
      return ''
    }
  }

  crash(kind, detail) {
    const entry = {
      ts: new Date().toISOString(),
      kind: truncateString(String(kind || 'unknown'), 120),
      detail: redact(detail),
      appVersion: this._appVersion(),
      versions: {
        electron: process.versions.electron || '',
        chrome: process.versions.chrome || '',
        node: process.versions.node || ''
      },
      platform: process.platform,
      arch: process.arch,
      recentLogs: this._recentLogLines(LAST_LOG_LINES)
    }

    this._writeLog('error', `crash:${entry.kind}`, { detail: entry.detail })

    if (this._optedIn()) {
      this._ensureOptInDirs()
      try {
        this._writeJsonFile(this._crashDir(), 'crash', entry)
        pruneFiles(this._crashDir(), MAX_FILES, (name) => name.startsWith('crash-') && name.endsWith('.json'))
      } catch {
        /* rapor yazılamadı */
      }
      try {
        this._writeJsonFile(this._queueDir(), 'event', { type: 'crash', ...entry })
        pruneFiles(this._queueDir(), MAX_FILES, (name) => name.endsWith('.json'))
      } catch {
        /* kuyruk yazılamadı */
      }
    }

    return redact(entry)
  }

  status() {
    const endpoint = this._endpoint()
    const endpointValid = this._endpointValid()
    const pending = this._listJsonFiles(this._queueDir()).length
    const reports = this._listJsonFiles(this._crashDir()).length
    return {
      supported: true,
      enabled: this._enabled(),
      endpointHas: !!endpoint,
      endpointValid,
      telemetryId: this._telemetryId(),
      logPath: this._logPath(),
      crashDir: this._crashDir(),
      pending,
      reports,
      sent: this.sent,
      lastError: this.lastError || ''
    }
  }

  logs(limit = 200) {
    const max = Math.max(0, Math.min(Number(limit) || 0, 1000))
    const text = safeReadText(this._logPath(), 1024 * 1024)
    if (!text) return []
    const lines = text.split(/\r?\n/).filter(Boolean)
    return lines.slice(-max).map((line, index) => {
      try {
        const parsed = JSON.parse(line)
        const redacted = redact(parsed)
        return {
          id: `${parsed.ts || 'log'}-${index}`,
          ts: String((redacted && redacted.ts) || parsed.ts || ''),
          level: String((redacted && redacted.level) || parsed.level || 'info'),
          message: String((redacted && redacted.message) || parsed.message || ''),
          meta: redacted && Object.prototype.hasOwnProperty.call(redacted, 'meta') ? redacted.meta : undefined
        }
      } catch {
        return {
          id: `log-${index}`,
          ts: '',
          level: 'info',
          message: truncateString(redactUrlString(line)),
          meta: undefined
        }
      }
    })
  }

  reports() {
    return this._listJsonFiles(this._crashDir())
      .slice(0, MAX_FILES)
      .map((item) => {
        let summary = { kind: 'unknown', ts: '' }
        try {
          const raw = fs.readFileSync(item.full, 'utf8')
          const parsed = JSON.parse(raw)
          summary = {
            kind: truncateString(String(parsed.kind || 'unknown'), 120),
            ts: String(parsed.ts || ''),
            appVersion: String(parsed.appVersion || '')
          }
        } catch {
          /* bozuk rapor */
        }
        return {
          name: item.name,
          path: item.full,
          size: item.size,
          mtime: item.mtime,
          ...summary
        }
      })
  }

  clearLogs() {
    this._ensureDirs()
    const dir = this._logDir()
    for (const name of safeReadDir(dir)) {
      if (/^nexora(\.\d+)?\.log$/i.test(name)) safeUnlink(path.join(dir, name))
    }
    return { ok: true }
  }

  clearReports() {
    const dir = this._crashDir()
    for (const name of safeReadDir(dir)) {
      if (name.endsWith('.json')) safeUnlink(path.join(dir, name))
    }
    return { ok: true }
  }

  async flushQueue() {
    if (!this._optedIn()) {
      return { ok: false, sent: 0, pending: this._listJsonFiles(this._queueDir()).length, reason: 'disabled' }
    }

    const net = getNet()
    if (!net || typeof net.fetch !== 'function') {
      this.lastError = 'electron.net kullanılamıyor'
      return { ok: false, sent: 0, pending: this._listJsonFiles(this._queueDir()).length, reason: 'no-net' }
    }

    this._ensureOptInDirs()
    const endpoint = this._endpoint()
    const files = this._listJsonFiles(this._queueDir()).slice().reverse() // oldest first
    let sentNow = 0

    for (const item of files) {
      let payload
      try {
        payload = fs.readFileSync(item.full, 'utf8')
        JSON.parse(payload)
      } catch {
        safeUnlink(item.full)
        continue
      }

      try {
        const res = await net.fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: payload
        })
        if (res && res.ok) {
          safeUnlink(item.full)
          this.sent += 1
          sentNow += 1
          this.lastError = ''
        } else {
          const status = res ? res.status : 'unknown'
          this.lastError = `HTTP ${status}`
          break
        }
      } catch (err) {
        this.lastError = truncateString(redactUrlString(err && err.message ? err.message : String(err)), 300)
        break
      }
    }

    pruneFiles(this._queueDir(), MAX_FILES, (name) => name.endsWith('.json'))
    return {
      ok: this.lastError === '',
      sent: sentNow,
      pending: this._listJsonFiles(this._queueDir()).length,
      lastError: this.lastError
    }
  }

  async close() {
    if (!this._optedIn()) return
    try {
      await this.flushQueue()
    } catch {
      /* yoksay */
    }
  }
}

module.exports = { TelemetryManager, redact }
