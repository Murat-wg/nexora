'use strict'

/**
 * Klavye kısayolları. before-input-event üzerinden hem arayüz hem de
 * sayfa içeriği için çalışır.
 */
function handleShortcut(win, input) {
  if (!win || win.destroyed) return false
  const ctrl = input.control || input.meta
  const shift = !!input.shift
  const alt = !!input.alt
  const key = (input.key || '').toLowerCase()

  if (key === 'f5') {
    win.reload(shift)
    return true
  }
  if (key === 'f11') {
    win.base.setFullScreen(!win.base.isFullScreen())
    return true
  }
  if (key === 'f12') {
    win.toggleDevTools()
    return true
  }
  if (key === 'f3') {
    win.openFind()
    return true
  }
  if (key === 'f6') {
    win.focusOmnibox(false)
    return true
  }
  if (key === 'escape' && shift && !ctrl) {
    win.openInternal('processes')
    return true
  }

  if (alt && !ctrl) {
    if (key === 'arrowleft') {
      win.goBack()
      return true
    }
    if (key === 'arrowright') {
      win.goForward()
      return true
    }
    if (key === 'home') {
      win.goHome()
      return true
    }
    if (key === 'd') {
      win.focusOmnibox(false)
      return true
    }
  }

  if (!ctrl) return false

  /* Ctrl+Alt+S artık oturumlar; eski senkronizasyon kısayolu Ctrl+Alt+Y'dir. */
  const call = (name, ...args) => {
    if (typeof win[name] !== 'function') return false
    win[name](...args)
    return true
  }

  if (alt) {
    if (key === 'a') { win.openInternal('adblock'); return true }
    if (key === 'i') { win.openInternal('ai'); return true }
    if (key === 'p') {
      if (shift) win.openInternal('profiles')
      else win.openInternal('apps')
      return true
    }
    if (key === 'd') { win.openInternal('devtools'); return true }
    if (key === 'r') return shift ? call('readerTts', 'toggle') : call('toggleReader')
    if (key === 't') {
      if (shift) return call('translatePage')
      win.openInternal('translate')
      return true
    }
    if (key === 'h') { win.openInternal('shortcuts'); return true }
    if (key === 'k') { win.openInternal('passwords'); return true }
    if (key === 'm') { win.openInternal('permissions'); return true }
    if (key === 's') { win.openInternal('sessions'); return true }
    if (key === 'u') { win.openInternal('import'); return true }
    if (key === 'y') { win.openInternal('sync'); return true }
    if (key === 'v') {
      if (shift) {
        const settings = win.store.get('settings')
        win.setSetting('verticalTabs', !settings.verticalTabs)
        return true
      }
      return call('printPreview')
    }
    if (key === 'e') return call('installExtension')
    if (key === 'g') return call('checkExtensionUpdates')
    if (key === 'o') return call('checkPwaUpdates')
    if (key === 'c') return call('precachePwa')
  }

  if (key === 'tab') {
    win.cycleTab(shift ? -1 : 1)
    return true
  }
  if (key === 'pageup') {
    win.cycleTab(-1)
    return true
  }
  if (key === 'pagedown') {
    win.cycleTab(1)
    return true
  }

  if (key === 't') {
    if (shift) win.reopenClosedTab()
    else win.createTab()
    return true
  }
  if (key === 'w') {
    if (shift) win.saveWorkspace()
    else win.closeTab(win.activeId)
    return true
  }
  if (key === 'n') {
    if (shift) win.ctx.createWindow({ incognito: true })
    else win.ctx.createWindow()
    return true
  }
  if (key === 'l' || key === 'k') {
    win.focusOmnibox(key === 'k')
    return true
  }
  if (key === 'r') {
    win.reload(shift)
    return true
  }
  if (key === 'f') {
    win.openFind()
    return true
  }
  if (key === 'g') {
    if (win.findQuery) {
      win.find(win.findQuery, !shift, true)
      return true
    }
    win.openFind()
    return true
  }
  if (key === 'd') {
    win.toggleBookmark()
    return true
  }
  if (key === 'h') {
    win.openInternal('history')
    return true
  }
  if (key === 'j') {
    win.openInternal('downloads')
    return true
  }
  if (key === 'a' && shift) {
    win.openInternal('archives')
    return true
  }
  if (key === 'o' && shift) {
    win.openInternal('bookmarks')
    return true
  }
  if (key === 'p') {
    win.print()
    return true
  }
  if (key === 'e' && shift) {
    win.openInternal('store')
    return true
  }
  if (key === 'e') {
    win.openInternal('extensions')
    return true
  }
  if (key === 's' && shift) {
    win.toggleSplit()
    return true
  }
  if (key === 's') {
    win.savePage()
    return true
  }
  if (key === 'u') {
    win.viewSource()
    return true
  }
  if (key === 'i' && shift) {
    win.toggleDevTools()
    return true
  }
  if (key === 'b' && shift) {
    const settings = win.store.get('settings')
    win.setSetting('bookmarkBar', !settings.bookmarkBar)
    return true
  }
  if (key === 'delete' && shift) {
    win.openInternal('settings')
    return true
  }
  if (key === ',') {
    win.openInternal('settings')
    return true
  }
  if (key === '+' || key === '=') {
    win.zoom(1)
    return true
  }
  if (key === '-' || key === '_') {
    win.zoom(-1)
    return true
  }
  if (key === '0') {
    win.zoom(0)
    return true
  }
  if (/^[1-9]$/.test(key) && !shift) {
    const index = Number(key) - 1
    const ids = [...win.tabs.keys()]
    if (ids[index] !== undefined) win.selectTab(ids[index])
    else if (ids.length) win.selectTab(ids[ids.length - 1])
    return true
  }

  return false
}

module.exports = { handleShortcut }
