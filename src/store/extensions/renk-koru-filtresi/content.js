(() => {
  const KEY = 'nexora-renk-koru-filtresi'
  const FILTER_ID = KEY + '-matrix'
  const STYLE_ID = KEY + '-style'
  if (document.getElementById(KEY)) return
  const MODES = [
    { name: 'Düteranopi', values: '0.625 0.375 0 0 0  0.7 0.3 0 0 0  0 0.3 0.7 0 0  0 0 0 1 0' },
    { name: 'Protanopi', values: '0.567 0.433 0 0 0  0.558 0.442 0 0 0  0 0.242 0.758 0 0  0 0 0 1 0' },
    { name: 'Tritanopi', values: '0.95 0.05 0 0 0  0 0.433 0.567 0 0  0 0.475 0.525 0 0  0 0 0 1 0' },
    { name: 'Kapalı', values: '' }
  ]
  let index = 0
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.id = KEY
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  svg.setAttribute('aria-hidden', 'true')
  svg.style.position = 'absolute'
  const filter = document.createElementNS('http://www.w3.org/2000/svg', 'filter')
  filter.id = FILTER_ID
  const matrix = document.createElementNS('http://www.w3.org/2000/svg', 'feColorMatrix')
  matrix.setAttribute('type', 'matrix')
  filter.appendChild(matrix)
  svg.appendChild(filter)
  document.documentElement.appendChild(svg)
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = 'html.' + KEY + ' { filter: url(#' + FILTER_ID + ') !important; }'
  document.documentElement.appendChild(style)
  const toast = document.createElement('div')
  toast.id = KEY + '-toast'
  Object.assign(toast.style, {
    position: 'fixed', top: '16px', left: '50%', transform: 'translateX(-50%)',
    padding: '7px 14px', borderRadius: '999px', background: 'rgba(15,15,22,0.92)',
    color: '#fff', font: '13px/1.4 system-ui, sans-serif', display: 'none',
    pointerEvents: 'none', zIndex: '2147483647'
  })
  toast.setAttribute('aria-live', 'polite')
  document.documentElement.appendChild(toast)
  let timer = null
  const apply = () => {
    const mode = MODES[index]
    const active = index < MODES.length - 1
    document.documentElement.classList.toggle(KEY, active)
    if (active) matrix.setAttribute('values', mode.values)
    toast.textContent = 'Renk filtresi: ' + mode.name
    toast.style.display = 'block'
    clearTimeout(timer)
    timer = setTimeout(() => { toast.style.display = 'none' }, 1600)
  }
  apply()
  window.addEventListener('keydown', (event) => {
    if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return
    if (event.key.toLowerCase() !== 'd') return
    event.preventDefault()
    index = (index + 1) % MODES.length
    apply()
  }, true)
})()
