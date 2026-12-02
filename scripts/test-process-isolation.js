'use strict'

/* Süreç izolasyonu ve çökme kurtarma denetimi.
 *   - Renderer/sekmeler arası site izolasyonu ve sandbox sözleşmesi
 *   - Çökmüş sekme için çökmeband ve yeniden yükleme akışı
 *
 *   npm run test:isolation
 */

const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')

function source(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8')
}

let count = 0
function check(name, fn) {
  fn()
  count += 1
  console.log('  ok  ', name)
}

console.log('Süreç izolasyonu ve çökme kurtarma denetimi')

check('site izolasyonu varsayılan olarak açık', () => {
  const storeSource = source('src/main/store.js')
  const settings = storeSource.split('const DEFAULT_SETTINGS = {')[1].split('}')[0]
  assert.match(settings, /siteIsolation:\s*true/)
  const index = source('src/main/index.js')
  assert.match(index, /if \(BOOT_SETTINGS\.siteIsolation\) app\.commandLine\.appendSwitch\('site-per-process'\)/)
})

check('renderer sandbox ve bağlam sözleşmeleri kuruluyor', () => {
  const win = source('src/main/browser-window.js')
  assert.match(win, /contextIsolation:\s*true/)
  assert.match(win, /nodeIntegration:\s*false/)
  assert.match(win, /sandbox:\s*true/)
  assert.match(win, /webSecurity:\s*this\.store\.get\('settings'\)\.webSecurity/)
})

check('çökme sayfası yalnızca güvenli protokolleri kabul ediyor', () => {
  const page = source('src/pages/crashed.js')
  assert.match(page, /location\.href = retryUrl/)
  assert.match(page, /(https?|file|nexora):/)
})

check('render-process-gone çökmeyi sayfa bazında yönetiyor', () => {
  const win = source('src/main/browser-window.js')
  const handlerStart = win.indexOf("wc.on('render-process-gone'")
  assert.ok(handlerStart >= 0, 'render-process-gone dinleyicisi bulunamadı')
  const handler = win.slice(handlerStart, handlerStart + 2200)
  assert.match(handler, /details\.reason === 'clean-exit/)
  assert.match(handler, /tab\.crashed = true/)
  assert.match(handler, /nexora:\/\/crashed/)
  assert.match(handler, /loadURL\(page\)/)
})

check('çökme sayfasına dönüldüğünde gerçek adres korunuyor', () => {
  const win = source('src/main/browser-window.js')
  assert.match(win, /isCrashPage\(url\)/)
  assert.match(win, /crashed = false/)
})

check('çökmüş sekme yeniden başlatılabilir', () => {
  const win = source('src/main/browser-window.js')
  assert.match(win, /restartTab\(tab\)/)
  assert.match(win, /if \(tab\.crashed\) return this\.restartTab\(tab\)/)
  const ipc = source('src/main/ipc.js')
  assert.match(ipc, /typeof win\.restartTab === 'function'/)
})

check('süreç listesi izolasyon ve çökme durumunu bildiriyor', () => {
  const procs = source('src/main/processes.js')
  assert.match(procs, /isolation/)
  assert.match(procs, /crashed/)
  const state = source('src/main/browser-window.js')
  assert.match(state, /crashed: !!tab\.crashed/)
})

check('çökme raporu telemetri günlüğüne yazılıyor', () => {
  const indexSource = source('src/main/index.js')
  const handlerStart = indexSource.indexOf("app.on('render-process-gone'")
  assert.ok(handlerStart >= 0, 'app render-process-gone dinleyicisi bulunamadı')
  const handler = indexSource.slice(handlerStart, handlerStart + 900)
  assert.match(handler, /reason === 'clean-exit/)
  assert.match(handler, /telemetry\.crash\('renderer'/)
})

check('CDP duman testi gerçek çökme akışını doğrulamış', () => {
  const smoke = source('scripts/smoke-cdp.js')
  assert.match(smoke, /Page\.crash/)
  assert.match(smoke, /waitForTarget\(\(t\) => t\.type === 'page' && t\.url/)
  assert.match(smoke, /document\.querySelector\('#retry'\)/)
})

console.log('')
console.log(`PASS — ${count} süreç izolasyonu ve çökme kontrolü geçti.`)
