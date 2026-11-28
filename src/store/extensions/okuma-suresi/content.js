(() => {
  const KEY = 'nexora-okuma-suresi'
  const existing = document.getElementById(KEY)
  if (existing) existing.remove()

  const words = (document.body && document.body.innerText || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length
  const minutes = Math.max(1, Math.ceil(words / 220))

  const badge = document.createElement('div')
  badge.id = KEY
  badge.textContent = `${minutes} dk okuma`
  Object.assign(badge.style, {
    position: 'fixed',
    right: '16px',
    bottom: '16px',
    zIndex: '2147483647',
    padding: '6px 11px',
    borderRadius: '999px',
    background: 'rgba(18,18,24,0.88)',
    color: '#fff',
    font: '12px/1.4 system-ui, sans-serif',
    boxShadow: '0 4px 16px rgba(0,0,0,0.28)',
    pointerEvents: 'none'
  })
  document.body.appendChild(badge)

  const observer = new MutationObserver(() => {
    const next = (document.body && document.body.innerText || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean).length
    const nextMinutes = Math.max(1, Math.ceil(next / 220))
    badge.textContent = `${nextMinutes} dk okuma`
  })
  observer.observe(document.body, { childList: true, subtree: true, characterData: true })
})()
