(() => {
  const KEY = 'nexora-okuma-ilerlemesi'
  let bar = document.getElementById(KEY)
  if (!bar) {
    bar = document.createElement('div')
    bar.id = KEY
    Object.assign(bar.style, {
      position: 'fixed',
      top: '0',
      left: '0',
      height: '3px',
      width: '0%',
      zIndex: '2147483647',
      background: 'linear-gradient(90deg, #7c5cff, #22d3ee)',
      pointerEvents: 'none'
    })
    document.documentElement.appendChild(bar)
  }
  const update = () => {
    const doc = document.documentElement
    const max = Math.max(1, doc.scrollHeight - window.innerHeight)
    const pct = Math.min(100, Math.max(0, (window.scrollY / max) * 100))
    bar.style.width = pct + '%'
  }
  window.addEventListener('scroll', update, { passive: true })
  window.addEventListener('resize', update, { passive: true })
  update()
})()
