(() => {
  const KEY = 'nexora-tablo-seritleme'
  if (document.getElementById(KEY)) return
  const style = document.createElement('style')
  style.id = KEY
  style.textContent = [
    'table tr:nth-child(even):not(:has(> th)) { background-color: rgba(124, 92, 255, 0.07) !important; }',
    'table tr:hover:not(:has(> th)) { background-color: rgba(34, 211, 238, 0.13) !important; }',
    'table td { transition: background-color 0.12s ease; }'
  ].join('\n')
  document.documentElement.appendChild(style)
})()
