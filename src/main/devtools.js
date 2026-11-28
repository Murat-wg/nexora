'use strict'

const { EventEmitter } = require('node:events')

const LEVELS = { 0: 'verbose', 1: 'info', 2: 'warning', 3: 'error' }
const MAX_LOGS = 600

/** Sekme konsolu ve geliştirici araçları yardımcısı. */
class DevToolsManager extends EventEmitter {
  constructor() {
    super()
    this.logs = []
    this.nextId = 1
    this.attached = new WeakSet()
  }

  attach(wc) {
    if (!wc || this.attached.has(wc)) return
    this.attached.add(wc)

    wc.on('console-message', (...args) => {
      const detail = args[1]
      let level = 'info'
      let message = ''
      let source = ''
      let line = 0
      if (detail && typeof detail === 'object') {
        level = typeof detail.level === 'number' ? LEVELS[detail.level] || 'info' : String(detail.level || 'info')
        message = String(detail.message || '')
        source = String(detail.sourceIdentifier || '')
        line = Number(detail.lineNumber) || 0
      } else {
        level = LEVELS[args[1]] || 'info'
        message = String(args[2] || '')
        line = Number(args[3]) || 0
        source = String(args[4] || '')
      }
      if (message) this.add({ level, message, url: source || this.urlOf(wc), line })
    })

    wc.on('did-fail-load', (_event, code, description, url) => {
      if (code === -3) return
      this.add({ level: 'error', message: `Yükleme başarısız (${code}): ${description}`, url, line: 0 })
    })

    wc.on('render-process-gone', (_event, detail) => {
      this.add({ level: 'error', message: `Renderer süreci sonlandı: ${detail && detail.reason ? detail.reason : 'bilinmiyor'}`, url: this.urlOf(wc), line: 0 })
    })
  }

  urlOf(wc) {
    try { return wc && !wc.isDestroyed() ? wc.getURL() : '' } catch { return '' }
  }

  add(entry) {
    const log = { id: this.nextId++, ts: Date.now(), ...entry }
    this.logs.push(log)
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS)
    this.emit('log', log)
  }

  list() {
    return this.logs.map((log) => ({ ...log }))
  }

  clear() {
    this.logs = []
    this.emit('logs', [])
    return true
  }

  open(win) {
    const tab = win && win.activeTab
    if (!tab || !tab.wc || tab.wc.isDestroyed()) return false
    if (tab.wc.isDevToolsOpened()) tab.wc.closeDevTools()
    else tab.wc.openDevTools({ mode: 'detach' })
    return true
  }

  async clearCache(sess) {
    const cleared = []
    try {
      await sess.clearCache()
      cleared.push('cache')
    } catch { /* yoksay */ }
    try {
      await sess.clearStorageData({
        storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage', 'shadercache']
      })
      cleared.push('storage')
    } catch { /* yoksay */ }
    return { ok: true, cleared }
  }

  async gpu(win) {
    const tab = win && win.activeTab
    if (!tab || !tab.wc || tab.wc.isDestroyed()) throw new Error('Etkin sekme yok')
    try {
      const result = await tab.wc.executeJavaScript(`(() => {
        const canvas = document.createElement('canvas')
        let renderer = null
        try {
          const gl = canvas.getContext('webgl2') || canvas.getContext('webgl')
          const ext = gl && gl.getExtension('WEBGL_debug_renderer_info')
          renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null
        } catch {}
        return {
          webgpu: !!navigator.gpu,
          webgl: !!canvas.getContext('webgl'),
          webgl2: !!canvas.getContext('webgl2'),
          renderer
        }
      })()`)
      return result
    } catch (error) {
      return { webgpu: false, webgl: false, webgl2: false, renderer: null, error: error.message }
    }
  }
}

module.exports = { DevToolsManager }
