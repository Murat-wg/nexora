'use strict'

/* Yayın akışı (`.github/workflows/release.yml`) öncesi zorunlu kontroller:

   - CSC_LINK / CSC_KEY_PASSWORD / NEXORA_UPDATE_URL ortam değişkenleri dolu
   - NEXORA_UPDATE_URL gerçek HTTPS feed (placeholder/HTTP/kullanıcı bilgisi reddi)
   - Etiketli çalıştırmada GITHUB_REF_NAME, package.json sürümüyle eşleşmeli
     (ör. `v1.4.0` etiketi ↔ `"version": "1.4.0"`)

   Gerçek sertifika ve feed adresi yalnızca repository secret'ları olarak
   tanımlanır; koda hiçbir yerde gömülmez.

   Kullanım:
     node scripts/check-release.js
*/

const fs = require('fs')
const path = require('path')
const { validateFeedURL } = require('./feed-config')

const root = path.join(__dirname, '..')
let failed = 0

function check(name, ok, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
  if (!ok) failed += 1
}

for (const name of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'NEXORA_UPDATE_URL']) {
  check(`${name} ortam değişkeni tanımlı`, !!String(process.env[name] || '').trim())
}

const feed = validateFeedURL(process.env.NEXORA_UPDATE_URL || '')
check('NEXORA_UPDATE_URL gerçek HTTPS feed', !!feed.url, feed.error || feed.url || '')

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
if (process.env.GITHUB_REF_TYPE === 'tag') {
  const expected = 'v' + pkg.version
  check(
    'etiket package.json sürümüyle eşleşiyor',
    process.env.GITHUB_REF_NAME === expected,
    `${process.env.GITHUB_REF_NAME || '?'} ↔ ${expected}`
  )
} else {
  console.log('atla etiket eşleşmesi (etiketli çalışma değil)')
}

if (failed) {
  console.error(`\nYayın kontrolleri başarısız: ${failed} kontrol`)
  process.exit(1)
}
console.log('\nYayın kontrolleri geçti.')
