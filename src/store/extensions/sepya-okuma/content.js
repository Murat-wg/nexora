(() => {
  const KEY = 'nexora-sepya-okuma'
  const styleId = KEY + '-style'
  const apply = (on) => {
    let style = document.getElementById(styleId)
    if (on && !style) {
      style = document.createElement('style')
      style.id = styleId
      style.textContent = 'html.' + KEY + ' { filter: sepia(0.32) saturate(0.85) brightness(0.98) !important; background: #f7efe2 !important; } html.' + KEY + ' img, html.' + KEY + ' video, html.' + KEY + ' canvas, html.' + KEY + ' iframe { filter: none !important; }'
      document.documentElement.appendChild(style)
    }
    if (!on && style) style.remove()
    document.documentElement.classList.toggle(KEY, on)
  }
  apply(true)
  window.addEventListener('keydown', (event) => {
    if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 's') {
      event.preventDefault()
      apply(!document.documentElement.classList.contains(KEY))
    }
  }, true)
})()
