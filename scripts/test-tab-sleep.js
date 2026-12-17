'use strict'

/* Sekme uykusu (bellek tasarrufu) sözleşme denetimi.
 * Uyuma koşullarını, uyanma yolunu, korumaları ve arayüz sözleşmesini
 * kaynak düzeyinde kilitler. Electron gerekmediği için düz Node ile çalışır.
 *      npm run test:tab-sleep
 */

const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const win = read('src', 'main', 'browser-window.js')
const store = read('src', 'main', 'store.js')
const chromeApi = read('src', 'main', 'chrome-api.js')
const index = read('src', 'main', 'index.js')
const processes = read('src', 'main', 'processes.js')
const settings = read('src', 'pages', 'settings.js')
const renderer = read('src', 'renderer', 'app.js')
const styles = read('src', 'renderer', 'styles.css')

let count = 0
function check(name, fn) {
  fn()
  count += 1
  console.log('  ok  ', name)
}

/* Hata çıktısında tüm dosya basılmasın diye eşleşme yardımcısi. */
function has(text, re, label) {
  assert.ok(re.test(text), `eşleşmedi: ${label || String(re)}`)
}

console.log('Sekme uykusu denetimi')

check('ayar varsayılanları tanımlı (5 dakika, açık)', () => {
  has(store, /tabSleep: true/, 'store tabSleep')
  has(store, /tabSleepMinutes: 5/, 'store tabSleepMinutes')
})

