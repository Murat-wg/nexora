'use strict'

/* Eklenti güncelleme bildirimi ayrıştırıcısı için birim testleri.
 *   npm run test:extensions
 */

/* Eklenti güncelleme, chrome.runtime köprü ve Web Store akış denetimi */
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { parseUpdateManifest, safeUpdateURL } = require(path.join(__dirname, '..', 'src', 'main', 'extension-update'))

let count = 0
function check(name, fn) {
  fn()
  count += 1
  console.log('  ok  ', name)
}

console.log('Eklenti güncelleme denetimi')

check('JSON bildiriminden sürüm ve CRX adresi çıkarılıyor', () => {
  const manifest = parseUpdateManifest(JSON.stringify({
    addon: { version: '1.2.3', url: 'https://cdn.gercek.com/ext/1.2.3.crx' }
  }))
  assert.deepEqual(manifest, { version: '1.2.3', url: 'https://cdn.gercek.com/ext/1.2.3.crx' })

  const plain = parseUpdateManifest('{"version":"2.0","url":"https://cdn.gercek.com/ext.crx"}')
  assert.equal(plain.version, '2.0')
  assert.equal(plain.url, 'https://cdn.gercek.com/ext.crx')
})

check('Chrome gupdate XML bildirimi ayrıştırılıyor', () => {
  const xml = '<?xml version="1.0"?><gupdate xmlns="http://www.google.com/update2/response">' +
    '<app appid="abc"><updatecheck codebase="https://cdn.gercek.com/ext.crx?a=1&amp;b=2" ' +
    'version="3.1.4" status="ok"/></app></gupdate>'
  assert.deepEqual(parseUpdateManifest(xml), {
    version: '3.1.4',
    url: 'https://cdn.gercek.com/ext.crx?a=1&b=2'
  })
})

check('tek satırlık öznitelikler ve tek tırnak destekleniyor', () => {
  const xml = "<updatecheck version='4.0' codebase='https://cdn.gercek.com/a.crx'/>"
  assert.deepEqual(parseUpdateManifest(xml), { version: '4.0', url: 'https://cdn.gercek.com/a.crx' })
})

check('güvensiz veya eksik bildirimler reddediliyor', () => {
  assert.equal(parseUpdateManifest('Cr24\u0000\u0000\u0000\u0000'), null)
  assert.equal(parseUpdateManifest('{"version":"1.0"}'), null)
  assert.equal(parseUpdateManifest('{"url":"https://cdn.gercek.com/a.crx"}'), null)
  assert.equal(parseUpdateManifest('{"version":"1.0","url":"http://uzak.sunucu/a.crx"}'), null)
  assert.equal(parseUpdateManifest('{"version":"1.0","url":"https://k:s@cdn.gercek.com/a.crx"}'), null)
  assert.equal(parseUpdateManifest('<gupdate><app/></gupdate>'), null)
  assert.equal(parseUpdateManifest('bozuk'), null)
})

check('yerel test için loopback adresi kabul ediliyor', () => {
  assert.ok(safeUpdateURL('http://127.0.0.1:8787/a.crx'))
  assert.ok(safeUpdateURL('https://cdn.gercek.com/a.crx'))
  assert.equal(safeUpdateURL('http://192.168.1.5/a.crx'), null)
})

check('extensions.js bildirim ve CRX adreslerini ayrı alıyor', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'extensions.js'), 'utf8')
  assert.match(source, /require\('\.\/extension-update'\)/)
  assert.match(source, /parseUpdateManifest\(await response\.text\(\)\)/)
  assert.match(source, /safeUpdateURL\(item\.updateUrl\)/)
  assert.match(source, /net\.fetch\(manifest\.url, \{ signal: controller\.signal \}\)/)
  assert.match(source, /await response\.text\(\)/)
})

