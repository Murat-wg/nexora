'use strict'

/* Dikey sekmeler sözleşmesi: yerleşim, sürükleme ekseni, ayar/menü/kısayol
 * bağları ve içerik görünümünün kenar çubuğu kadar kaydırılması.
 *      npm run test:vertical-tabs
 */

const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const store = read('src', 'main', 'store.js')
const main = read('src', 'main', 'browser-window.js')
const shortcuts = read('src', 'main', 'shortcuts.js')
const ipc = read('src', 'main', 'ipc.js')
const preload = read('src', 'preload', 'chrome.js')
const app = read('src', 'renderer', 'app.js')
const css = read('src', 'renderer', 'styles.css')
const settings = read('src', 'pages', 'settings.js')
const pkg = read('package.json')
const ci = read('.github', 'workflows', 'ci.yml')
const readme = read('README.md')

const checks = []
function check(name, fn) {
  checks.push([name, fn])
}
function has(text, re, label) {
  assert.ok(re.test(text), `eşleşmedi: ${label || String(re)}`)
}

check('ayar varsayılanı ve menü/kısayol bağlantısı', () => {
  has(store, /verticalTabs:\s*false/, 'varsayılan kapalı')
  has(main, /label:\s*'Dikey sekmeler'/, 'menü öğesi')
  has(main, /type:\s*'checkbox'[\s\S]{0,120}verticalTabs/, 'menü onay kutusu')
  has(main, /setSetting\('verticalTabs'/, 'menü kaydı')
  has(shortcuts, /setSetting\('verticalTabs'/, 'klavye kısayolu')
  has(shortcuts, /key === 'v'/, 'V tuşu')
  has(settings, /switchControl\('verticalTabs'\)/, 'ayarlar anahtarı')
})

check('dikey yerleşim CSS grid ile kenar çubuğu oluşturuyor', () => {
  has(css, /body\.vertical-tabs #chrome\s*\{[\s\S]*?display:\s*grid/, 'grid yerleşim')
  has(css, /grid-template-columns:\s*232px/, 'kenar çubuğu genişliği')
  has(css, /body\.vertical-tabs \.tabbar\s*\{[\s\S]*?flex-direction:\s*column/, 'dikey sekme şeridi')
  has(css, /body\.vertical-tabs \.tabbar\s*\{[\s\S]*?height:\s*100vh/, 'tam yükseklik')
  has(css, /body\.vertical-tabs \.tabs\s*\{[\s\S]*?overflow-y:\s*auto/, 'kaydırılabilir liste')
  has(css, /body\.vertical-tabs \.tab\s*\{[\s\S]*?width:\s*100%/, 'tam genişlik sekme')
  has(css, /body\.vertical-tabs \.toolbar\s*\{[\s\S]*?grid-column:\s*2/, 'araç çubuğu sağ sütunda')
  has(css, /body\.vertical-tabs \.window-controls/, 'pencere düğmeleri')
})

check('içerik görünümü kenar çubuğu kadar sağa kaydırılıyor', () => {
  has(main, /this\.sidebarWidth = 0/, 'kenar çubuğu durumu')
  has(main, /const sidebar = this\.appMode \|\| this\.htmlFullscreen \? 0 : this\.sidebarWidth/, 'tam ekran istisnası')
  has(main, /this\.chromeView\.setBounds\(sidebar > 0/, 'chrome tam pencere')
  has(main, /const left = sidebar/, 'içerik sol ofseti')
  has(main, /const contentWidth = Math\.max\(0, width - left\)/, 'içerik genişliği')
  has(main, /active\.view\.setBounds\(\{ x: left, y: top, width: leftWidth/, 'bölünmüş ekran sol panel')
  has(main, /split\.view\.setBounds\(\{ x: left \+ leftWidth \+ gap/, 'bölünmüş ekran sağ panel')
  has(main, /tab\.view\.setBounds\(\{ x: left, y: this\.htmlFullscreen \? 0 : top, width: contentWidth/, 'normal içerik')
})

check('IPC ve preload kenar çubuğu genişliğini taşıyor', () => {
  has(preload, /setSidebar:\s*\(width\)\s*=>\s*send\('chrome:sidebar', width\)/, 'preload setSidebar')
  has(ipc, /ipcMain\.on\('chrome:sidebar'/, 'IPC kanalı')
  has(ipc, /win\.sidebarWidth = Math\.min\(360, Math\.max\(0, Math\.round\(width\)\)\)/, 'genişlik sınırı')
  has(ipc, /win\.updateLayout\(\)/, 'yerleşim güncellemesi')
})

check('arayüz sınıfı, yükseklik ve sürükleme eksenini yönetiyor', () => {
  has(app, /classList\.toggle\('vertical-tabs', vertical\)/, 'body sınıfı')
  has(app, /const SIDEBAR_WIDTH = 232/, 'kenar çubuğu sabiti')
  has(app, /api\.setSidebar\(SIDEBAR_WIDTH\)/, 'genişlik bildirimi')
  has(app, /api\.setSidebar\(0\)/, 'yatay modda sıfır')
  has(app, /e\.clientY < r\.top \+ r\.height \/ 2/, 'dikey sürükleme')
  has(app, /marker\.style\.height = '2px'/, 'dikey işaret çizgisi')
  has(app, /reportLayout\(\)/, 'yerleşim raporu')
})

check('belgeler ve test hattı güncel', () => {
  has(readme, /Dikey sekmeler/, 'README bölümü')
  has(readme, /test:vertical-tabs/, 'README test satırı')
  has(pkg, /"test:vertical-tabs":\s*"node scripts\/test-vertical-tabs\.js"/, 'package script')
  has(ci, /test-vertical-tabs\.js/, 'CI adımı')
})

;(async () => {
  console.log('Dikey sekmeler')
  for (const [name, fn] of checks) {
    await fn()
    console.log('  ok  ', name)
  }
  console.log('')
  console.log(`PASS — ${checks.length} dikey sekme kontrolü geçti.`)
})().catch((err) => {
  console.error(err)
  process.exit(1)
})
