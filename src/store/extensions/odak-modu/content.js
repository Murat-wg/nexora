(() => {
  const KEY = 'nexora-odak-modu'
  if (document.documentElement.classList.contains(KEY)) return
  const style = document.createElement('style')
  style.id = KEY + '-style'
  style.textContent = `
    html.${KEY} img, html.${KEY} video, html.${KEY} iframe,
    html.${KEY} [class*="ad-" i], html.${KEY} [id*="ad-" i],
    html.${KEY} [class*="reklam" i], html.${KEY} [id*="reklam" i] {
      display: none !important;
    }
    html.${KEY} *, html.${KEY} *::before, html.${KEY} *::after {
      animation: none !important;
      transition: none !important;
    }
    html.${KEY} body { max-width: 860px; margin: 0 auto; }
  `
  document.documentElement.appendChild(style)
  document.documentElement.classList.add(KEY)
})()
