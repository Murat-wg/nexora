'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { app, shell } = require('electron')
const { isArchiveFile } = require('./archives')
const { isExecutableFile } = require('./util')

let nextId = 1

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

/** İndirme yöneticisi: tüm oturumlardaki indirmeleri izler. */
class DownloadManager extends EventEmitter {
  constructor(store) {
    super()
    this.store = store
    this.items = []
    this.byId = new Map()
    this.attached = new WeakSet()

    const saved = store.get('downloadHistory', [])
    if (Array.isArray(saved)) {
      for (const rec of saved) {
        if (!rec || typeof rec.id !== 'number' || !rec.filename) continue
        this.items.push(rec)
        this.byId.set(rec.id, { rec, item: null })
        if (!('archive' in rec)) rec.archive = !!isArchiveFile(rec.path, rec.mime, rec.filename)
        if (rec.id >= nextId) nextId = rec.id + 1
      }
    }
  }

  dir() {
    const configured = this.store.get('settings').downloadsDir
    if (typeof configured === 'string' && configured.trim()) {
      const resolved = path.resolve(configured.trim())
      if (path.isAbsolute(resolved)) return resolved
    }
    return app.getPath('downloads')
  }

  attach(session, isPrivate = false, blocked = null) {
    if (this.attached.has(session)) return
    this.attached.add(session)
    session.on('will-download', (event, item) => {
      let reject = false
      if (typeof blocked === 'function') {
        try {
          reject = !!blocked(item.getURL())
        } catch {
          reject = false
        }
      }
      if (reject) {
        try { event.preventDefault() } catch { /* yoksay */ }
        try { item.cancel() } catch { /* yoksay */ }
        this.emit('blocked', { url: String(item.getURL() || '') })
        return
      }
      this.track(item, isPrivate)
    })
  }

  track(item, isPrivate = false) {
    /* Ağ katmanı: yalnızca bilinen ve güvenli şemalardan gelen indirmeler
       izlenir; javascript:/vbscript:/data: olmayan bilinmeyen şemalar iptal
       edilir. */
    const url = String(item.getURL() || '')
    let protocol = ''
    try { protocol = new URL(url).protocol } catch { protocol = '' }
    if (!['http:', 'https:', 'blob:', 'data:', 'file:'].includes(protocol)) {
      try { item.cancel() } catch { /* yoksay */ }
      return null
    }

    const id = nextId++
    const suggested = String(item.getFilename() || '')
    const filename = suggested || filenameFromURL(url) || 'indirme'
    const settings = this.store.get('settings')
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

    const rec = {
      id,
      filename,
      url: item.getURL(),
      mime: item.getMimeType(),
      total: item.getTotalBytes(),
      received: 0,
      state: 'progressing',
      paused: false,
      path: target,
      startedAt: Date.now(),
      endedAt: 0,
      speed: 0,
      canResume: false,
      archive: false,
      private: !!isPrivate
    }

    let lastTick = Date.now()
    let lastBytes = 0

    this.items.unshift(rec)
    this.byId.set(id, { rec, item })

    item.on('updated', (_e, state) => {
      rec.state = state === 'interrupted' ? 'interrupted' : state === 'progressing' ? 'progressing' : rec.state
      rec.received = item.getReceivedBytes()
      rec.total = item.getTotalBytes()
      rec.paused = item.isPaused()
      rec.canResume = item.canResume()
      const saved = item.getSavePath()
      if (saved) {
        rec.path = saved
        rec.filename = path.basename(saved) || rec.filename
      }
      if (rec.state === 'completed') rec.archive = !!isArchiveFile(rec.path, rec.mime, rec.filename)
      const now = Date.now()
      const dt = now - lastTick
      if (dt > 250) {
        rec.speed = Math.max(0, ((rec.received - lastBytes) / dt) * 1000)
        lastTick = now
        lastBytes = rec.received
      }
      this.changed()
    })

    item.once('done', (_e, state) => {
      rec.state = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted'
      rec.received = item.getReceivedBytes()
      rec.total = item.getTotalBytes() || rec.received
      rec.endedAt = Date.now()
      rec.speed = 0
      rec.paused = false
      const saved = item.getSavePath()
      if (saved) {
        rec.path = saved
        rec.filename = path.basename(saved) || rec.filename
      }
      if (rec.state !== 'completed' && rec.path && fs.existsSync(rec.path)) {
        try {
          if (fs.statSync(rec.path).size === 0) {
            fs.unlinkSync(rec.path)
            rec.path = ''
          }
        } catch {
          /* yoksay */
        }
      }
      rec.archive = !!isArchiveFile(rec.path, rec.mime, rec.filename)
      this.changed()
      this.saveHistory()
    })

    this.changed()
    return rec
  }

