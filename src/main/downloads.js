'use strict'

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { spawn } = require('node:child_process')
const { app, shell, dialog } = require('electron')
const { isArchiveFile } = require('./archives')
const { isExecutableFile } = require('./util')
const {
  clampInt,
  findDefender,
  isInstallerFile,
  isRiskyDownload,
  normalizeHash,
  parseDefenderResult,
  sha256File
} = require('./download-utils')
const { SegmentedDownload, probeRange } = require('./segmented-download')
const { FtpStreamDownload } = require('./ftp-download')
const tcpTransport = require('./tcp')
const { createTcpRequestFactory, isTcpEligible } = require('./tcp-http')
const { createFtpRequestFactory, isFtpEligible, parseFtpUrl } = require('./ftp')

let nextId = 1

const ACTIVE_STATES = new Set(['queued', 'probing', 'progressing', 'confirming'])
const HISTORY_LIMIT = 100
const PRUNE_LIMIT = 200
const SCAN_TIMEOUT = 120000
const SPEED_TICK = 500
const SCHEDULE_TICK = 2000
const MAX_SPEED_SAMPLES = 60
const RETRY_BACKOFF_BASE = 1000

const CATEGORY_IMAGE_RE = /\.(jpe?g|png|gif|webp|svg|bmp|ico|tiff|avif|heic)$/i
const CATEGORY_VIDEO_RE = /\.(mp4|webm|mkv|avi|mov|wmv|flv|m4v|3gp|ogv)$/i
const CATEGORY_AUDIO_RE = /\.(mp3|wav|ogg|aac|flac|m4a|wma|opus|aiff)$/i
const CATEGORY_ARCHIVE_RE = /\.(zip|rar|7z|tar|gz|bz2|xz|cab|iso|jar|apk|crx)$/i
const CATEGORY_DOCUMENT_RE = /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|txt|rtf|odt|ods|odp|csv|md|html|htm)$/i
const CATEGORY_EXECUTABLE_RE = /\.(exe|msi|bat|cmd|com|scr|ps1|hta|js|vbs|psm1|msp|mst)$/i

