'use strict'

/* Bellek tasarrufu (Memory Saver) sözleşmesi: modlar, süre/bellek baskısı
 * planlaması, istatistikler, uyku/uyanma kaydı, IPC/preload ve ayarlar UI.
 *      npm run test:memory-saver
 */

const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const saver = require(path.join(root, 'src', 'main', 'memory-saver'))
const storeText = read('src', 'main', 'store.js')
const main = read('src', 'main', 'browser-window.js')
const ipc = read('src', 'main', 'ipc.js')
const preload = read('src', 'preload', 'internal.js')
const settingsUi = read('src', 'pages', 'settings.js')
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

const MIN = 60000

check('varsayılan politika dengeli mod, 5 dakika ve baskı koruması', () => {
  const config = saver.resolve({})
  assert.deepEqual(config, { enabled: true, mode: 'balanced', minutes: 5, pressure: true, label: 'Dengeli' })
  assert.equal(saver.resolve({ tabSleep: false }).mode, 'off')
  assert.equal(saver.resolve({ tabSleep: false }).enabled, false)
  const maximum = saver.resolve({ tabSleep: true, memorySaverMode: 'maximum', tabSleepMinutes: 30 })
  assert.equal(maximum.mode, 'maximum')
  assert.equal(maximum.minutes, 1, 'maksimum modda süre 1 dakikaya iner')
  assert.equal(saver.resolve({ tabSleepMinutes: 0 }).minutes, 5, 'geçersiz süre varsayılan')
  assert.equal(saver.resolve({ tabSleepMinutes: 99999 }).minutes, 1440, 'üst sınır')
  assert.equal(saver.resolve({ memorySaverPressure: false }).pressure, false)
})

check('zaman aşımı planı yalnızca eski arka plan sekmelerini seçiyor', () => {
  const now = 1_700_000_000_000
  const config = saver.resolve({ tabSleepMinutes: 5 })
  const tabs = [
    { id: 1, lastActiveAt: now - 6 * MIN },
    { id: 2, lastActiveAt: now - 4 * MIN },
    { id: 3, lastActiveAt: now - 30 * MIN },
    { id: 4, lastActiveAt: 0 }
  ]
  const plan = saver.planSleep({ config, tabs, now })
  assert.deepEqual(plan.ids, [1, 3, 4])
  assert.equal(plan.reason, 'timeout')
  assert.equal(plan.pressure, false)

  const off = saver.planSleep({ config: saver.resolve({ tabSleep: false }), tabs, now })
  assert.deepEqual(off.ids, [])
  assert.equal(off.reason, 'off')
})

check('bellek baskısı arka plan sekmelerini beklemeden uyutuyor', () => {
  const now = Date.now()
  const tabs = [{ id: 10, lastActiveAt: now }, { id: 11, lastActiveAt: now - 1 }]
  const config = saver.resolve({ memorySaverPressure: true })
  const under = saver.planSleep({ config, tabs, now, pressure: true })
  assert.deepEqual(under.ids, [10, 11])
  assert.equal(under.reason, 'pressure')
  assert.equal(under.pressure, true)

  const protectedConfig = saver.resolve({ memorySaverPressure: false })
  const guarded = saver.planSleep({ config: protectedConfig, tabs, now, pressure: true })
  assert.deepEqual(guarded.ids, [])
  assert.equal(guarded.reason, 'timeout')
})

check('sistem belleği oranı baskı eşiğini doğru hesaplıyor', () => {
  assert.equal(saver.memoryPressureFromInfo({ total: 1000, free: 50 }), true)
  assert.equal(saver.memoryPressureFromInfo({ total: 1000, free: 300 }), false)
  assert.equal(saver.memoryPressureFromInfo({ total: 1000, free: 500, available: 60 }), true)
  assert.equal(saver.memoryPressureFromInfo({ total: 1000, free: 100, available: 400 }), false)
  assert.equal(saver.memoryPressureFromInfo(null), false)
  assert.equal(saver.memoryPressureFromInfo({ total: 0, free: 0 }), false)
  assert.equal(saver.memoryPressureFromInfo({}), false)
})

check('tahmini serbest bellek ve istatistik sayaçları', () => {
  assert.equal(saver.estimateFreedMb(0), 0)
  assert.equal(saver.estimateFreedMb(3), 3 * saver.ESTIMATED_MB_PER_TAB)
  assert.equal(saver.estimateFreedMb(-2), 0)
  assert.equal(saver.estimateFreedMb('bozuk'), 0)

  let stats = saver.normalizeStats({ slept: -5, woken: 'x', lastSleepAt: 12 })
  assert.deepEqual(stats, { slept: 0, woken: 0, lastSleepAt: 12, lastWakeAt: 0 })
  stats = saver.nextStats(stats, 'sleep', 1000)
  stats = saver.nextStats(stats, 'sleep', 2000)
  stats = saver.nextStats(stats, 'wake', 3000)
  assert.deepEqual(stats, { slept: 2, woken: 1, lastSleepAt: 2000, lastWakeAt: 3000 })
  assert.deepEqual(saver.nextStats(stats, 'reset', 4000), { slept: 0, woken: 0, lastSleepAt: 0, lastWakeAt: 0 })
})

