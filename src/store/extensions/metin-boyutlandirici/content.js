(() => {
  const KEY = 'nexora-metin-boyutlandirici'
  if (document.getElementById(KEY)) return
  const STEPS = [100, 112.5, 125, 137.5, 150]
  let index = 0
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
  const apply = () => {
    const percent = STEPS[index]
    document.documentElement.style.fontSize = percent === 100 ? '' : percent + '%'
    toast.textContent = 'Metin boyutu: %' + percent
    toast.style.display = 'block'
    clearTimeout(timer)
    timer = setTimeout(() => { toast.style.display = 'none' }, 1400)
  }
  window.addEventListener('keydown', (event) => {
    if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return
    if (event.key === '+' || event.key === '=') {
      event.preventDefault()
      index = Math.min(STEPS.length - 1, index + 1)
      apply()
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault()
      index = Math.max(0, index - 1)
      apply()
    } else if (event.key === '0' || event.key === ')') {
      event.preventDefault()
      index = 0
      apply()
    }
  }, true)
})()