function categoryFor(filename, mime) {
  const name = String(filename || '').toLowerCase()
  const m = String(mime || '').toLowerCase()
  if (CATEGORY_IMAGE_RE.test(name) || /^image\//i.test(m)) return 'image'
  if (CATEGORY_VIDEO_RE.test(name) || /^video\//i.test(m)) return 'video'
  if (CATEGORY_AUDIO_RE.test(name) || /^audio\//i.test(m)) return 'audio'
  if (CATEGORY_ARCHIVE_RE.test(name) || /^(application\/(zip|x-7z-compressed|vnd\.rar|x-tar|gzip|x-gzip|x-bzip2|x-xz|x-cab)|application\/vnd\.android\.package-archive|application\/java-archive)/i.test(m)) return 'archive'
  if (CATEGORY_DOCUMENT_RE.test(name) || /^(application\/(pdf|msword|vnd\.|x-)|text\/)/i.test(m)) return 'document'
  if (CATEGORY_EXECUTABLE_RE.test(name) || /^(application\/(vnd\.windows|x-msdownload|x-msdos|x-executable|x-apple-diskimage))/i.test(m)) return 'executable'
  return 'other'
}

function filenameFromURL(url) {
  try {
    const parsed = new URL(String(url || ''))
    const name = decodeURIComponent(path.basename(parsed.pathname))
    return name && name !== '/' ? name : ''
  } catch {
    return ''
  }
}

function uniquePath(dir, filename) {
  const safe = String(filename || 'indirme').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
  const ext = path.extname(safe)
  const base = path.basename(safe, ext)
  let candidate = path.join(dir, safe)
  let n = 1
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${n})${ext}`)
    n++
  }
  return candidate
}

function isActiveState(state) {
  return ACTIVE_STATES.has(state)
}

function numberOr(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

/** İndirme yöneticisi: tüm oturumlardaki indirmeleri izler. */
class DownloadManager extends EventEmitter {
  constructor(store) {
    super()
    this.store = store
    this.items = []
    this.byId = new Map()
    this.attached = new WeakSet()
    this.lastSession = null

    this.queue = []
    this.pumping = false
    this.autoPaused = new Set()
    this.throttleTimer = null
    this.lastRateAt = Date.now()
    this.lastRateBytes = 0
    this.credit = 0

    this.bypassSegmented = new Set()

    this.scanQueue = []
    this.scanning = false

    /* Hız grafiği örnekleri: id -> [{t, speed, received}] */
    this.speedSamples = new Map()

    /* Otomatik yeniden deneme durumu: id -> {attempts, nextAt, delay} */
    this.retryState = new Map()

    /* Aynalı sunucu URL'leri: url -> [mirrorUrl, ...] */
    this.mirrorUrls = new Map()

    /* C++ TCP istek fabrikası yalnızca ilk kullanımda oluşturulur. */
    this._tcpFactory = null

    this.speedTimer = setInterval(() => this.tickSpeed(), SPEED_TICK)
    if (typeof this.speedTimer.unref === 'function') this.speedTimer.unref()

    this.scheduleTimer = setInterval(() => this.tickSchedule(), SCHEDULE_TICK)
    if (typeof this.scheduleTimer.unref === 'function') this.scheduleTimer.unref()

    const saved = store.get('downloadHistory', [])
    if (Array.isArray(saved)) {
      for (const raw of saved) {
        if (!raw || typeof raw.id !== 'number' || !raw.filename) continue
        const rec = { ...raw }
        /* Uygulama kapanırken yarıda kalan kayıtlar canlı DownloadItem
           olmadan sürdürülemez; geçmişte kesilmiş olarak gösterilir. */
        if (isActiveState(rec.state)) rec.state = 'interrupted'
        rec.queued = false
        rec.paused = false
        rec.throttled = false
        rec.userPaused = false
        rec.canResume = false
        rec.mode = rec.mode === 'segmented' ? 'segmented' : 'native'
        rec.hashState = rec.sha256 ? 'done' : ''
        rec.received = numberOr(rec.received)
        rec.total = numberOr(rec.total)
        rec.speed = 0
        rec.category = rec.category || categoryFor(rec.filename, rec.mime)
        rec.retryCount = Number(rec.retryCount || 0)
        rec.maxRetries = Number(rec.maxRetries || 0)
        rec.scheduleAt = Number(rec.scheduleAt || 0)
        rec.mirrorUrls = Array.isArray(rec.mirrorUrls) ? rec.mirrorUrls : []
        rec.speedHistory = Array.isArray(rec.speedHistory) ? rec.speedHistory : []
        rec.transport = rec.transport === 'tcp' || rec.transport === 'ftp' ? rec.transport : 'chromium'
        if (rec.scan && rec.scan.state === 'pending') {
          rec.scan = { state: 'error', detail: 'Tarama tamamlanmadı' }
        }
        if (!('archive' in rec)) rec.archive = !!isArchiveFile(rec.path, rec.mime, rec.filename)
        this.items.push(rec)
        this.byId.set(rec.id, { rec, item: null, session: null, engine: null })
        if (rec.id >= nextId) nextId = rec.id + 1
        if (rec.scheduleAt && rec.scheduleAt > Date.now()) {
          this.scheduleTimer /* zaten çalışıyor */
        }
      }
    }
  }

  settings() {
    return this.store.get('settings') || {}
  }

  dir() {
    const configured = this.settings().downloadsDir
    if (typeof configured === 'string' && configured.trim()) {
      const resolved = path.resolve(configured.trim())
      if (path.isAbsolute(resolved)) return resolved
    }
    return app.getPath('downloads')
  }

  concurrency() {
    return clampInt(this.settings().downloadConcurrency, 3, 1, 8)
  }

  segments() {
    return clampInt(this.settings().downloadSegments, 4, 2, 8)
  }

  speedLimitBps() {
    return clampInt(this.settings().downloadSpeedLimit, 0, 0, 1048576) * 1024
  }

  autoRetry() {
    return this.settings().downloadAutoRetry !== false
  }

  maxRetries() {
    return clampInt(this.settings().downloadMaxRetries, 3, 0, 10)
  }

  retryDelayBase() {
    return clampInt(this.settings().downloadRetryDelay, 10, 1, 3600) * 1000
  }

  proxyRules() {
    return String(this.settings().downloadProxy || '').trim()
  }

  speedGraphEnabled() {
    return this.settings().downloadSpeedGraph !== false
  }

  /* --------------------------- TCP aktarım katmanı -------------------------- */

  /**
   * C++ TCP motoru varsayılan olarak kapalıdır. Açıldığında yalnızca düz
   * `http://` indirmeleri kullanır; HTTPS, proxy, çerez ve TLS Chromium'da
   * kalır. Native eklenti yoksa aynı sözleşme Node.js `net` ile sağlanır.
   */
  tcpEnabled() {
    return this.settings().downloadTcpEngine === true
  }

  tcpFactory() {
    if (!this.tcpEnabled()) return null
    if (!this._tcpFactory) this._tcpFactory = createTcpRequestFactory(tcpTransport)
    return this._tcpFactory
  }

  /**
   * FTP için Chromium'da hiçbir aktarım yolu yoktur; bu yüzden FTP her
   * zaman C++ TCP katmanını (yoksa JS `net` yedeğini) kullanır. FTPS
   * bağlantılarında TLS, Node.js TLS yığınıyla sağlanır.
   */
  ftpFactory() {
    return createFtpRequestFactory(tcpTransport, {
      verifyTls: this.settings().ftpVerifyTls !== false
    })
  }

  transportFactory(url) {
    if (isFtpEligible(url)) return this.ftpFactory()
    const factory = this.tcpFactory()
    return factory && isTcpEligible(url) ? factory : null
  }

  transportName(url) {
    if (isFtpEligible(url)) return 'ftp'
    return this.transportFactory(url) ? 'tcp' : 'chromium'
  }

  tcpStatus() {
    return {
      ...tcpTransport.status(),
      enabled: this.tcpEnabled(),
      ftpEnabled: true,
      eligibleProtocols: ['http:'],
      ftpProtocols: ['ftp:', 'ftps:', 'ftpes:']
    }
  }

  applyProxy(session) {
    const rules = this.proxyRules()
    if (!rules || !session || typeof session.setProxy !== 'function') return
    try {
      const config = {}
      const parts = rules.split(';')
      for (const part of parts) {
        const kv = part.split('=')
        if (kv.length === 2) {
          const key = kv[0].trim()
          const value = kv[1].trim()
          if (key === 'http' || key === 'https' || key === 'ftp') {
            config[key] = value
          } else if (key === 'bypass') {
            config.proxyBypassRules = value
          }
        }
      }
      if (Object.keys(config).length) {
        session.setProxy(config)
      }
    } catch {
      /* proxy ayarı uygulanamazsa yoksay */
    }
  }

  sampleSpeed(id, speed, received) {
    if (!this.speedGraphEnabled()) return
    let samples = this.speedSamples.get(id)
    if (!samples) {
      samples = []
      this.speedSamples.set(id, samples)
    }
    samples.push({ t: Date.now(), speed, received })
    if (samples.length > MAX_SPEED_SAMPLES) samples.shift()
  }

  getSpeedHistory(id) {
    return this.speedSamples.get(id) || []
  }

  clearSpeedHistory(id) {
    this.speedSamples.delete(id)
  }

  setMirrors(url, mirrors) {
    if (!Array.isArray(mirrors)) this.mirrorUrls.delete(url)
    else this.mirrorUrls.set(url, mirrors.filter((m) => typeof m === 'string' && m.trim()))
  }

  getMirrors(url) {
    return this.mirrorUrls.get(url) || []
  }

  /* ------------------------------- zamanlama ------------------------------ */

  scheduleDownload(id, at) {
    const rec = this.get(id)
    if (!rec) return false
    const scheduledAt = Number(at) || 0
    rec.scheduleAt = scheduledAt
    rec.maxRetries = this.maxRetries()
    this.changed()
    this.saveHistory()
    this.tickSchedule()
    return true
  }

  unscheduleDownload(id) {
    const rec = this.get(id)
    if (!rec) return false
    rec.scheduleAt = 0
    this.changed()
    this.saveHistory()
    return true
  }

  tickSchedule() {
    const now = Date.now()
    for (const rec of this.items) {
      if (!rec.scheduleAt || rec.scheduleAt <= now) continue
      if (rec.state !== 'queued' && rec.state !== 'progressing' && rec.state !== 'interrupted') continue
      if (rec.scheduleAt > now + 86400000) continue /* 24 günden ileri değerleri saymaz */
      const entry = this.byId.get(rec.id)
      if (!entry) continue
      if (rec.state === 'queued') continue /* zaten beklemede */
      if (rec.state === 'progressing') continue /* zaten devam ediyor */
      if (rec.state === 'interrupted' && rec.scheduleAt <= now) {
        /* zamanlanmış kesintiden devam */
        rec.state = 'queued'
        rec.queued = true
        rec.userPaused = false
        rec.throttled = false
        this.changed()
        this.pump()
      }
    }
  }

  /* ------------------------------- otomatik tekrar ------------------------------ */

  recordRetryAttempt(id) {
    const rec = this.get(id)
    if (!rec) return false
    const state = this.retryState.get(id) || { attempts: 0, delay: this.retryDelayBase() }
    state.attempts++
    state.nextAt = Date.now() + state.delay
    state.delay = Math.min(state.delay * 2, 300000) /* en fazla 5 dk */
    this.retryState.set(id, state)
    rec.retryCount = state.attempts
    this.changed()
    return true
  }

  clearRetryState(id) {
    this.retryState.delete(id)
    const rec = this.get(id)
    if (rec) rec.retryCount = 0
  }

  async autoRetry(id) {
    const rec = this.get(id)
    if (!rec) return false
    if (!this.autoRetry()) return false
    const max = rec.maxRetries || this.maxRetries()
    const state = this.retryState.get(id) || { attempts: 0 }
    if (state.attempts >= max) return false
    const now = Date.now()
    if (state.nextAt && now < state.nextAt) return false
    this.recordRetryAttempt(id)
    return this.retry(id)
  }

  /* ------------------------------- eylem ------------------------------ */

  attach(session, isPrivate = false, blocked = null) {
    if (this.attached.has(session)) return
    this.attached.add(session)
    if (!isPrivate && !this.lastSession) this.lastSession = session
    this.applyProxy(session)
    session.on('will-download', (event, item) => {
      const url = String(item.getURL() || '')
      let reject = false
      if (typeof blocked === 'function') {
        try {
          reject = !!blocked(url)
        } catch {
          reject = false
        }
      }
      if (reject) {
        try { event.preventDefault() } catch { /* yoksay */ }
        try { item.cancel() } catch { /* yoksay */ }
        this.emit('blocked', { url })
        return
      }
      this.begin({ event, item, session, isPrivate, url })
    })
  }

  begin({ event, item, session, isPrivate, url, mirrors }) {
    let protocol = ''
    try { protocol = new URL(url).protocol } catch { protocol = '' }
    if (!['http:', 'https:', 'blob:', 'data:', 'file:', 'ftp:', 'ftps:', 'ftpes:'].includes(protocol)) {
      try { event.preventDefault() } catch { /* yoksay */ }
      try { item.cancel() } catch { /* yoksay */ }
      return
    }

    const suggested = String(item.getFilename() || '')
    const filename = suggested || filenameFromURL(url) || 'indirme'
    const settings = this.settings()
    const category = categoryFor(filename, item.getMimeType())

    const warnInstaller = settings.warnInstallers !== false && isInstallerFile(filename)
    const bypass = this.bypassSegmented.delete(url)
    if (settings.segmentedDownloads === true && !bypass && !settings.askWhereToSave && !warnInstaller &&
      (protocol === 'http:' || protocol === 'https:')) {
      try { event.preventDefault() } catch { /* yoksay */ }
      try { item.cancel() } catch { /* yoksay */ }
      this.startTakeover({
        url,
        filename,
        mime: item.getMimeType(),
        session,
        isPrivate,
        category,
        mirrors
      })
      return
    }

    this.trackNative({ item, session, isPrivate, url, filename, warnInstaller, category, mirrors })
  }

  async askInstaller(rec, item) {
    let response = 0
    try {
      const result = await dialog.showMessageBox({
        type: 'warning',
        buttons: ['İptal', 'İndir'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: 'Yürütülebilir dosya indirmesi',
        message: `"${rec.filename}" yürütülebilir bir yükleyici.`,
        detail: 'Bu dosya bilgisayarınızda değişiklik yapabilir. Yalnızca güvendiğiniz kaynaklardan indirin. Nexora yürütülebilir dosyaları otomatik açmaz.'
      })
      response = result && result.response
    } catch {
      response = 0
    }

    if (rec.state !== 'confirming') return
    if (response === 1) {
      rec.state = 'queued'
      rec.queued = true
      if (!this.queue.includes(rec.id)) this.queue.push(rec.id)
      this.changed()
      this.pump()
      return
    }

    rec.reason = 'installer-declined'
    rec.warning = 'installer'
    try { item.cancel() } catch { /* yoksay */ }
    this.changed()
    this.emit('notice', {
      message: 'Yükleyici indirmesi güvenlik uyarısı nedeniyle iptal edildi.'
    })
  }

  baseRecord({ filename, url, mime, path: target, private: isPrivate, mode }) {
    return {
      id: nextId++,
      filename,
      url,
      mime: mime || '',
      total: 0,
      received: 0,
      state: 'queued',
      paused: false,
      path: target || '',
      startedAt: Date.now(),
      endedAt: 0,
      speed: 0,
      canResume: false,
      archive: false,
      private: !!isPrivate,
      mode,
      queued: false,
      userPaused: false,
      throttled: false,
      sha256: '',
      hashState: '',
      scan: null,
      verify: null,
      threat: false,
      warning: isInstallerFile(filename) ? 'installer' : '',
      reason: '',
      error: '',
      transport: mode === 'segmented' ? '' : 'chromium'
    }
  }

  trackNative({ item, session, isPrivate, url, filename, warnInstaller = false, category = '', mirrors = [] }) {
    const settings = this.settings()
    let target = ''
    if (settings.askWhereToSave) {
      try {
        item.setSaveDialogOptions({
          title: 'Dosyayı kaydet',
          defaultPath: path.basename(filename),
          filters: [{ name: 'Tüm dosyalar', extensions: ['*'] }]
        })
      } catch (err) {
        console.error('[nexora] kaydetme penceresi ayarlanamadı:', err.message)
      }
    } else {
      try {
        fs.mkdirSync(this.dir(), { recursive: true })
        target = uniquePath(this.dir(), filename)
        item.setSavePath(target)
      } catch (err) {
        console.error('[nexora] indirme yolu ayarlanamadı:', err.message)
      }
    }

    const rec = this.baseRecord({
      filename,
      url,
      mime: item.getMimeType(),
      path: target,
      private: isPrivate,
      mode: 'native'
    })
    rec.category = category || categoryFor(filename, item.getMimeType())
    rec.mirrorUrls = mirrors.slice()
    if (mirrors.length) this.mirrorUrls.set(url, mirrors.slice())
    rec.canResume = !!item.canResume()

    const entry = { rec, item, session, engine: null }
    this.items.unshift(rec)
    this.byId.set(rec.id, entry)
    this.bindNative(entry)

    if (warnInstaller) {
      rec.state = 'confirming'
      rec.paused = true
      try {
        if (!item.isPaused()) item.pause()
      } catch {
        /* uyarı yine gösterilir */
      }
      this.changed()
      this.askInstaller(rec, item)
      return rec
    }

    if (this.runningCount() >= this.concurrency()) {
      this.queueEntry(rec)
    } else {
      rec.state = 'progressing'
      this.changed()
    }
    return rec
  }

  bindNative(entry) {
    const { rec, item } = entry
    let lastTick = Date.now()
    let lastBytes = 0

    item.on('updated', (_event, state) => {
      if (rec.state !== 'confirming') {
        if (state === 'interrupted') rec.state = 'interrupted'
        else if (state === 'progressing' && rec.state !== 'queued') rec.state = 'progressing'
      }
      rec.received = item.getReceivedBytes()
      rec.total = item.getTotalBytes()
      rec.paused = item.isPaused()
      rec.throttled = this.autoPaused.has(rec.id)
      rec.canResume = item.canResume()
      const saved = item.getSavePath()
      if (saved) {
        rec.path = saved
        rec.filename = path.basename(saved) || rec.filename
      }
      if (state === 'interrupted' && rec.state !== 'queued') {
        this.queue = this.queue.filter((id) => id !== rec.id)
      }
      const now = Date.now()
      const dt = now - lastTick
      if (dt > 250) {
        rec.speed = Math.max(0, ((rec.received - lastBytes) / dt) * 1000)
        this.sampleSpeed(rec.id, rec.speed, rec.received)
        lastTick = now
        lastBytes = rec.received
      }
      this.changed()
    })

    item.once('done', (_event, state) => {
      rec.state = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted'
      rec.received = item.getReceivedBytes()
      rec.total = item.getTotalBytes() || rec.received
      rec.endedAt = Date.now()
      rec.speed = 0
      rec.paused = false
      rec.throttled = false
      rec.queued = false
      rec.userPaused = false
      this.autoPaused.delete(rec.id)
      this.queue = this.queue.filter((id) => id !== rec.id)
      const saved = item.getSavePath()
      if (saved) {
        rec.path = saved
        rec.filename = path.basename(saved) || rec.filename
      }
      if (rec.state !== 'completed' && rec.path && fs.existsSync(rec.path)) {
        try {
          /* İptal edilen indirmenin yarım dosyası diskte bırakılmaz;
             kesilen indirmeler ise devam ettirilebilmek için korunur. */
          if (rec.state === 'cancelled' || fs.statSync(rec.path).size === 0) {
            fs.unlinkSync(rec.path)
            rec.path = ''
          }
        } catch {
          /* yoksay */
        }
      }
      rec.archive = !!isArchiveFile(rec.path, rec.mime, rec.filename)
      entry.item = null
      this.changed()
      this.saveHistory()
      this.pump()
      if (rec.state === 'completed') {
        this.clearRetryState(rec.id)
        this.clearSpeedHistory(rec.id)
        this.finalize(rec)
      } else if (rec.state === 'interrupted' && this.autoRetry()) {
        this.autoRetry(rec.id)
      }
    })
  }

  /**
   * Chromium `ftp://`, `ftps://` ve `ftpes://` adreslerini yüklemediği için
   * indirme doğrudan buradan başlatılır. Adres çözümlenemezse `false` döner.
   */
  startFtp(url, session, opts = {}) {
    const parsed = parseFtpUrl(url)
    if (!parsed || parsed.directory) {
      this.emit('notice', { message: 'Geçersiz FTP adresi: bir dosya belirtin.' })
      return false
    }
    const filename = parsed.filename || filenameFromURL(url) || 'indirme'
    this.startTakeover({
      url,
      filename,
      mime: 'application/octet-stream',
      session,
      isPrivate: opts.private,
      category: categoryFor(filename, ''),
      ftp: true
    })
    return true
  }

  /** Toplam baytı ve aralık desteğini sınayıp parçalı indirmeyi başlatır. */
  startTakeover({ url, filename, mime, session, isPrivate, category = '', mirrors = [], ftp = false }) {
    let target = ''
    try {
      fs.mkdirSync(this.dir(), { recursive: true })
      target = uniquePath(this.dir(), filename)
    } catch (err) {
      this.emit('notice', { message: 'İndirme klasörü hazırlanamadı: ' + err.message })
      return
    }

    const rec = this.baseRecord({
      filename,
      url,
      mime,
      path: target,
      private: isPrivate,
      mode: 'segmented'
    })
    rec.ftp = !!ftp
    if (rec.ftp) rec.transport = 'ftp'
    rec.category = category || categoryFor(filename, mime)
    rec.mirrorUrls = mirrors.slice()
    if (mirrors.length) this.mirrorUrls.set(url, mirrors.slice())
    rec.state = 'probing'
    const entry = { rec, item: null, session, engine: null }
    this.items.unshift(rec)
    this.byId.set(rec.id, entry)
    this.changed()
    this.probeAndStart(rec, entry)
  }

  async probeAndStart(rec, entry) {
    const factory = this.transportFactory(rec.url)
    const probe = await probeRange(rec.url, entry.session, factory || undefined)
    if (rec.state === 'cancelled') return
    if (!probe) {
      if (rec.ftp) {
        this.failFtp(rec)
        return
      }
      this.fallbackNative(rec, entry.session)
      return
    }
    if (!probe.supported || !probe.total) {
      /* FTP'de aralık/boyut yoksa Chromium yedeği yoktur; tek akış indirmesine
         geçilir. Diğer protokollerde normal indirmeye düşülür. */
      if (rec.ftp) {
        rec.total = probe.total || 0
        rec.etag = probe.etag || ''
        rec.lastModified = probe.lastModified || ''
        rec.probe = probe
        if (this.runningCount() >= this.concurrency()) {
          this.queueEntry(rec)
        } else {
          rec.state = 'progressing'
          this.startSegmented(rec, entry, probe)
        }
        return
      }
      this.fallbackNative(rec, entry.session)
      return
    }
    rec.transport = this.transportName(rec.url)
    rec.total = probe.total
    rec.etag = probe.etag || ''
    rec.lastModified = probe.lastModified || ''
    rec.probe = probe
    if (this.runningCount() >= this.concurrency()) {
      this.queueEntry(rec)
    } else {
      rec.state = 'progressing'
      this.startSegmented(rec, entry, probe)
    }
  }

  startSegmented(rec, entry, probe) {
    if (rec.ftp && (!probe || probe.supported === false)) {
      this.startFtpStream(rec, entry, probe)
      return
    }
    rec.state = 'progressing'
    rec.queued = false
    rec.error = ''
    rec.stream = false
    const request = this.transportFactory(rec.url) || undefined
    rec.transport = this.transportName(rec.url)
    const engine = new SegmentedDownload({
      id: rec.id,
      url: rec.url,
      targetPath: rec.path,
      total: probe && probe.total ? probe.total : rec.total,
      etag: rec.etag || '',
      lastModified: rec.lastModified || '',
      segments: this.segments(),
      speedLimit: this.speedLimitBps(),
      session: entry.session,
      request,
      tempDir: `${rec.path}.nexora-part`
    })
    entry.engine = engine
    let lastTick = Date.now()
    let lastBytes = rec.received || 0

    engine.on('progress', ({ received, total, paused }) => {
      rec.received = received
      if (total) rec.total = total
      rec.paused = !!paused
      const now = Date.now()
      const dt = now - lastTick
      if (dt > 250) {
        rec.speed = Math.max(0, ((received - lastBytes) / dt) * 1000)
        this.sampleSpeed(rec.id, rec.speed, rec.received)
        lastTick = now
        lastBytes = received
      }
      this.changed()
    })

    engine.start().then((result) => {
      entry.engine = null
      if (rec.state === 'cancelled') return
      rec.state = 'completed'
      rec.received = result.received || rec.total
      rec.total = result.total || rec.total
      rec.endedAt = Date.now()
      rec.speed = 0
      rec.paused = false
      rec.throttled = false
      rec.queued = false
      rec.sha256 = result.hash || ''
      rec.hashState = rec.sha256 ? 'done' : ''
      rec.archive = !!isArchiveFile(rec.path, rec.mime, rec.filename)
      this.clearRetryState(rec.id)
      this.clearSpeedHistory(rec.id)
      this.changed()
      this.saveHistory()
      this.pump()
      this.finalize(rec)
    }).catch((error) => {
      entry.engine = null
      this.queue = this.queue.filter((id) => id !== rec.id)
      if (error && error.code === 'cancelled') {
        rec.state = 'cancelled'
      } else {
        rec.state = 'interrupted'
        rec.error = error && error.message ? error.message : 'Parçalı indirme başarısız'
        rec.canResume = true
      }
      rec.endedAt = Date.now()
      rec.speed = 0
      rec.paused = false
      rec.queued = false
      rec.userPaused = false
      this.changed()
      this.saveHistory()
      this.pump()
      if (rec.state === 'interrupted' && this.autoRetry()) {
        this.autoRetry(rec.id)
      }
    })
  }

  /* FTP'de SIZE/REST yoksa tek RETR akışı kullanılır. */
  startFtpStream(rec, entry, probe) {
    rec.state = 'progressing'
    rec.queued = false
    rec.error = ''
    rec.stream = true
    rec.transport = 'ftp'
    rec.total = (probe && probe.total) || rec.total || 0
    const engine = new FtpStreamDownload({
      id: rec.id,
      url: rec.url,
      targetPath: rec.path,
      total: rec.total,
      speedLimit: this.speedLimitBps(),
      request: this.transportFactory(rec.url),
      tempPath: `${rec.path}.nexora-part`
    })
    entry.engine = engine
    let lastTick = Date.now()
    let lastBytes = rec.received || 0

    engine.on('progress', ({ received, total, paused }) => {
      rec.received = received
      if (total) rec.total = total
      rec.paused = !!paused
      const now = Date.now()
      const dt = now - lastTick
      if (dt > 250) {
        rec.speed = Math.max(0, ((received - lastBytes) / dt) * 1000)
        this.sampleSpeed(rec.id, rec.speed, rec.received)
        lastTick = now
        lastBytes = received
      }
      this.changed()
    })

    engine.start().then((result) => {
      entry.engine = null
      if (rec.state === 'cancelled') return
      rec.state = 'completed'
      rec.received = result.received || rec.total
      rec.total = result.total || rec.total
      rec.endedAt = Date.now()
      rec.speed = 0
      rec.paused = false
      rec.throttled = false
      rec.queued = false
      rec.sha256 = result.hash || ''
      rec.hashState = rec.sha256 ? 'done' : ''
      rec.archive = !!isArchiveFile(rec.path, rec.mime, rec.filename)
      this.clearRetryState(rec.id)
      this.clearSpeedHistory(rec.id)
      this.changed()
      this.saveHistory()
      this.pump()
      this.finalize(rec)
    }).catch((error) => {
      entry.engine = null
      this.queue = this.queue.filter((id) => id !== rec.id)
      if (error && error.code === 'cancelled') {
        rec.state = 'cancelled'
      } else {
        rec.state = 'interrupted'
        rec.error = error && error.message ? error.message : 'FTP indirmesi başarısız'
        rec.canResume = true
      }
      rec.endedAt = Date.now()
      rec.speed = 0
      rec.paused = false
      rec.queued = false
      rec.userPaused = false
      this.changed()
      this.saveHistory()
      this.pump()
      if (rec.state === 'interrupted' && this.autoRetry()) {
        this.autoRetry(rec.id)
      }
    })
  }

  /* FTP'de Chromium yedeği yoktur: sunucuya ulaşılamıyorsa kayıt hata
     durumunda kalır, sessizce başka bir aktarıma geçilmez. */
  failFtp(rec) {
    const tempDir = `${rec.path}.nexora-part`
    fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {})
    fsp.rm(`${rec.path}.nexora-merge`, { force: true }).catch(() => {})
    rec.state = 'interrupted'
    rec.error = 'FTP sunucusuna bağlanılamadı veya dosya bulunamadı.'
    rec.canResume = true
    rec.endedAt = Date.now()
    rec.speed = 0
    rec.paused = false
    rec.queued = false
    this.changed()
    this.saveHistory()
    this.emit('notice', { message: rec.error })
  }

  fallbackNative(rec, session) {
    this.bypassSegmented.add(rec.url)
    const tempDir = `${rec.path}.nexora-part`
    this.dropRecord(rec.id)
    fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {})
    fsp.rm(`${rec.path}.nexora-merge`, { force: true }).catch(() => {})
    if (session && typeof session.downloadURL === 'function') {
      try {
        session.downloadURL(rec.url)
        this.emit('notice', { message: 'Sunucu parçalı indirmeyi desteklemiyor; normal indirmeye geçildi.' })
        return
      } catch (err) {
        this.emit('notice', { message: 'İndirme başlatılamadı: ' + err.message })
      }
    } else {
      this.emit('notice', { message: 'İndirme oturumu bulunamadı.' })
    }
  }

  dropRecord(id) {
    this.queue = this.queue.filter((value) => value !== id)
    this.autoPaused.delete(id)
    this.byId.delete(id)
    this.items = this.items.filter((rec) => rec.id !== id)
    this.changed()
  }

  cleanupTemp(rec) {
    if (!rec || !rec.path || rec.mode !== 'segmented' || rec.state === 'completed') return
    fsp.rm(`${rec.path}.nexora-part`, { recursive: true, force: true }).catch(() => {})
    fsp.rm(`${rec.path}.nexora-merge`, { force: true }).catch(() => {})
  }

  queueEntry(rec) {
    rec.state = 'queued'
    rec.queued = true
    if (!this.queue.includes(rec.id)) this.queue.push(rec.id)
    const entry = this.byId.get(rec.id)
    if (entry && entry.item) {
      try {
        if (!entry.item.isPaused()) entry.item.pause()
      } catch {
        /* kuyruk yine de denenir */
      }
    }
    this.changed()
    this.pump()
  }

  runningCount() {
    let count = 0
    for (const rec of this.items) {
      if (rec.state !== 'progressing' || rec.userPaused) continue
      const entry = this.byId.get(rec.id)
      if (!entry) continue
      if (rec.mode === 'segmented' && entry.engine) count++
      else if (rec.mode === 'native' && entry.item) count++
    }
    return count
  }

  pump() {
    if (this.pumping) return
    this.pumping = true
    try {
      let guard = 0
      while (this.runningCount() < this.concurrency() && guard++ < 32) {
        const index = this.queue.findIndex((id) => {
          const entry = this.byId.get(id)
          return !!entry && entry.rec.state === 'queued' && !entry.rec.userPaused
        })
        if (index < 0) break
        const [id] = this.queue.splice(index, 1)
        const entry = this.byId.get(id)
        if (!entry) continue
        const rec = entry.rec
        rec.state = 'progressing'
        rec.queued = false
        if (rec.mode === 'segmented') {
          this.startSegmented(rec, entry, rec.probe || { total: rec.total })
        } else if (entry.item) {
          try {
            if (entry.item.isPaused()) entry.item.resume()
          } catch (err) {
            rec.state = 'interrupted'
            rec.error = err.message
            this.changed()
          }
        } else {
          rec.state = 'interrupted'
        }
      }
    } finally {
      this.pumping = false
    }
    this.changed()
  }

  /* --------------------------- hız denetimi --------------------------- */

  tickSpeed() {
    const limit = this.speedLimitBps()
    const active = this.items.filter((rec) =>
      rec.state === 'progressing' && rec.mode === 'native' && !rec.userPaused)

    if (!limit || !active.length) {
      this.lastRateAt = Date.now()
      this.lastRateBytes = active.reduce((sum, rec) => sum + rec.received, 0)
      if (this.autoPaused.size) this.releaseAutoPaused()
      return
    }

    const now = Date.now()
    const dt = now - this.lastRateAt
    if (dt < 100) return
    const received = active.reduce((sum, rec) => sum + rec.received, 0)
    const used = Math.max(0, received - this.lastRateBytes)
    const allowed = (limit * dt) / 1000
    this.credit = Math.min(allowed * 2, this.credit + allowed) - used
    this.lastRateAt = now
    this.lastRateBytes = received

    if (this.credit < 0) {
      const overdraft = -this.credit
      this.credit = 0
      const wait = Math.min(2000, Math.max(250, Math.ceil((overdraft / limit) * 1000)))
      this.pauseForLimit(active, wait)
    }
  }

  pauseForLimit(active, wait) {
    let changed = false
    for (const rec of active) {
      const entry = this.byId.get(rec.id)
      if (!entry || !entry.item || entry.item.isPaused()) continue
      try {
        entry.item.pause()
        this.autoPaused.add(rec.id)
        rec.throttled = true
        rec.paused = true
        changed = true
      } catch {
        /* tek tek denir */
      }
    }
    if (changed) this.changed()
    clearTimeout(this.throttleTimer)
    this.throttleTimer = setTimeout(() => this.releaseAutoPaused(), wait)
    if (typeof this.throttleTimer.unref === 'function') this.throttleTimer.unref()
  }

  releaseAutoPaused() {
    const ids = [...this.autoPaused]
    this.autoPaused.clear()
    clearTimeout(this.throttleTimer)
    this.throttleTimer = null
    let changed = false
    for (const id of ids) {
      const entry = this.byId.get(id)
      if (!entry) continue
      const rec = entry.rec
      rec.throttled = false
      changed = true
      if (rec.state !== 'progressing' || rec.userPaused || !entry.item) continue
      try {
        entry.item.resume()
        rec.paused = false
      } catch {
        /* yoksay */
      }
    }
    this.lastRateAt = Date.now()
    this.lastRateBytes = this.items.reduce((sum, rec) =>
      sum + (rec.state === 'progressing' && rec.mode === 'native' ? rec.received : 0), 0)
    this.credit = 0
    if (changed) this.changed()
  }

  /* ------------------------------- eylem ------------------------------ */

  changed() {
    this.prune()
    this.emit('changed')
  }

  /** Kapanışta parçalı indirmeleri kesintiye uğramış kayıt olarak saklar;
     geçici parça durumu diskte kaldığı için sonraki açılışta devam eder. */
  persistActive() {
    let changed = false
    for (const rec of this.items) {
      if (rec.mode !== 'segmented' || rec.private || !rec.path || rec.state !== 'progressing') continue
      rec.state = 'interrupted'
      rec.queued = false
      rec.paused = false
      rec.throttled = false
      rec.userPaused = false
      rec.canResume = true
      changed = true
    }
    if (changed) this.saveHistory()
  }

  saveHistory() {
    try {
      this.store.set(
        'downloadHistory',
        this.items
          .filter((rec) => !isActiveState(rec.state) && !rec.private)
          .slice(0, HISTORY_LIMIT)
          .map((rec) => ({ ...rec }))
      )
    } catch {
      /* yoksay */
    }
  }

  prune() {
    const finished = this.items.filter((rec) => !isActiveState(rec.state))
    if (finished.length > PRUNE_LIMIT) {
      const drop = new Set(finished.slice(PRUNE_LIMIT).map((rec) => rec.id))
      this.items = this.items.filter((rec) => !drop.has(rec.id))
      for (const id of drop) this.byId.delete(id)
    }
  }

  list() {
    return this.items.map((rec) => {
      const entry = this.byId.get(rec.id)
      const live = !!entry && (!!entry.item || !!entry.engine)
      const canResume = (live && !!rec.canResume) ||
        (rec.mode === 'segmented' && rec.state === 'interrupted' && !!rec.path)
      const retryState = this.retryState.get(rec.id)
      return {
        ...rec,
        canResume,
        queued: rec.state === 'queued',
        scheduled: !!rec.scheduleAt && rec.scheduleAt > Date.now(),
        retryAttempts: retryState ? retryState.attempts : rec.retryCount || 0,
        nextRetryAt: retryState ? retryState.nextAt : 0,
        speedHistory: this.getSpeedHistory(rec.id),
        mirrors: this.getMirrors(rec.url)
      }
    })
  }

  get(id) {
    const n = Number(id)
    const entry = this.byId.get(n)
    if (entry) return entry.rec
    return this.items.find((rec) => rec.id === n) || null
  }

  pause(id) {
    const n = Number(id)
    const entry = this.byId.get(n)
    if (!entry) return
    const rec = entry.rec
    if (!isActiveState(rec.state)) return
    rec.userPaused = true
    if (entry.engine) {
      entry.engine.pause()
      rec.paused = true
    }
    if (entry.item) {
      try { entry.item.pause() } catch { /* yoksay */ }
      rec.paused = true
    }
    this.changed()
    this.pump()
  }

  resume(id) {
    const n = Number(id)
    const entry = this.byId.get(n)
    if (!entry) return
    const rec = entry.rec
    if (!isActiveState(rec.state)) return
    rec.userPaused = false
    this.autoPaused.delete(n)
    rec.throttled = false
    if (rec.state === 'queued') {
      this.queue = [n, ...this.queue.filter((value) => value !== n)]
      this.pump()
      return
    }
    if (entry.engine) {
      entry.engine.resume()
      rec.paused = false
    }
    if (entry.item) {
      try {
        if (entry.item.isPaused() || (rec.state === 'interrupted' && entry.item.canResume())) {
          entry.item.resume()
        }
      } catch { /* yoksay */ }
      rec.state = 'progressing'
      rec.paused = false
    }
    this.changed()
  }

  cancel(id) {
    const n = Number(id)
    const entry = this.byId.get(n)
    if (!entry) return
    const rec = entry.rec
    if (!isActiveState(rec.state)) return
    this.queue = this.queue.filter((value) => value !== n)
    this.autoPaused.delete(n)
    rec.userPaused = false
    rec.throttled = false
    if (entry.engine) {
      rec.state = 'cancelled'
      rec.endedAt = Date.now()
      entry.engine.cancel().catch(() => {})
      entry.engine = null
    }
    if (entry.item) {
      try { entry.item.cancel() } catch { /* yoksay */ }
    }
    if (!entry.item && !entry.engine) {
      rec.state = 'cancelled'
      rec.endedAt = Date.now()
      rec.paused = false
      this.cleanupTemp(rec)
      this.changed()
      this.saveHistory()
    }
    this.pump()
  }

  /* Canlı indirme yoksa aynı adresi yeniden dener; parçalı kayıtlarda
     geçici parçalar korunarak kaldığı yerden devam eder. Aynalı sunucu
     varsa sırayla deneme yapılır. */
  retry(id, mirrorIndex = 0) {
    const n = Number(id)
    const entry = this.byId.get(n)
    const rec = this.items.find((item) => item.id === n)
    if (!rec) return this.list()

    if (entry && entry.item) {
      try {
        if (typeof entry.item.resume === 'function' && entry.item.canResume()) {
          entry.item.resume()
          rec.state = 'progressing'
          rec.paused = false
          rec.userPaused = false
          this.changed()
          return this.list()
        }
      } catch { /* yoksay */ }
    }

    const session = (entry && entry.session) || this.lastSession
    if (rec.ftp) {
      this.retryFtp(rec, session)
      return this.list()
    }
    if (!rec.url || !session || typeof session.downloadURL !== 'function') return this.list()

    const mirrors = this.getMirrors(rec.url)
    const currentUrl = mirrorIndex < mirrors.length ? mirrors[mirrorIndex] : rec.url

    if (rec.mode === 'segmented' && this.settings().segmentedDownloads === true &&
      /^https?:/i.test(currentUrl) && rec.path) {
      this.retrySegmented(rec, session, currentUrl)
      return this.list()
    }

    try {
      if (rec.mode === 'segmented') {
        this.bypassSegmented.add(currentUrl)
        this.cleanupTemp(rec)
      }
      session.downloadURL(currentUrl)
    } catch (err) {
      /* Aynalı sunucu denemesinde hata varsa bir sonraki aynayı dene. */
      if (mirrorIndex + 1 < mirrors.length) {
        this.emit('notice', { message: `Aynalı sunucu ${mirrorIndex + 1} hata verdi, bir sonraki deneniyor.` })
        return this.retry(id, mirrorIndex + 1)
      }
      this.emit('notice', { message: 'İndirme yeniden başlatılamadı: ' + err.message })
    }
    return this.list()
  }

  async retryFtp(rec, session) {
    const entry = this.byId.get(rec.id)
    if (!entry || !rec.url) return
    rec.state = 'probing'
    rec.error = ''
    rec.endedAt = 0
    rec.canResume = false
    rec.queued = false
    rec.throttled = false
    rec.userPaused = false
    rec.stream = false
    rec.probe = null
    if (session) entry.session = session
    this.changed()
    await this.probeAndStart(rec, entry)
  }

  async retrySegmented(rec, session, overrideUrl = null) {
    const url = overrideUrl || rec.url
    rec.state = 'probing'
    rec.error = ''
    rec.endedAt = 0
    rec.canResume = false
    rec.queued = false
    rec.throttled = false
    rec.userPaused = false
    this.changed()
    const factory = this.transportFactory(url)
    const probe = await probeRange(url, session, factory || undefined)
    if (rec.state !== 'probing') return
    if (!probe || !probe.supported || !probe.total) {
      /* Aynalı sunucu aralığı desteklemiyorsa bir sonraki aynayı dene. */
      const mirrors = this.getMirrors(rec.url)
      const currentIndex = mirrors.indexOf(url)
      if (currentIndex >= 0 && currentIndex + 1 < mirrors.length) {
        this.emit('notice', { message: `Aynalı sunucu ${currentIndex + 1} aralık desteklemiyor, bir sonraki deneniyor.` })
        return this.retrySegmented(rec, session, mirrors[currentIndex + 1])
      }
      this.fallbackNative(rec, session)
      return
    }
    rec.transport = factory ? 'tcp' : 'chromium'
    rec.total = probe.total
    rec.etag = probe.etag || ''
    rec.lastModified = probe.lastModified || ''
    rec.probe = probe
    const entry = this.byId.get(rec.id)
    if (!entry) return
    entry.session = session
    if (this.runningCount() >= this.concurrency()) {
      this.queueEntry(rec)
    } else {
      rec.state = 'progressing'
      this.startSegmented(rec, entry, probe)
    }
  }

  /* ------------------------------ kuyruk ----------------------------- */

  verifyHash(id, value) {
    const rec = this.get(id)
    if (!rec) return null
    const expected = normalizeHash(value)
    if (!expected) {
      rec.verify = { ok: false, detail: 'Geçersiz SHA-256 değeri', at: Date.now() }
      this.changed()
      return rec.verify
    }
    const finish = (actual) => {
      const ok = !!actual && actual === expected
      rec.verify = {
        ok,
        expected,
        actual: actual || '',
        detail: actual ? (ok ? 'Özet eşleşiyor' : 'Özet eşleşmiyor') : 'Dosya özeti hesaplanamadı',
        at: Date.now()
      }
      this.changed()
      this.saveHistory()
      return rec.verify
    }
    if (rec.sha256) return finish(rec.sha256)
    if (!rec.path || !fs.existsSync(rec.path)) return finish('')
    return sha256File(rec.path).then((hash) => {
      rec.sha256 = hash
      rec.hashState = 'done'
      return finish(hash)
    }).catch(() => finish(''))
  }

  scan(id) {
    const rec = this.get(id)
    if (!rec || rec.state !== 'completed' || !rec.path) return this.list()
    rec.scan = null
    rec.threat = false
    this.enqueueScan(rec, true)
    this.changed()
    return this.list()
  }

  finalize(rec) {
    if (!rec.path) {
      rec.hashState = 'error'
      this.changed()
      return
    }
    rec.hashState = 'pending'
    this.changed()
    sha256File(rec.path).then((hash) => {
      rec.sha256 = hash
      rec.hashState = 'done'
    }).catch(() => {
      rec.hashState = 'error'
    }).finally(() => {
      if (!this.items.includes(rec)) return
      this.changed()
      this.saveHistory()
      this.enqueueScan(rec)
    })
  }

  enqueueScan(rec, force = false) {
    if (!rec || rec.state !== 'completed' || !rec.path) return
    if (!this.items.includes(rec)) return
    if (!fs.existsSync(rec.path)) {
      rec.scan = { state: 'error', detail: 'Dosya bulunamadı', at: Date.now() }
      this.changed()
      return
    }
    if (!force) {
      if (this.settings().scanDownloads === false) {
        rec.scan = { state: 'disabled', detail: 'Tarama kapalı', at: Date.now() }
        this.changed()
        return
      }
      if (!isRiskyDownload(rec.filename, rec.mime)) return
    }
    if (process.platform !== 'win32') {
      rec.scan = { state: 'unsupported', detail: 'Windows Defender yalnızca Windows’ta kullanılabilir', at: Date.now() }
      this.changed()
      return
    }
    const defender = findDefender()
    if (!defender) {
      rec.scan = { state: 'unavailable', detail: 'Windows Defender (MpCmdRun.exe) bulunamadı', at: Date.now() }
      this.changed()
      return
    }
    if (this.scanQueue.includes(rec.id)) return
    rec.scan = { state: 'pending', detail: 'Tarama sırasında', at: Date.now() }
    this.scanQueue.push(rec.id)
    this.changed()
    this.pumpScan()
  }

  pumpScan() {
    if (this.scanning) return
    while (this.scanQueue.length) {
      const id = this.scanQueue.shift()
      const rec = this.get(id)
      if (!rec || rec.state !== 'completed' || !rec.path || !fs.existsSync(rec.path)) continue
      const defender = findDefender()
      if (!defender) {
        rec.scan = { state: 'unavailable', detail: 'Windows Defender (MpCmdRun.exe) bulunamadı', at: Date.now() }
        this.changed()
        continue
      }
      this.scanning = true
      rec.scan = { state: 'running', detail: 'Windows Defender tarıyor', at: Date.now() }
      this.changed()

      let stdout = ''
      let stderr = ''
      let timedOut = false
      let settled = false
      let child = null
      const timer = setTimeout(() => {
        timedOut = true
        try { if (child) child.kill() } catch { /* yoksay */ }
      }, SCAN_TIMEOUT)

      const complete = (result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.scanning = false
        if (this.items.includes(rec)) {
          rec.scan = { ...result, at: Date.now() }
          rec.threat = result.state === 'threat'
          if (rec.threat) {
            this.emit('threat', { id: rec.id, filename: rec.filename, detail: result.detail })
          }
          this.changed()
          this.saveHistory()
        }
        this.pumpScan()
      }

      try {
        child = spawn(defender, ['-Scan', '-ScanType', '3', '-File', rec.path, '-DisableRemediation'], {
          windowsHide: true
        })
        child.stdout.on('data', (chunk) => { stdout += chunk.toString() })
        child.stderr.on('data', (chunk) => { stderr += chunk.toString() })
        child.once('error', (error) => complete({ state: 'error', detail: error.message }))
        child.once('close', (code) => {
          complete(parseDefenderResult({ code, stdout, stderr, timedOut }))
        })
        return
      } catch (error) {
        complete({ state: 'error', detail: error.message })
        return
      }
    }
  }

  remove(id) {
    const n = Number(id)
    const entry = this.byId.get(n)
    if (entry && (entry.item || entry.engine)) return
    if (entry && isActiveState(entry.rec.state)) return
    this.queue = this.queue.filter((value) => value !== n)
    this.autoPaused.delete(n)
    if (entry) this.cleanupTemp(entry.rec)
    this.byId.delete(n)
    this.items = this.items.filter((item) => item.id !== n)
    this.changed()
    this.saveHistory()
  }

  clear() {
    for (const rec of this.items) {
      if (!isActiveState(rec.state)) this.cleanupTemp(rec)
    }
    this.items = this.items.filter((rec) => isActiveState(rec.state))
    for (const id of [...this.byId.keys()]) {
      const entry = this.byId.get(id)
      if (entry && !isActiveState(entry.rec.state) && !entry.item && !entry.engine) this.byId.delete(id)
    }
    this.queue = this.queue.filter((id) => this.byId.has(id))
    this.scanQueue = this.scanQueue.filter((id) => this.byId.has(id))
    this.changed()
    this.saveHistory()
  }

  async open(id) {
    const rec = this.get(id)
    if (!rec || !rec.path) return false
    if (rec.threat || (rec.scan && rec.scan.state === 'threat')) return false
    // Yürütülebilir dosyalar hiçbir yoldan ShellExecute'a verilmez.
    if (isExecutableFile(rec.path)) return false
    const err = await shell.openPath(rec.path)
    return !err
  }

  showInFolder(id) {
    const rec = this.get(id)
    if (rec && rec.path) shell.showItemInFolder(rec.path)
  }

  async openFolder() {
    const dir = this.dir()
    try {
      fs.mkdirSync(dir, { recursive: true })
    } catch {
      /* yoksay */
    }
    await shell.openPath(dir)
  }

  activeCount() {
    return this.items.filter((rec) => isActiveState(rec.state)).length
  }

  progress() {
    const active = this.items.filter((rec) => isActiveState(rec.state))
    if (!active.length) return null
    const running = active.filter((rec) => rec.state === 'progressing')
    const total = running.reduce((sum, rec) => sum + (rec.total || 0), 0)
    const received = running.reduce((sum, rec) => sum + rec.received, 0)
    return {
      count: active.length,
      active: running.length,
      queued: active.filter((rec) => rec.state === 'queued').length,
      percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null,
      speed: running.reduce((sum, rec) => sum + (rec.speed || 0), 0),
      received,
      total
    }
  }
}

module.exports = { DownloadManager, uniquePath, categoryFor }
