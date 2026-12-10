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
  const settings = ctx.store.get('settings')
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
  let crashedTabs = 0
  let sleepingTabs = 0
  let crashTotal = 0
  for (const win of ctx.windows) {
    if (win.destroyed) continue
    for (const tab of win.tabs.values()) {
      let pid = 0
      let rendererAlive = false
      try { if (tab.wc && !tab.wc.isDestroyed()) { pid = tab.wc.getProcessId(); rendererAlive = true } } catch { pid = 0 }
      const crashed = !!tab.crashed
      const sleeping = !!tab.sleeping
      if (crashed) crashedTabs += 1
      if (sleeping) sleepingTabs += 1
      crashTotal += crashed ? Number(tab.crashCount || 1) : 0
      tabs.push({
        id: tab.id,
        title: String(tab.title || 'Sekme').slice(0, 120),
        url: String(tab.url || ''),
        pid,
        rendererAlive,
        crashed,
        sleeping,
        crashReason: typeof tab.crashReason === 'string' ? tab.crashReason : '',
        crashCount: Number(tab.crashCount || 0),
        incognito: !!win.incognito
      })
    }
  }

  const utility = []
  const child = ctx.ai && ctx.ai.worker
  if (child) utility.push({ name: 'AI yerel analiz', pid: Number(child.pid) || 0 })

  const isolation = {
    siteIsolation: settings.siteIsolation !== false,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: settings.webSecurity !== false,
    rendererProcessCount: metrics.filter((item) => {
      const type = String(item.type || '').toLowerCase()
      return type === 'renderer' || type === 'tab'
    }).length,
    tabCount: tabs.length,
    sleepingTabs,
    crashedTabs
  }

  return { processes, tabs, utility, isolation, crashes: { total: crashTotal } }
}

function securityStatus(ctx) {
  const settings = ctx.store.get('settings')
  const tabs = []
  for (const win of ctx.windows) {
    if (win.destroyed) continue
    for (const tab of win.tabs.values()) {
      if (tab && tab.wc && !tab.wc.isDestroyed()) {
        tabs.push({ id: tab.id, crashed: !!tab.crashed, url: String(tab.url || '') })
      }
    }
  }
  const crashedTabs = tabs.filter((tab) => tab.crashed).length
  return {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: settings.webSecurity !== false,
    siteIsolation: settings.siteIsolation !== false,
    safeBrowsing: settings.safeBrowsing !== false,
    httpsUpgrade: settings.httpsUpgrade !== false,
    safeBrowsingDomains: ctx.safeBrowsing ? ctx.safeBrowsing.count() : 0,
    webgpu: !!settings.webgpu,
    serviceWorkers: true,
    hardwareAcceleration: settings.hardwareAcceleration !== false,
    rendererProcesses: true,
    crashedTabs,
    crashRecovery: true
  }
}

module.exports = { processList, securityStatus }
