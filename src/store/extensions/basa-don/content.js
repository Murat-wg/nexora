(() => {
  const KEY = 'nexora-basa-don'
  if (document.getElementById(KEY)) return
  const button = document.createElement('button')
  button.id = KEY
  button.type = 'button'
  button.textContent = '↑'
  button.setAttribute('aria-label', 'Sayfanın başına dön')
  button.title = 'Başa dön'
  Object.assign(button.style, {
    position: 'fixed', right: '18px', bottom: '18px', width: '42px', height: '42px',
    borderRadius: '50%', border: '0', background: 'rgba(18,18,26,0.9)', color: '#fff',
    font: '20px/1 system-ui, sans-serif', cursor: 'pointer', display: 'none',
    boxShadow: '0 6px 20px rgba(0,0,0,0.32)', zIndex: '2147483647'
  })
  const update = () => {
    button.style.display = (window.scrollY || document.documentElement.scrollTop || 0) > 600 ? 'block' : 'none'
  }
  button.addEventListener('click', (event) => {
    event.preventDefault()
    window.scrollTo({ top: 0, behavior: 'smooth' })
  })
  window.addEventListener('scroll', update, { passive: true })
  window.addEventListener('resize', update, { passive: true })
  document.documentElement.appendChild(button)
  update()
})()
