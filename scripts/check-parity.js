'use strict'

/* IPC kanal paritesi denetimi (harici bağımlılık yok).
   Preload tarafındaki invoke()/send() çağrıları ile ipcMain.handle()/on()
   kayıtlarını iki yönlü karşılaştırır ve ipc.js içindeki yinelenen kayıtları bulur.

   Kullanım:
     node scripts/check-parity.js
*/

const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const files = {
  chrome: path.join(root, 'src', 'preload', 'chrome.js'),
  internal: path.join(root, 'src', 'preload', 'internal.js'),
  suggest: path.join(root, 'src', 'preload', 'suggest.js'),
  ipc: path.join(root, 'src', 'main', 'ipc.js')
}

/* Bilinçli olarak parite denetimine dahil edilmeyen kanallar.
   Şu an muaf kanal yok. Ana süreçten renderer'a tek yönlü gönderilen olay
   kanalları ('state', 'settings', 'suggestions', 'toast', 'update-status' vb.)
   preload'ta invoke()/send() değil on() ile dinlenir; bu denetimin kapsamı
   dışındadır. suggest.js içindeki 'render' / 'select' olayları da bu gruptadır.
   Yeni bir muaf kanal gerekirse nedeniyle birlikte bu kümeye ekleyin. */
const EXEMPT_CHANNELS = new Set([
])

/* \s* satır sonlarını da kapsar; çok satırlı çağrılar doğru yakalanır. */
const PRELOAD_CALL = /\b(?:invoke|send)\s*\(\s*(['"`])([^'"`]+)\1/g
const MAIN_REGISTER = /\bipcMain\s*\.\s*(?:handle|on)\s*\(\s*(['"`])([^'"`]+)\1/g

function readSource(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (err) {
    throw new Error(`Dosya okunamadı: ${path.relative(root, file)} (${err.message})`)
  }
}

function lineOf(source, index) {
  return source.slice(0, index).split(/\r?\n/).length
}

function collect(source, regex) {
  const found = []
  for (const match of source.matchAll(regex)) {
    found.push({ channel: match[2], line: lineOf(source, match.index) })
  }
  return found
}

function formatChannels(items) {
  return items.length ? items.join(', ') : 'yok'
}

function main() {
  try {
    const chromeSource = readSource(files.chrome)
    const internalSource = readSource(files.internal)
    const suggestSource = readSource(files.suggest)
    const ipcSource = readSource(files.ipc)

    const preloadCalls = [
      ...collect(chromeSource, PRELOAD_CALL).map((item) => ({ ...item, file: 'chrome.js' })),
      ...collect(internalSource, PRELOAD_CALL).map((item) => ({ ...item, file: 'internal.js' })),
      ...collect(suggestSource, PRELOAD_CALL).map((item) => ({ ...item, file: 'suggest.js' }))
    ]
    const mainRegistrations = collect(ipcSource, MAIN_REGISTER).map((item) => ({ ...item, file: 'ipc.js' }))

    const preloadChannels = new Set(preloadCalls.map((item) => item.channel))
    const mainChannels = new Set(mainRegistrations.map((item) => item.channel))
    const failures = []

    const byChannel = new Map()
    for (const item of mainRegistrations) {
      if (!byChannel.has(item.channel)) byChannel.set(item.channel, [])
      byChannel.get(item.channel).push(item)
    }
    const duplicates = [...byChannel.entries()].filter(([, items]) => items.length > 1)

    for (const item of preloadCalls) {
      if (mainChannels.has(item.channel) || EXEMPT_CHANNELS.has(item.channel)) continue
      failures.push(`preload → main eşleşmesi yok: '${item.channel}' (${item.file}:${item.line})`)
    }

    for (const item of mainRegistrations) {
      if (preloadChannels.has(item.channel) || EXEMPT_CHANNELS.has(item.channel)) continue
      failures.push(`main → preload eşleşmesi yok: '${item.channel}' (${item.file}:${item.line})`)
    }

    for (const [channel, items] of duplicates) {
      const where = items.map((item) => `${item.file}:${item.line}`).join(', ')
      failures.push(`ipc.js yinelenen kayıt: '${channel}' (${where})`)
    }

    const usedExemptions = [...EXEMPT_CHANNELS].filter((channel) => preloadChannels.has(channel) || mainChannels.has(channel))

    console.log('IPC paritesi denetimi')
    console.log(`  preload invoke/send kanalları : ${preloadChannels.size}`)
    console.log(`  ipcMain handle/on kayıtları   : ${mainChannels.size}`)
    console.log(`  yinelenen kayıt               : ${duplicates.length}`)
    console.log(`  muaf kanallar                 : ${formatChannels([...EXEMPT_CHANNELS])}`)
    if (usedExemptions.length) {
      console.log(`  kullanılan muaf kanallar      : ${formatChannels(usedExemptions)}`)
    }

    if (failures.length) {
      console.log('')
      for (const failure of failures) console.log(`  HATA ${failure}`)
      console.log(`\nSONUÇ: FAIL — ${failures.length} parite sorunu`)
      process.exitCode = 1
      return
    }

    console.log('\nSONUÇ: PASS — tüm IPC kanalları iki yönlü eşleşiyor, yinelenen kayıt yok')
  } catch (err) {
    console.error(`SONUÇ: FAIL — ${err.message}`)
    process.exitCode = 1
  }
}

main()