check('uyku ve uyanma yolları tanımlı', () => {
  has(win, /canSleep\(tab\) \{/, 'canSleep')
  has(win, /sweepSleepingTabs\(\) \{/, 'sweepSleepingTabs')
  has(win, /sleepTab\(tab\) \{/, 'sleepTab')
  has(win, /wakeTab\(tab, opts = \{\}\) \{/, 'wakeTab')
  has(win, /wakeAllSleeping\(\) \{/, 'wakeAllSleeping')
})

check('tarama pencere kapalıysa veya uygulama modundaysa çalışmaz', () => {
  has(win, /sweepSleepingTabs\(\) \{[\s\S]{0,200}this\.destroyed \|\| this\.closing \|\| this\.appMode/, 'sweep guard')
})

check('indirme sürerken sekme uutmaz', () => {
  has(win, /downloads\.activeCount\(\) > 0/, 'activeCount guard')
})

check('yalnızca yeniden yüklenebilir adresler uyuur (dahili sayfalar hariç)', () => {
  has(win, /return \/\^\(\?:https\?\|file\):\/i\.test\(String\(tab\.url \|\| ''\)\)/, 'url whitelist')
})

check('etkin, bölünmüş, sabitlenmiş, sesli, çökük ve yüklenen sekmeler uymaz', () => {
  has(win, /tab\.id === this\.activeId \|\| tab\.id === this\.splitId/, 'aktif/bölünmüş')
  has(win, /tab\.pinned \|\| tab\.audible \|\| tab\.loading \|\| tab\.crashed/, 'durum dışı')
  has(win, /if \(tab\.viewAttached\) return false/, 'bağlı görünüm')
})

check('seçim ve uyandırma etkinlik zamanını günceller', () => {
  has(win, /this\.activeId = id[\r\n]+\s+tab\.lastActiveAt = Date\.now\(\)/, 'selectTab zaman damgası')
  has(win, /tab\.lastActiveAt = Date\.now\(\)[\r\n]+\s+view\.setVisible\(false\)/, 'wake zaman damgası')
})

check('uyuyan sekme görünümü seçilince uyanır', () => {
  has(win, /if \(!tab\.view \|\| !tab\.wc \|\| tab\.wc\.isDestroyed\(\)\) this\.wakeTab\(tab\)/, 'attach wake')
  has(win, /attachTabView\(tab\) \{/, 'attachTabView')
})

check('uyanma yeni view bağlar ve kayıtlı adresi yeniden yükler', () => {
  has(win, /const view = this\.createTabView\(\)[\r\n]+\s+const wc = this\.bindTabView\(tab, view\)/, 'bindTabView')
  has(win, /wc\.loadURL\(target\)\.catch\(/, 'wake load')
  has(win, /opts\.load !== false/, 'load opt')
})

check('uyuma view ve WebContents kapatır, sekme kaydını silmez', () => {
  has(win, /this\.detachTabView\(tab\)[\r\n]+\s+tab\.view = null[\r\n]+\s+tab\.wc = null/, 'null view/wc')
  has(win, /tab\.wc = null[\s\S]{0,160}wc\.close\(\)/, 'close after null')
  has(win, /if \(tab && tab\.wc === wc\)/, 'destroyed eslesmesi')
})

check('zoom, ses ve yükleme durumu uyanınca geri gelir', () => {
  has(win, /if \(tab\.zoom\) wc\.setZoomLevel\(tab\.zoom\)/, 'zoom')
  has(win, /wc\.setAudioMuted\(!!tab\.muted\)/, 'muted')
})

check('durum yükü uyuyan sekmeyi ve geçmiş gezinmeyi bildirir', () => {
  has(win, /tab\.sleeping\s*\? \{[\s\S]{0,140}tab\.sleepBack/, 'cached nav')
  has(win, /sleeping: !!tab\.sleeping/, 'sleeping alanı')
})

check(`kapatma ve pencere kapanışı boş WebContents'e dokunmaz`, () => {
  has(win, /if \(tab\.wc\) tab\.wc\.close\(\)/, 'closeTab koruması')
  has(win, /clearInterval\(this\.sleepTimer\)/, 'zamanlayıcı temizliği')
})

check('uyuyan sekme yenileme isteğinde uyanır', () => {
  has(win, /restartTab\(tab\) \{[\s\S]{0,240}if \(tab\.sleeping\) return !!this\.wakeTab\(tab\)/, 'restartTab wake')
})

check('ayar kapatılınca uyuyan sekmeler uyanır', () => {
  has(win, /key === 'tabSleep' && value === false\) this\.wakeAllSleeping\(\)/, 'setSetting wake')
})

check(`iç sayfa yayınları boş WebContents'e göndermez`, () => {
  has(index, /tab\.wc && !tab\.wc\.isDestroyed\(\) && \/\^nexora:\/\.test\(tab\.wc\.getURL\(\)\)/, 'broadcastInternal')
})

check('chrome.* köprüsü uykuyu discarded olarak bildirir ve enjeksiyonu bekletir', () => {
  has(chromeApi, /discarded: !!tab\.sleeping/, 'discarded')
  has(chromeApi, /const withLiveTab = async \(found, fn\)/, 'withLiveTab')
  has(chromeApi, /await waitForLoad\(wc\)/, 'waitForLoad')
  has(chromeApi, /if \(tab\.sleeping\) \{[\s\S]{0,120}wakeTab\(tab\)/, 'reload wake')
  has(chromeApi, /discard\(event, tabId\) \{[\s\S]{0,160}sleepTab\(tab\)/, 'discard')
  has(chromeApi, /if \(tab\.wc\) tab\.wc\.setAudioMuted/, 'muted koruması')
})

check('süreç sayfası uyuyan sekmeleri listeler', () => {
  has(processes, /sleeping,/, 'sleeping alanı')
  has(processes, /sleepingTabs/, 'sleepingTabs')
  has(read('src', 'pages', 'processes.js'), /Uyuyor • süreç kapalı/, 'meta metni')
})

check('ayarlar sayfasında anahtar ve süre seçeneği var', () => {
  has(settings, /switchControl\('tabSleep'\)/, 'anahtar')
  has(settings, /selectControl\('tabSleepMinutes'/, 'süre')
  has(settings, /\['5', '5 dakika'\]/, '5 dakika seçeneği')
})

check('sekme çubuğu uyuyan sekme rozeti gösterir', () => {
  has(renderer, /classList\.toggle\('sleeping', !!tab\.sleeping\)/, 'renderer sınıfı')
  has(renderer, /class="sleep-badge"/, 'rozet')
  has(styles, /\.tab\.sleeping \.sleep-badge \{/, 'css')
})

console.log('')
console.log(`PASS — ${count} sekme uykusu kontrolü geçti.`)
