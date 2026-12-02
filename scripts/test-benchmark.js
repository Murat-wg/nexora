'use strict'

/* Standart benchmark setinin kaynak sözleşmesini denetler.
   Tarayıcı başlatmaz; yalnızca senaryo tanımlarını, yerel fixture
   sözleşmesini, çıktı yollarını ve gizlilik sınırlarını doğrular.

   Kullanım:
     node scripts/test-benchmark.js
*/

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'scripts', 'benchmark-suite.js'), 'utf8')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const docs = fs.readFileSync(path.join(root, 'docs', 'benchmark-seti.md'), 'utf8')

let count = 0
function check(name, fn) {
  fn()
  count += 1
  console.log('  ok  ', name)
}

console.log('Standart benchmark seti denetimi')

check('dört standart senaryo tanımlı', () => {
  for (const id of ["id: 'dom'", "id: 'js'", "id: 'canvas'", "id: 'layout'"]) {
    assert.equal(source.includes(id), true, id)
  }
  assert.match(source, /metric: 'opsPerSec'/)
  assert.match(source, /metric: 'score'/)
  assert.match(source, /metric: 'fps'/)
})

check('yerel fixture sunucusu yalnızca loopback üzerinde çalışıyor', () => {
  assert.match(source, /server\.listen\(0, '127\.0\.0\.1'/)
  assert.match(source, /fixtureOrigin = `http:\/\/127\.0\.0\.1:/)
  assert.equal(/https?:\/\/(?!127\.0\.0\.1)/.test(source), false, 'harici URL olmamalı')
})

check('benchmark sayfaları tarayıcı içi ölçüm köprüsü sunuyor', () => {
  assert.match(source, /window\.__bench = \{ token:/)
  assert.match(source, /window\.__bench\.status = 'done'/)
  assert.match(source, /window\.__bench\.status = 'error'/)
  assert.match(source, /requestAnimationFrame\(frame\)/)
  assert.match(source, /rows\[j\]\.offsetHeight/)
  assert.match(source, /setTimeout\(step, 0\)/)
})

check('arka plan kısıtlamaları azaltılıyor ve profil geçici', () => {
  for (const flag of [
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-extensions',
    '--user-data-dir='
  ]) {
    assert.equal(source.includes(flag), true, flag)
  }
  assert.match(source, /nexora-bench-\$\{process\.pid\}-\$\{Date\.now\(\)\}/)
})

check('ölçüm ayarları ortam değişkenleriyle sınırlı', () => {
  for (const name of [
    'NEXORA_BENCH_RUNS',
    'NEXORA_BENCH_DURATION_MS',
    'NEXORA_BENCH_BROWSERS',
    'NEXORA_BENCH_NO_DOCS'
  ]) {
    assert.equal(source.includes(name), true, name)
  }
  assert.match(source, /positiveInt\(process\.env\.NEXORA_BENCH_RUNS, 3, 1, 10\)/)
  assert.match(source, /positiveInt\(process\.env\.NEXORA_BENCH_DURATION_MS, 2000, 500, 10000\)/)
})

check('sonuçlar JSON ve Markdown olarak yazılıyor', () => {
  assert.match(source, /benchmark-standard\.json/)
  assert.match(source, /benchmark-standard-\$\{stamp\}\.json/)
  assert.match(source, /docs.*benchmark-seti\.md/s)
  assert.match(docs, /Nexora standart benchmark seti/)
  assert.match(docs, /resmî Speedometer, JetStream veya MotionMark sonuçları değildir/)
})

check('npm betiği ve README bağlantısı tanımlı', () => {
  assert.equal(pkg.scripts['bench:standard'], 'node scripts/benchmark-suite.js')
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8')
  assert.match(readme, /bench:standard/)
  assert.match(readme, /benchmark-seti\.md/)
})

check('dizin hesabı Nexora tabanını kullanıyor', () => {
  assert.match(source, /function geometricMean\(values\)/)
  assert.match(source, /available\.find\(\(item\) => item\.id === 'nexora'\)/)
  assert.match(source, /item\.index = ratios\.length \? round\(geometricMean\(ratios\) \* 100, 1\) : null/)
})

console.log('')
console.log(`PASS — ${count} benchmark seti kontrolü geçti.`)