  changed() {
    this.prune()
    this.emit('changed')
  }

  saveHistory() {
    try {
      this.store.set(
        'downloadHistory',
        this.items.filter((rec) => rec.state !== 'progressing' && !rec.private).slice(0, 100)
      )
    } catch {
      /* yoksay */
    }
  }

  prune() {
    const finished = this.items.filter((i) => i.state !== 'progressing')
    if (finished.length > 200) {
      const drop = new Set(finished.slice(200).map((i) => i.id))
      this.items = this.items.filter((i) => !drop.has(i.id))
      for (const id of drop) this.byId.delete(id)
    }
  }

  list() {
    return this.items.map((rec) => {
      const entry = this.byId.get(rec.id)
      const live = !!entry && !!entry.item &&
        (typeof entry.item.isDestroyed !== 'function' || !entry.item.isDestroyed())
      /* Yeniden başlatma sonrası kayıtlı canResume=true değeri no-op düğme
         gösterir; yalnızca canlı DownloadItem varsa devam ettirilebilir. */
      return { ...rec, canResume: live && !!rec.canResume }
    })
  }

  get(id) {
    const n = Number(id)
    const entry = this.byId.get(n)
    if (entry) return entry.rec
    return this.items.find((rec) => rec.id === n) || null
  }

  pause(id) {
    const entry = this.byId.get(Number(id))
    if (entry && entry.item && entry.item.canResume()) {
      entry.item.pause()
      this.changed()
    }
  }

  resume(id) {
    const entry = this.byId.get(Number(id))
    if (!entry || !entry.item) return
    if (entry.item.isPaused() || (entry.rec.state === 'interrupted' && entry.item.canResume())) {
      entry.item.resume()
      entry.rec.state = 'progressing'
      this.changed()
    }
  }

  cancel(id) {
    const entry = this.byId.get(Number(id))
    if (entry && entry.item && entry.rec.state === 'progressing') entry.item.cancel()
  }

  /* Gelişmiş özellik: kesilmiş/iptal edilmiş bir indirmeyi mümkünse devam
     ettirir; canlı DownloadItem yoksa aynı adresi yeniden indirmeye çalışır. */
  retry(id) {
    const n = Number(id)
    const entry = this.byId.get(n)
    if (entry && entry.item) {
      try {
        if (typeof entry.item.resume === 'function' && entry.item.canResume()) {
          entry.item.resume()
          entry.rec.state = 'progressing'
          entry.rec.paused = false
          this.changed()
          return this.list()
        }
      } catch { /* yoksay */ }
    }
    const rec = this.items.find((i) => i.id === n)
    if (rec && rec.url) {
      try {
        const sess = entry && entry.item && typeof entry.item.getSession === 'function'
          ? entry.item.getSession()
          : null
        if (sess && typeof sess.downloadURL === 'function') {
          sess.downloadURL(rec.url)
        }
      } catch (err) {
        console.error('[nexora] indirme yeniden başlatılamadı:', err.message)
      }
    }
    return this.list()
  }

  remove(id) {
    const n = Number(id)
    const entry = this.byId.get(n)
    if (entry && entry.item && entry.rec.state === 'progressing') return
    this.byId.delete(n)
    this.items = this.items.filter((i) => i.id !== n)
    this.changed()
    this.saveHistory()
  }

  clear() {
    this.items = this.items.filter((i) => i.state === 'progressing')
    for (const id of [...this.byId.keys()]) {
      const entry = this.byId.get(id)
      if (entry && entry.rec.state !== 'progressing') this.byId.delete(id)
    }
    this.changed()
    this.saveHistory()
  }

  async open(id) {
    const rec = this.get(id)
    if (!rec || !rec.path) return false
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
    return this.items.filter((i) => i.state === 'progressing').length
  }

  progress() {
    const active = this.items.filter((i) => i.state === 'progressing')
    if (!active.length) return null
    const total = active.reduce((s, i) => s + (i.total || 0), 0)
    const received = active.reduce((s, i) => s + i.received, 0)
    return {
      count: active.length,
      percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null,
      speed: active.reduce((s, i) => s + i.speed, 0),
      received,
      total
    }
  }
}

module.exports = { DownloadManager, uniquePath }
