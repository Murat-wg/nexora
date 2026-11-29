'use strict'

/* Görünmez sekmelerin WebContentsView'ini bağlı tutmaması için hızlı kaynak
   denetimi. Sekme başına renderer çalışma kümesini düşüren davranışı kilitler.
     npm run test:tab-memory
*/

const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'src', 'main', 'browser-window.js'), 'utf8')

let count = 0
function check(name, fn) {
  fn()
  count += 1
  console.log('  ok  ', name)
}

console.log('Sekme belleği denetimi')

check('bağlama/ayırma yardımcıları tanımlı', () => {
  assert.match(source, /attachTabView\(tab\) \{/)
  assert.match(source, /detachTabView\(tab\) \{/)
})

check('yeni sekme view’i doğrudan hiyerarşiye eklenmiyor', () => {
  assert.doesNotMatch(source, /contentView\.addChildView\(view\)/)
  assert.match(source, /viewAttached: false/)
})

check('sekme değişiminde eski view ayrılıyor, yeni view bağlanıyor', () => {
  assert.match(source, /this\.detachTabView\(prev\)/)
  assert.match(source, /this\.attachTabView\(tab\)/)
})

check('kaplanan view’ler yeniden bağlanıyor', () => {
  assert.match(source, /this\.splitId = tab\.id[\s\S]{0,220}this\.attachTabView\(tab\)/)
})

check('kapatılan sekmenin view’i ayrılıyor', () => {
  assert.match(source, /this\.detachTabView\(tab\)[\s\S]{0,80}tab\.wc\.close\(\)/)
})

check('yerleşim yalnızca bağlı view’leri ölçüyor', () => {
  assert.match(source, /if \(!tab\.viewAttached\) continue/)
  assert.match(source, /tab\.viewAttached && tab\.id !== active\.id/)
})

console.log('')
console.log(`PASS — ${count} sekme belleği kontrolü geçti.`)
