'use strict'

/* Varsayılan tarayıcı kaydı denetimi (opt-in sözleşmesi).
 *   npm run test:default-browser
 */

const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')

let count = 0
function check(name, fn) {
  fn()
  count += 1
  console.log('  ok  ', name)
}

function source(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

console.log('Varsayılan tarayıcı kaydı denetimi')

const browserSrc = source('src/main/default-browser.js')
const ipcSrc = source('src/main/ipc.js')
const preloadSrc = source('src/preload/internal.js')
const settingsSrc = source('src/pages/settings.js')
const storeSrc = source('src/main/store.js')
const uninstallSrc = source('scripts/uninstall-cleanup.nsh')

check('modül RegisteredApplications + Capabilities kaydı yazıyor', () => {
  assert.match(browserSrc, /RegisteredApplications/)
  assert.match(browserSrc, /APP_KEY = 'Software\\+Nexora'/)
  assert.match(browserSrc, /CAPABILITIES_KEY = `\$\{APP_KEY\}\\+Capabilities`/)
  assert.match(browserSrc, /URLAssociations/)
  assert.match(browserSrc, /Nexora\.URL/)
  assert.match(browserSrc, /PROTOCOL = 'nexora'/)
})

check('kullanıcı onayı olmadan kayıt yazılmaz (opt-in)', () => {
  assert.match(storeSrc, /defaultBrowser: false/)
  /* applyDefaultBrowser yalnızca çağrıldığında yazar; çağrısı yalnızca IPC
     handler'ında ve paketlenmiş sürümde yapılır. */
  assert.match(browserSrc, /app\.isPackaged/)
  assert.match(ipcSrc, /internal:default-browser:set/)
  assert.doesNotMatch(browserSrc, /applyDefaultBrowser\(\s*true\s*\)/)
})

check('UserChoice (Windows varsayılanı) kendiliğinden değiştirilmez', () => {
  /* Yalnızca salt okunur sorgu; UserChoice anahtarına yazma yok. */
  assert.doesNotMatch(browserSrc, /UserChoice.*,\s*'\/v'/)
  assert.doesNotMatch(browserSrc, /add.*UserChoice/)
  assert.match(browserSrc, /chosenProgId/)
})

check('http/https UserChoice ProgID karşılaştırması doğru anahtarı okuyor', () => {
  assert.match(browserSrc, /UrlAssociations/)
  assert.match(browserSrc, /UserChoice/)
  assert.match(browserSrc, /chosenProgId\('http'\)/)
  assert.match(browserSrc, /chosenProgId\('https'\)/)
  assert.match(browserSrc, /'ProgId'/)
})

check('ayarlar arayüzü durum metni ve eylemleri sunuyor', () => {
  assert.match(settingsSrc, /defaultBrowserText/)
  assert.match(settingsSrc, /switchControl\('defaultBrowser'\)/)
  assert.match(settingsSrc, /refreshDefaultBrowserBtn/)
  assert.match(settingsSrc, /openDefaultBrowserBtn/)
})

check('preload kanalları IPC handlerlarıyla eşleşiyor', () => {
  for (const channel of ['status', 'set', 'open-settings']) {
    assert.ok(preloadSrc.includes(`internal:default-browser:${channel}`), channel)
    assert.ok(ipcSrc.includes(`internal:default-browser:${channel}`), channel)
  }
})

check('kaldırıcı varsayılan tarayıcı kayıtlarını temizliyor', () => {
  assert.match(uninstallSrc, /Software\\Classes\\Nexora\.URL/)
  assert.match(uninstallSrc, /Software\\Classes\\nexora/)
  assert.match(uninstallSrc, /Software\\Nexora/)
  assert.match(uninstallSrc, /RegisteredApplications" "Nexora/)
})

check('varsayılan değiştirme komutu yok (setAsDefaultBrowser vb.)', () => {
  assert.doesNotMatch(browserSrc, /setAsDefaultProtocolClient|SetDefaultBrowser|UserChoice.*write/i)
})

console.log(`\nSONUÇ: PASS — ${count} kontrol geçti`)
