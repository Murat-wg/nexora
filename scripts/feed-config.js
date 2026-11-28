'use strict'

/* Derleme sırasında electron-builder güncelleme adresini geçersiz kılar.
   Yalnızca gerçek HTTPS adresleri kabul edilir; .example yer tutucusu,
   kullanıcı bilgisi ve düz HTTP reddedilir. Yerel akış testi çalışma
   zamanında NEXORA_UPDATE_URL ile yapılır, yeniden derleme gerekmez. */

const fs = require('fs')
const path = require('path')

function validateFeedURL(raw) {
  const value = String(raw == null ? '' : raw).trim()
  if (!value) return { error: 'adres boş' }
  let url
  try {
    url = new URL(value)
  } catch {
    return { error: 'geçerli bir URL değil' }
  }
  if (url.username || url.password) return { error: 'kullanıcı bilgisi içeremez' }
  if (url.protocol !== 'https:') return { error: 'yalnızca https:// olabilir' }
  const host = url.hostname.toLowerCase()
  if (host === 'example' || host.endsWith('.example') ||
      host === 'example.com' || host.endsWith('.example.com')) {
    return { error: 'placeholder (.example) olamaz' }
  }
  return { url: url.href.replace(/\/+$/, '') }
}

/** Geçersiz adres durumunda hata yazıp süreci sonlandırır. */
function applyFeedOverride({ root, args, env = process.env }) {
  const raw = env.NEXORA_UPDATE_URL
  if (!raw || !String(raw).trim()) {
    console.warn(
      '[güncelleme] UYARI: NEXORA_UPDATE_URL tanımlı değil; ' +
      'package.json içindeki placeholder URL kullanılacak.'
    )
    console.warn('  Yayın için: $env:NEXORA_UPDATE_URL = "https://sunucu/win"')
    return null
  }

  const validated = validateFeedURL(raw)
  if (validated.error) {
    console.error('[güncelleme] NEXORA_UPDATE_URL ' + validated.error + ':', raw)
    process.exit(1)
  }

  const packagePath = path.join(root, 'package.json')
  const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'))
  const build = JSON.parse(JSON.stringify(pkg.build || {}))
  const publish = Array.isArray(build.publish)
    ? build.publish.filter(Boolean)
    : [build.publish].filter(Boolean)
  if (!publish.length) publish.push({ provider: 'generic' })
  publish[0] = { ...publish[0], provider: 'generic', url: validated.url }
  build.publish = publish

  const configPath = path.join(root, `.nexora-build-${process.pid}.json`)
  fs.writeFileSync(configPath, JSON.stringify(build, null, 2), 'utf8')
  args.push('-c', configPath)
  console.log('[güncelleme] HTTPS feed kullanılıyor:', validated.url)
  return { configPath, url: validated.url }
}

function cleanup(config) {
  if (!config || !config.configPath) return
  try {
    fs.unlinkSync(config.configPath)
  } catch {
    /* yoksay */
  }
}

module.exports = { validateFeedURL, applyFeedOverride, cleanup }
