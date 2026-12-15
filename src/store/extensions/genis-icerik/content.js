(() => {
  const KEY = 'nexora-genis-icerik'
  const existing = document.getElementById(KEY)
  if (existing) {
    existing.remove()
    return
  }
  const style = document.createElement('style')
  style.id = KEY
  style.textContent = [
    'html, body { max-width: none !important; }',
    'main, article, [role="main"], .container, .content, .wrapper, .post, .entry-content {',
    '  max-width: 100% !important; width: auto !important;',
    '  margin-left: 0 !important; margin-right: 0 !important;',
    '}'
  ].join('\n')
  document.documentElement.appendChild(style)
})()
