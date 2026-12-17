(() => {
  const KEY = 'nexora-izleme-pikseli-engelleyici'
  if (document.documentElement.dataset.nexoraPikselEngel) return
  document.documentElement.dataset.nexoraPikselEngel = '1'
  const TRACKERS = [
    /google-analytics\.com\/(collect|gif|__utm)/i,
    /doubleclick\.net/i,
    /facebook\.com\/tr(\/|\?|$)/i,
    /scorecardresearch\.com/i,
    /hotjar\.com/i,
    /bat\.bing\.com/i,
    /pixel\.wp\.com/i
  ]
  const isPixel = (img) => {
    if (!img || img.tagName !== 'IMG') return false
    const w = Number(img.getAttribute('width'))
    const h = Number(img.getAttribute('height'))
    if (w === 1 && h === 1) return true
    if (img.complete && img.naturalWidth === 1 && img.naturalHeight === 1) return true
    const src = img.currentSrc || img.getAttribute('src') || ''
    return TRACKERS.some((pattern) => pattern.test(src))
  }
  const purge = (root) => {
    if (!root) return
    if (root.tagName === 'IMG' && isPixel(root)) {
      root.remove()
      return
    }
    if (root.querySelectorAll) {
      root.querySelectorAll('img').forEach((img) => { if (isPixel(img)) img.remove() })
    }
  }
  purge(document)
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node && node.nodeType === 1) purge(node)
      }
    }
  })
  if (document.documentElement) {
    observer.observe(document.documentElement, { childList: true, subtree: true })
  }
})()
