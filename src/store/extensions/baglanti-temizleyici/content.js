(() => {
  const KEY = 'nexora-baglanti-temizleyici'
  if (document.documentElement.dataset.nexoraBaglantiTemizleyici) return
  document.documentElement.dataset.nexoraBaglantiTemizleyici = '1'
  const TRACKING = new Set([
    'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
    'fbclid', 'gclid', 'dclid', 'msclkid', 'mc_cid', 'mc_eid', 'igshid', 'yclid', '_ga'
  ])
  const clean = (href) => {
    try {
      const url = new URL(href, location.href)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
      let changed = false
      for (const key of [...url.searchParams.keys()]) {
        if (TRACKING.has(key.toLowerCase())) {
          url.searchParams.delete(key)
          changed = true
        }
      }
      return changed ? url.href : null
    } catch {
      return null
    }
  }
  const fix = (anchor) => {
    if (!anchor || !anchor.getAttribute) return
    const raw = anchor.getAttribute('href')
    if (!raw || raw.startsWith('#')) return
    const next = clean(anchor.href || raw)
    if (next) anchor.setAttribute('href', next)
  }
  const scan = (root) => {
    if (!root) return
    if (root.tagName === 'A') fix(root)
    if (root.querySelectorAll) root.querySelectorAll('a[href]').forEach(fix)
  }
  scan(document)
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    const current = clean(location.href)
    if (current) {
      try { history.replaceState(history.state, '', current) } catch { /* yoksay */ }
    }
  }
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node && node.nodeType === 1) scan(node)
      }
    }
  })
  if (document.documentElement) {
    observer.observe(document.documentElement, { childList: true, subtree: true })
  }
})()
