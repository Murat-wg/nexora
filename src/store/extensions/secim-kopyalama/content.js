(() => {
  const KEY = 'nexora-secim-kopyalama'
  if (document.getElementById(KEY)) return
  const button = document.createElement('button')
  button.id = KEY
  button.type = 'button'
  button.textContent = 'Kopyala'
  Object.assign(button.style, {
    position: 'fixed', display: 'none', zIndex: '2147483647', padding: '5px 10px',
    borderRadius: '8px', border: '0', background: '#5b46e8', color: '#fff',
    font: '12px/1.4 system-ui, sans-serif', cursor: 'pointer',
    boxShadow: '0 4px 14px rgba(0,0,0,0.28)'
  })
  document.documentElement.appendChild(button)
  let currentText = ''
  let hideTimer = null
  const hide = () => {
    button.style.display = 'none'
    currentText = ''
  }
  const show = () => {
    const selection = window.getSelection ? window.getSelection() : null
    if (!selection || selection.isCollapsed || !selection.rangeCount) return hide()
    const text = String(selection.toString() || '').trim()
    if (!text || text.length > 2000) return hide()
    const rect = selection.getRangeAt(0).getBoundingClientRect()
    if (!rect || (!rect.width && !rect.height)) return hide()
    currentText = text
    button.textContent = 'Kopyala'
    const left = Math.min(window.innerWidth - 90, Math.max(8, rect.left + rect.width / 2 - 34))
    const top = Math.max(8, rect.top - 34)
    button.style.left = left + 'px'
    button.style.top = top + 'px'
    button.style.display = 'block'
  }
  button.addEventListener('mousedown', (event) => event.preventDefault())
  button.addEventListener('click', async () => {
    const text = currentText
    if (!text) return
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text)
      } else {
        const area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        document.execCommand('copy')
        area.remove()
      }
      button.textContent = 'Kopyalandı'
      clearTimeout(hideTimer)
      hideTimer = setTimeout(hide, 900)
    } catch {
      button.textContent = 'Kopyalanamadı'
      clearTimeout(hideTimer)
      hideTimer = setTimeout(hide, 1200)
    }
  })
  document.addEventListener('mouseup', () => setTimeout(show, 0))
  document.addEventListener('mousedown', (event) => {
    if (event.target !== button) hide()
  }, true)
  window.addEventListener('scroll', hide, { passive: true })
  window.addEventListener('keydown', (event) => { if (event.key === 'Escape') hide() })
})()
