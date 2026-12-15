(() => {
  if (document.documentElement.dataset.nexoraDisYeniSekme) return
  document.documentElement.dataset.nexoraDisYeniSekme = '1'
  const isExternal = (anchor) => {
    if (!anchor || !anchor.href) return false
    if (anchor.hasAttribute('download')) return false
    if (!/^https?:/i.test(anchor.href)) return false
    try {
      return new URL(anchor.href, location.href).origin !== location.origin
    } catch {
      return false
    }
  }
  const fix = (anchor) => {
    if (!isExternal(anchor)) return
    if (anchor.target !== '_blank') anchor.target = '_blank'
    const rel = new Set((anchor.getAttribute('rel') || '').split(/\s+/).filter(Boolean))
    rel.add('noopener')
    rel.add('noreferrer')
    anchor.setAttribute('rel', [...rel].join(' '))
  }
  const scan = (root) => {
    if (!root) return
    if (root.tagName === 'A') fix(root)
    if (root.querySelectorAll) root.querySelectorAll('a[href]').forEach(fix)
  }
  scan(document)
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
