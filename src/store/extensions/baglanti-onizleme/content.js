(() => {
  const KEY = 'nexora-baglanti-onizleme'
  if (document.getElementById(KEY)) return
  const badge = document.createElement('div')
  badge.id = KEY
  Object.assign(badge.style, {
    position: 'fixed', left: '8px', bottom: '8px', maxWidth: '70vw',
    padding: '5px 10px', borderRadius: '8px', background: 'rgba(15,15,22,0.92)',
    color: '#e8e8f0', font: '12px/1.4 system-ui, sans-serif', whiteSpace: 'nowrap',
    overflow: 'hidden', textOverflow: 'ellipsis', pointerEvents: 'none',
    boxShadow: '0 4px 16px rgba(0,0,0,0.3)', zIndex: '2147483647', display: 'none'
  })
  badge.setAttribute('aria-live', 'polite')
  document.documentElement.appendChild(badge)
  const hide = () => { badge.style.display = 'none' }
  document.addEventListener('mouseover', (event) => {
    const target = event.target
    const link = target && target.closest ? target.closest('a[href]') : null
    if (!link) return hide()
    const href = link.href || ''
    if (!/^https?:/i.test(href)) return hide()
    badge.textContent = href
    badge.style.display = 'block'
  }, true)
  document.addEventListener('mouseout', (event) => {
    const target = event.target
    const link = target && target.closest ? target.closest('a[href]') : null
    if (!link) return
    const next = event.relatedTarget
    if (next && link.contains && link.contains(next)) return
    hide()
  }, true)
  window.addEventListener('blur', hide)
})()
