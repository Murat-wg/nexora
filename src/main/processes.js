'use strict'

const { app } = require('electron')

function nameForType(type) {
  const names = {
    browser: 'Ana süreç',
    tab: 'Renderer',
    utility: 'Yardımcı süreç',
    gpu: 'GPU süreci',
    zygote: 'Zygote',
    sandboxed_helper: 'Sandbox yardımcısı'
  }
  return names[type] || type || 'Süreç'
}

/** Çoklu işlem görünümü ve güvenlik durumu. */
function processList(ctx) {
  let metrics = []
  if (typeof app.getAppMetrics === 'function') {
    try { metrics = app.getAppMetrics() || [] } catch { metrics = [] }
  }
  const processes = metrics.map((item) => ({
    type: nameForType(item.type),
    pid: Number(item.pid) || 0,
    name: item.name || nameForType(item.type),
    cpu: Number(item.cpu && item.cpu.usage) || 0,
    memory: Number(item.memory && item.memory.workingSetSize) || 0
  }))

  const tabs = []
  for (const win of ctx.windows) {
    if (win.destroyed) continue
    for (const tab of win.tabs.values()) {
      let pid = 0
      try { if (tab.wc && !tab.wc.isDestroyed()) pid = tab.wc.getProcessId() } catch { pid = 0 }
      tabs.push({
        id: tab.id,
        title: String(tab.title || 'Sekme').slice(0, 120),
        url: String(tab.url || ''),
        pid,
        incognito: !!win.incognito
      })
    }
  }

  const utility = []
  const child = ctx.ai && ctx.ai.worker
  if (child) utility.push({ name: 'AI yerel analiz', pid: Number(child.pid) || 0 })

  return { processes, tabs, utility }
}

function securityStatus(ctx) {
  const settings = ctx.store.get('settings')
  return {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: settings.webSecurity !== false,
    siteIsolation: !!settings.siteIsolation,
    safeBrowsing: settings.safeBrowsing !== false,
    httpsUpgrade: settings.httpsUpgrade !== false,
    safeBrowsingDomains: ctx.safeBrowsing ? ctx.safeBrowsing.count() : 0,
    webgpu: !!settings.webgpu,
    serviceWorkers: true,
    hardwareAcceleration: settings.hardwareAcceleration !== false
  }
}

module.exports = { processList, securityStatus }
