(() => {
  const KEY = 'nexora-gorsel-bilgisi'
  if (document.getElementById(KEY)) return
  const badge = document.createElement('div')
  badge.id = KEY
  Object.assign(badge.style, {
    position: 'fixed', right: '12px', bottom: '12px', padding: '5px 10px',
    borderRadius: '8px', background: 'rgba(15,15,22,0.92)', color: '#e8e8f0',
    font: '12px/1.4 system-ui, sans-serif', pointerEvents: 'none',
    boxShadow: '0 4px 16px rgba(0,0,0,0.3)', zIndex: '2147483647', display: 'none'
  })
  badge.setAttribute('aria-live', 'polite')
  document.documentElement.appendChild(badge)
  const hide = () => { badge.style.display = 'none' }
  document.addEventListener('mouseover', (event) => {
    const target = event.target
    if (!target || target.tagName !== 'IMG') return hide()
    const natural = (target.naturalWidth || 0) + ' × ' + (target.naturalHeight || 0) + ' px'
    const shown = Math.round(target.getBoundingClientRect().width) + ' × ' + Math.round(target.getBoundingClientRect().height) + ' px'
    badge.textContent = 'Doğal: ' + natural + ' · Gösterilen: ' + shown
    badge.style.display = 'block'
  }, true)
  document.addEventListener('mouseout', (event) => {
    if (event.target && event.target.tagName === 'IMG') hide()
  }, true)
  window.addEventListener('blur', hide)
})()
