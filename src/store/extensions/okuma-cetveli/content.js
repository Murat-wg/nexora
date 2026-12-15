(() => {
  const KEY = 'nexora-okuma-cetveli'
  if (document.getElementById(KEY)) return
  const ruler = document.createElement('div')
  ruler.id = KEY
  ruler.setAttribute('aria-hidden', 'true')
  Object.assign(ruler.style, {
    position: 'fixed', left: '0', right: '0', top: '0', height: '38px',
    background: 'rgba(255, 230, 80, 0.14)', borderTop: '1px solid rgba(255, 230, 80, 0.4)',
    borderBottom: '1px solid rgba(255, 230, 80, 0.4)',
    boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.16)', pointerEvents: 'none',
    zIndex: '2147483646', display: 'none'
  })
  document.documentElement.appendChild(ruler)
  const move = (event) => {
    if (event.pointerType === 'touch') return
    ruler.style.top = Math.max(0, event.clientY - 19) + 'px'
    ruler.style.display = 'block'
  }
  const hide = () => { ruler.style.display = 'none' }
  window.addEventListener('mousemove', move, { passive: true })
  window.addEventListener('mouseout', (event) => { if (!event.relatedTarget) hide() }, true)
  window.addEventListener('blur', hide)
  document.addEventListener('scroll', hide, { passive: true, capture: true })
})()
