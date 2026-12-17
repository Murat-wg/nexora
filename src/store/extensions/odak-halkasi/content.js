(() => {
  const KEY = 'nexora-odak-halkasi'
  if (document.getElementById(KEY)) return
  const style = document.createElement('style')
  style.id = KEY
  style.textContent = [
    'a:focus-visible, button:focus-visible, input:focus-visible, select:focus-visible,',
    'textarea:focus-visible, summary:focus-visible, [tabindex]:focus-visible,',
    '[contenteditable]:focus-visible {',
    '  outline: 3px solid #5b46e8 !important;',
    '  outline-offset: 2px !important;',
    '  box-shadow: 0 0 0 5px rgba(34, 211, 238, 0.4) !important;',
    '}'
  ].join('\n')
  document.documentElement.appendChild(style)
})()
