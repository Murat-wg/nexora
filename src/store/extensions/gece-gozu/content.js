(() => {
  const KEY = 'nexora-gece-gozu'
  if (document.documentElement.classList.contains(KEY)) return
  const style = document.createElement('style')
  style.id = KEY + '-style'
  style.textContent = `
    html.${KEY} { filter: invert(0.9) hue-rotate(180deg) !important; background: #101014 !important; }
    html.${KEY} img, html.${KEY} video, html.${KEY} canvas { filter: invert(1) hue-rotate(180deg) !important; }
  `
  document.documentElement.appendChild(style)
  document.documentElement.classList.add(KEY)
})()
