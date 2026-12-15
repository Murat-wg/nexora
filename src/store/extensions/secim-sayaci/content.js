(() => {
  const KEY = 'nexora-secim-sayaci'
  if (document.getElementById(KEY)) return
  const toast = document.createElement('div')
  toast.id = KEY
  Object.assign(toast.style, {
    position: 'fixed', top: '16px', left: '50%', transform: 'translateX(-50%)',
    padding: '7px 14px', borderRadius: '999px', background: 'rgba(15,15,22,0.92)',
    color: '#fff', font: '13px/1.4 system-ui, sans-serif', display: 'none',
    pointerEvents: 'none', boxShadow: '0 6px 20px rgba(0,0,0,0.32)', zIndex: '2147483647'
  })
  toast.setAttribute('aria-live', 'polite')
  document.documentElement.appendChild(toast)
  let timer = null
  const show = (text) => {
    toast.textContent = text
    toast.style.display = 'block'
    clearTimeout(timer)
    timer = setTimeout(() => { toast.style.display = 'none' }, 2200)
  }
  window.addEventListener('keydown', (event) => {
    if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return
    if (event.key.toLowerCase() !== 'c') return
    const target = event.target
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
    event.preventDefault()
    const text = String((window.getSelection && window.getSelection().toString()) || '').trim()
    if (!text) return show('Önce metin seçin')
    const words = text.split(/\s+/).filter(Boolean).length
    const chars = text.length
    show(words + ' kelime · ' + chars + ' karakter')
  }, true)
})()
