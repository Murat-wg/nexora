'use strict'

const i18n = window.NexoraI18n || {
  t: (_key, fallback) => fallback || '',
  apply: () => {},
  language: () => 'tr'
}

function tr(key, fallback) {
  return i18n.t(key, fallback)
}

function setHeadings() {
  $('#top h1').textContent = tr('shortcuts', 'Kısayollar')
  $('#pageTitle').textContent = tr('shortcuts.title', 'Kısayollar')
  $('#pageDesc').textContent = tr('shortcuts.desc', '')
}

$('#top').innerHTML = topbar(tr('shortcuts', 'Kısayollar'))
setHeadings()

async function init() {
  let lang = 'tr'
  try {
    const settings = await api.settings.get()
    if (settings && settings.language) lang = settings.language
  } catch { /* Varsayılan dil Türkçe */ }
  if (i18n.apply) i18n.apply(document, lang)
  setHeadings()
}

init()