check('varsayılan ayarlar ve politika ana sürece bağlı', () => {
  has(storeText, /tabSleep:\s*true/, 'tabSleep varsayılanı')
  has(storeText, /tabSleepMinutes:\s*5/, 'tabSleepMinutes varsayılanı')
  has(storeText, /memorySaverMode:\s*'balanced'/, 'mod varsayılanı')
  has(storeText, /memorySaverPressure:\s*true/, 'baskı koruması varsayılanı')
  has(main, /const memorySaver = require\('\.\/memory-saver'\)/, 'modül bağlantısı')
  has(main, /return memorySaver\.resolve\(settings\)/, 'sleepSettings politikası')
  has(main, /systemMemoryPressure\(\)\s*\{/, 'bellek baskısı ölçümü')
  has(main, /memorySaver\.memoryPressureFromInfo\(info\)/, 'Process API oranı')
  has(main, /const pressure = config\.pressure && this\.systemMemoryPressure\(\)/, 'tarama baskısı')
  has(main, /const plan = memorySaver\.planSleep\(\{/, 'uyku planı')
  has(main, /for \(const id of plan\.ids\)/, 'plan uygulaması')
  has(main, /if \(slept > 0 && plan\.pressure\) this\.toast\(/, 'baskı bildirimi')
  has(main, /this\.recordMemoryEvent\('sleep'\)/, 'uyku sayacı')
  has(main, /if \(wasSleeping\) this\.recordMemoryEvent\('wake'\)/, 'uyanma sayacı')
  has(main, /this\.store\.set\('memorySaverStats', stats\)/, 'istatistik kalıcılığı')
  has(main, /memorySaverStatus\(\)\s*\{/, 'durum özeti')
  has(main, /freedMb: memorySaver\.estimateFreedMb\(sleeping\)/, 'serbest bellek tahmini')
  has(main, /sleepAllEligible\(\)\s*\{/, 'şimdi uyut')
  has(main, /resetMemoryStats\(\)\s*\{/, 'sıfırlama')
  has(main, /key === 'tabSleep' && value === false\) this\.wakeAllSleeping\(\)/, 'kapatınca uyandırma korunuyor')
  has(main, /'Bellek tasarrufu: arka plan sekmelerini şimdi uyut'/, 'menü şimdi uyut')
  has(main, /'Bellek tasarrufu: uyuyan sekmeleri uyandır'/, 'menü uyandır')
})

check('IPC, preload ve ayarlar arayüzü tamam', () => {
  for (const action of ['status', 'sleep-all', 'wake-all', 'reset-stats']) {
    has(ipc, new RegExp("ipcMain\\.handle\\('internal:memory-saver:" + action + "'"), 'IPC ' + action)
  }
  for (const action of ['exceptions:list', 'exceptions:add', 'exceptions:remove']) {
    has(ipc, new RegExp("ipcMain\\.handle\\('internal:memory-saver:" + action + "'"), 'IPC ' + action)
  }
  has(ipc, /win\.sleepAllEligible\(\)/, 'IPC şimdi uyut')
  has(ipc, /win\.wakeAllSleeping\(\)/, 'IPC uyandır')
  has(ipc, /win\.resetMemoryStats\(\)/, 'IPC sıfırla')
  has(ipc, /win\.memorySaverExceptions\(\)/, 'IPC exceptions list')
  has(ipc, /win\.addMemorySaverException\(/, 'IPC exceptions add')
  has(ipc, /win\.removeMemorySaverException\(/, 'IPC exceptions remove')

  has(preload, /memorySaver:\s*\{[\s\S]*?invoke\('internal:memory-saver:status'\)/, 'preload status')
  has(preload, /invoke\('internal:memory-saver:sleep-all'\)/, 'preload sleep-all')
  has(preload, /invoke\('internal:memory-saver:wake-all'\)/, 'preload wake-all')
  has(preload, /invoke\('internal:memory-saver:reset-stats'\)/, 'preload reset-stats')
  has(preload, /invoke\('internal:memory-saver:exceptions:list'\)/, 'preload exceptions:list')
  has(preload, /invoke\('internal:memory-saver:exceptions:add',\s*host\)/, 'preload exceptions:add')
  has(preload, /invoke\('internal:memory-saver:exceptions:remove',\s*host\)/, 'preload exceptions:remove')

  has(settingsUi, /Bellek tasarrufu \(Memory Saver\)/, 'ayar kartı')
  has(settingsUi, /tabSleep/, 'uyku anahtarı')
  has(settingsUi, /tabSleepMinutes/, 'dakika ayarı')
  has(settingsUi, /memorySaverMode/, 'mod seçicisi')
  has(settingsUi, /memorySaverPressure/, 'baskı anahtarı')
  has(settingsUi, /memorySaverStats/, 'durum alanı')
  has(settingsUi, /memorySaverSleepAll|sleepAllTabsBtn/, 'uyut butonu')
  has(settingsUi, /memorySaverWakeAll|wakeAllTabsBtn/, 'uyandır butonu')
  has(settingsUi, /memorySaverResetStats|resetMemoryStatsBtn/, 'sıfırla butonu')
  has(settingsUi, /memorySaverExcAdd/, 'istisna ekle butonu')
  has(settingsUi, /memorySaverExcAddCurrent/, 'etkin siteyi ekle butonu')
  has(settingsUi, /memorySaverExceptionsList/, 'istisna listesi')
  has(settingsUi, /data-memory-exc-remove/, 'istisna kaldır butonu')
})

check('site istisnaları normalize edilir, eşleşir ve yönetilir', () => {
  assert.equal(saver.normalizeHost('https://www.example.com/path?q=1'), 'www.example.com')
  assert.equal(saver.normalizeHost('Sub.EXAMPLE.com:8080'), 'sub.example.com')
  assert.equal(saver.normalizeHost('https://music.youtube.com/watch?v=1'), 'music.youtube.com')
  assert.equal(saver.normalizeHost('localhost'), 'localhost')
  assert.equal(saver.normalizeHost(''), '')
  assert.equal(saver.normalizeHost('javascript:alert(1)'), '')
  assert.equal(saver.normalizeHost('nexora://settings'), '')
  assert.equal(saver.normalizeHost('127.0.0.1'), '')
  assert.equal(saver.normalizeHost('http://[::1]/'), '')
  const list = saver.normalizeExceptions(['https://Example.com/a', 'example.com', 'foo.bar', 'bad host!', '', '127.0.0.1'])
  assert.deepEqual(list, ['example.com', 'foo.bar'])
  assert.equal(saver.matchesException('https://example.com', list), true)
  assert.equal(saver.matchesException('https://app.example.com/x', list), true)
  assert.equal(saver.matchesException('https://notexample.com', list), false)
  assert.equal(saver.matchesException('https://foo.bar', list), true)
  assert.equal(saver.matchesException('https://baz.foo.bar', list), true)
  const added = saver.addException(list, 'https://music.youtube.com/watch?v=1')
  assert.equal(added.ok, true)
  assert.deepEqual(added.exceptions, ['example.com', 'foo.bar', 'music.youtube.com'])
  const dup = saver.addException(added.exceptions, 'music.youtube.com')
  assert.equal(dup.ok, true)
  assert.equal(dup.already, true)
  const bad = saver.addException(list, 'not a host%%%')
  assert.equal(bad.ok, false)
  const removed = saver.removeException(added.exceptions, 'foo.bar')
  assert.equal(removed.ok, true)
  assert.deepEqual(removed.exceptions, ['example.com', 'music.youtube.com'])
})

check('istisna yönetimi ana sürece ve ayarlara bağlı', () => {
  has(main, /memorySaverExceptions\(\)/, 'memorySaverExceptions')
  has(main, /isMemorySaverExcepted\(/, 'isMemorySaverExcepted')
  has(main, /addMemorySaverException\(/, 'addMemorySaverException')
  has(main, /removeMemorySaverException\(/, 'removeMemorySaverException')
  has(main, /activeHost/, 'activeHost durumu')
})

check('belgeler ve test hattı güncel', () => {
  has(readme, /Bellek tasarrufu \(Memory Saver\)|Memory Saver/, 'README bellek bölümü')
  has(readme, /test:memory-saver/, 'README test satırı')
  has(readme, /memory-saver\.js/, 'README dosya düzeni')
  has(pkg, /"test:memory-saver":\s*"node scripts\/test-memory-saver\.js"/, 'package script')
  has(ci, /test-memory-saver\.js/, 'CI adımı')
})

;(async () => {
  console.log('Bellek tasarrufu')
  for (const [name, fn] of checks) {
    await fn()
    console.log('  ok  ', name)
  }
  console.log('')
  console.log(`PASS — ${checks.length} bellek tasarrufu kontrolü geçti.`)
})().catch((err) => {
  console.error(err)
  process.exit(1)
})