check('chrome.runtime getManifest/getURL/getTheme/getBackground köprüsü tamamlandı', () => {
  const chromeSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload', 'chrome.js'), 'utf8')
  const ipcSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'ipc.js'), 'utf8')
  const extSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'extensions.js'), 'utf8')
  assert.match(chromeSource, /runtime:\s*\{/)
  assert.match(chromeSource, /getManifest:\s*\(id\)\s*=>\s*invoke\(['"]chrome:extensions-runtime-manifest['"]/)
  assert.match(chromeSource, /getURL:\s*\(arg\)\s*=>\s*invoke\(['"]chrome:extensions-runtime-get-url['"]/)
  assert.match(chromeSource, /getTheme:\s*\(id\)\s*=>\s*invoke\(['"]chrome:extensions-runtime-theme['"]/)
  assert.match(chromeSource, /getBackground:\s*\(id\)\s*=>\s*invoke\(['"]chrome:extensions-runtime-background['"]/)
  assert.match(ipcSource, /ipcMain\.handle\(['"]chrome:extensions-runtime-manifest['"]/)
  assert.match(ipcSource, /ipcMain\.handle\(['"]chrome:extensions-runtime-get-url['"]/)
  assert.match(ipcSource, /ipcMain\.handle\(['"]chrome:extensions-runtime-theme['"]/)
  assert.match(ipcSource, /ipcMain\.handle\(['"]chrome:extensions-runtime-background['"]/)
  assert.match(extSource, /getManifest\(id\)/)
  assert.match(extSource, /getTheme\(id\)/)
  assert.match(extSource, /getBackground\(id\)/)
})

check('Web Store uzak katalogden eklenti akışı güvenli biçimde kuruluyor', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'extensions.js'), 'utf8')
  assert.match(source, /async\s+refreshCatalog\(\)/)
  assert.match(source, /safeCatalogURL\(/)
  assert.match(source, /net\.fetch\(url, \{ signal: controller\.signal \}\)/)
  assert.match(source, /5 \* 1024 \* 1024/)
  assert.match(source, /async\s+installStore\(id\)/)
  assert.match(source, /safeCatalogURL\(item\.url\)/)
  assert.match(source, /net\.fetch\(remoteUrl/)
  assert.match(source, /installFromFile\(tempFile\)/)
  assert.match(source, /source:\s*STORE_SOURCE/)
  assert.match(source, /async\s+checkUpdates\(\)/)
  assert.match(source, /item\.source === STORE_SOURCE/)
})

check('mağaza içi istatistik paneli katalog ve yerel durumu hesaplıyor', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'store.html'), 'utf8')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'store.js'), 'utf8')
  assert.match(html, /id="storeStats"/)
  assert.match(source, /function installCount\(value\)/)
  assert.match(source, /function compactCount\(value\)/)
  assert.match(source, /function catalogStats\(\)/)
  assert.match(source, /function renderStats\(\)/)
  assert.match(source, /renderStats\(\)\s*\n\s*renderChips\(\)/)
  assert.match(source, /data-stat="catalog"/)
  assert.match(source, /data-stat="installed"/)
  assert.match(source, /data-category-bar/)
  assert.match(source, /isNewerVersion\(item\.version, row\.version\)/)
})

check('mağaza UI sıralama, durum filtresi, rozet ve diyalog akışını sunuyor', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'store.html'), 'utf8')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'pages', 'store.js'), 'utf8')
  assert.match(html, /id="statusFilter"/)
  assert.match(html, /id="sortSelect"/)
  assert.match(html, /id="refreshBtn"/)
  assert.match(html, /id="loading"/)
  assert.match(html, /role="dialog"/)
  assert.match(html, /aria-live="polite"/)
  assert.match(source, /function sortItems\(items\)/)
  assert.match(source, /statusFilter === 'installed'/)
  assert.match(source, /statusFilter === 'updates'/)
  assert.match(source, /function updateAvailable\(item\)/)
  assert.match(source, /store-badge update/)
  assert.match(source, /data-detail-action="update"/)
  assert.match(source, /function setRefreshBusy\(busy\)/)
  assert.match(source, /function renderStatusFilter\(\)/)
})

console.log('')
console.log(`PASS — ${count} eklenti güncelleme kontrolü geçti.`)
