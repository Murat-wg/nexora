'use strict'

$('#top').innerHTML = topbar('Hakkında')
$('#logo').innerHTML = BRAND

async function init() {
  let info = null
  try {
    info = await api.appInfo()
  } catch {
    /* yoksay */
  }
  if (!info) return
  $('#info').innerHTML = `
    <dt>Nexora sürümü</dt><dd>${esc(info.version)}</dd>
    <dt>Electron</dt><dd>${esc(info.electron)}</dd>
    <dt>Chromium</dt><dd>${esc(info.chrome)}</dd>
    <dt>Node.js</dt><dd>${esc(info.node)}</dd>
    <dt>Platform</dt><dd>${esc(info.platform)} / ${esc(info.arch)}</dd>
    <dt>Kullanıcı verisi</dt><dd>${esc(info.userData)}</dd>
  `
}

init()
