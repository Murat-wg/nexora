'use strict'

const path = require('node:path')
const { EventEmitter } = require('node:events')
const { net, utilityProcess } = require('electron')
const { answerLocal } = require('./worker/local-ai')

const WORKER_PATH = path.join(__dirname, 'worker', 'ai-worker.js')

function defaults(settings) {
  return {
    aiEnabled: settings.aiEnabled !== false,
    aiProvider: settings.aiProvider === 'openai' ? 'openai' : 'local',
    aiEndpoint: settings.aiEndpoint || 'https://api.openai.com/v1/chat/completions',
    aiModel: settings.aiModel || 'gpt-4o-mini',
    aiKey: settings.aiKey || ''
  }
}

/** AI asistanı: varsayılan olarak yardımcı süreçte tamamen yerel çalışır. */
class AIManager extends EventEmitter {
  constructor(store) {
    super()
    this.store = store
    this.worker = null
    this.pending = new Map()
    this.nextId = 1
  }

  settings() {
    return defaults(this.store.get('settings'))
  }

  status() {
    const config = this.settings()
    return {
      enabled: config.aiEnabled,
      provider: config.aiProvider,
      endpoint: config.aiEndpoint,
      model: config.aiModel,
      hasKey: !!config.aiKey,
      ready: config.aiProvider === 'openai' ? !!config.aiKey : true
    }
  }

  changed() {
    this.emit('changed', this.status())
  }

  configure(patch) {
    const settings = this.store.get('settings')
    for (const key of ['aiEnabled', 'aiProvider', 'aiEndpoint', 'aiModel', 'aiKey']) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, key)) settings[key] = patch[key]
    }
    this.store.set('settings', settings)
    if (settings.aiProvider === 'local') this.stopWorker()
    this.changed()
    return this.status()
  }

  stopWorker() {
    if (!this.worker) return
    try { this.worker.kill() } catch { /* yoksay */ }
    this.worker = null
    for (const item of this.pending.values()) {
      clearTimeout(item.timer)
      item.reject(new Error('Yerel analiz süreci yeniden başlatıldı'))
    }
    this.pending.clear()
  }

  ensureWorker() {
    if (this.worker && !this.worker.killed) return this.worker
    try {
      const child = utilityProcess.fork(WORKER_PATH, [], { serviceName: 'nexora-ai' })
      child.on('message', (message) => {
        const item = this.pending.get(message && message.id)
        if (!item) return
        this.pending.delete(message.id)
        clearTimeout(item.timer)
        if (message.error) item.reject(new Error(message.error))
        else item.resolve(message.answer || '')
      })
      child.on('exit', () => {
        this.worker = null
        for (const item of this.pending.values()) {
          clearTimeout(item.timer)
          item.reject(new Error('Yerel analiz süreci kapandı'))
        }
        this.pending.clear()
      })
      this.worker = child
    } catch {
      this.worker = null
    }
    return this.worker
  }

  localAnswer(payload) {
    const id = this.nextId++
    const child = this.ensureWorker()
    if (!child) return Promise.resolve(answerLocal(payload))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('Yerel analiz zaman aşımına uğradı'))
      }, 20000)
      this.pending.set(id, { resolve, reject, timer })
      child.postMessage({ ...payload, id })
    })
  }

  async page(win) {
    const tab = win && win.activeTab
    if (!tab || !tab.wc || tab.wc.isDestroyed()) return null
    try {
      return await tab.wc.executeJavaScript(
        `({title: document.title || '', url: location.href, text: (document.body && document.body.innerText || '').slice(0,20000)})`
      )
    } catch {
      return null
    }
  }

  async remoteAnswer(config, prompt, page) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 25000)
    try {
      const context = page && page.text
        ? `Aşağıdaki sayfa içeriğini bağlam olarak kullan:\n${page.text}\n\n`
        : ''
      const response = await net.fetch(config.aiEndpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${config.aiKey}`
        },
        body: JSON.stringify({
          model: config.aiModel,
          messages: [
            { role: 'system', content: 'Sen Nexora tarayıcısının Türkçe konuşan yardımcısısın. Kısa ve net yanıt ver.' },
            { role: 'user', content: context + prompt }
          ],
          temperature: 0.3
        }),
        signal: controller.signal
      })
      if (!response.ok) throw new Error(`AI servisi yanıt vermedi (${response.status})`)
      const data = await response.json()
      const answer = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content
      return String(answer || 'Yanıt boş döndü.')
    } finally {
      clearTimeout(timer)
    }
  }

  async ask(arg, win) {
    const config = this.settings()
    if (!config.aiEnabled) throw new Error('AI asistanı kapalı')
    const { question = '', mode = 'chat', usePage = true } = arg || {}
    const wantPage = !!usePage || mode === 'summary' || mode === 'headings'
    const page = wantPage ? await this.page(win) : null
    const promptByMode = {
      summary: 'Bu sayfayı Türkçe olarak 5-7 maddede özetle.',
      headings: 'Bu sayfanın ana başlıklarını Türkçe olarak listele.',
      chat: question || 'Bu sayfa hakkında kısa bir açıklama ver.'
    }
    const prompt = promptByMode[mode] || promptByMode.chat

    let answer
    let source
    if (config.aiProvider === 'openai' && config.aiKey) {
      answer = await this.remoteAnswer(config, prompt, page)
      source = 'openai'
    } else {
      answer = await this.localAnswer({
        question: prompt,
        mode,
        text: page ? page.text : '',
        title: page ? page.title : ''
      })
      source = 'local'
    }
    return {
      answer,
      mode,
      source,
      page: page ? { title: page.title, url: page.url } : null
    }
  }

  clear() {
    this.pending.clear()
    return true
  }
}

module.exports = { AIManager }
