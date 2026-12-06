'use strict'

/* Yerleşik tehdit listesi üreteci — yalnızca geliştirme sırasında çalışır.
 *
 *   npm run update:safe-browsing-list
 *
 * Bu betik AĞ ÇAĞRISI yapar; uygulama ise varsayılan olarak hiçbir dış
 * ağ çağırmaz (uzak liste yalnızca kullanıcı `safeBrowsingListUrl`
 * verirse güncellenir). Kaynaklar öncelik sırasıyla birleştirilir,
 * normalize edilir, yinelenenler ayıklanır ve `src/store/safe-browsing.json`
 * dosyasına yazılır. Kaynak adları, adresleri ve lisansları `sources`
 * alanına kaydedilir.
 */

const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const { parseBlocklist, MAX_LIST_ENTRIES } = require(path.join(root, 'src', 'main', 'safe-browsing'))

const TARGET = path.join(root, 'src', 'store', 'safe-browsing.json')
const GLOBAL_CAP = MAX_LIST_ENTRIES
const TIMEOUT_MS = 60000
const MAX_SOURCE_BYTES = 50 * 1024 * 1024
const LINES_PER_CHUNK = 500

/* Test alan adları korunur: test-safe-browsing.js ve smoke-cdp.js
   bu adreslerin engellendiğini doğrular. */
const TEST_DOMAINS = [
  'malware.testing.google.test',
  'phishing.testing.google.test',
  'unwanted-software.testing.google.test',
  'malware.test',
  'phishing.test'
]

const SOURCES = [
  {
    id: 'nexora-test',
    name: 'Nexora test alan adları',
    url: 'yerleşik',
    license: 'Nexora (test kaydı)',
    embedded: TEST_DOMAINS
  },
  {
    id: 'openphish',
    name: 'OpenPhish Community Feed',
    url: 'https://openphish.com/feed.txt',
    license: 'OpenPhish Feed Terms — yalnızca ticari olmayan kullanım',
    limit: Infinity
  },
  {
    id: 'certpl',
    name: 'CERT Polska Lista Ostrzeżeń (uyarı listesi)',
    url: 'https://hole.cert.pl/domains/domains.txt',
    license: 'CERT Polska uyarı listesi — kaynak gösterilerek kullanılabilir',
    limit: 50000
  },
  {
    id: 'phishingdb',
    name: 'Phishing.Database (phishing-domains-ACTIVE)',
    url: 'https://raw.githubusercontent.com/mitchellkrogza/Phishing.Database/master/phishing-domains-ACTIVE.txt',
    license: 'MIT — Copyright (c) Mitchell Krog, Nissar Chababy, Phishing.Database Contributors',
    limit: 50000
  }
]

async function fetchText(url) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        accept: 'text/plain, */*;q=0.1',
        'user-agent': 'NexoraSafeBrowsingListUpdater/1.0'
      }
    })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    const text = await response.text()
    if (typeof text !== 'string') throw new Error('yanıt metni okunamadı')
    if (Buffer.byteLength(text, 'utf8') > MAX_SOURCE_BYTES) throw new Error('kaynak beklenmeyen boyutta')
    return text
  } finally {
    clearTimeout(timer)
  }
}

/* Metadata + satır satır alan adları; git farkları okunabilir kalsın diye
   alan adları 500'lük satırlara bölünür. */
function serialize(payload) {
  const head = [
    '{',
    `  "version": ${JSON.stringify(payload.version)},`,
    `  "updatedAt": ${JSON.stringify(payload.updatedAt)},`,
    `  "source": ${JSON.stringify(payload.source)},`,
    '  "sources": ' + JSON.stringify(payload.sources, null, 2).split('\n').join('\n  ') + ',',
    '  "domains": ['
  ]
  const chunks = []
  for (let i = 0; i < payload.domains.length; i += LINES_PER_CHUNK) {
    const piece = payload.domains.slice(i, i + LINES_PER_CHUNK).map((d) => JSON.stringify(d)).join(',')
    chunks.push('    ' + piece)
  }
  return head.concat(chunks.join(',\n'), '  ]', '}').join('\n') + '\n'
}

async function main() {
  const merged = new Set()
  const sourcesMeta = []
  let capped = false

  for (const source of SOURCES) {
    let entries
    if (source.embedded) {
      entries = parseBlocklist(source.embedded.join('\n'))
    } else {
      const text = await fetchText(source.url)
      entries = parseBlocklist(text)
    }
    if (Number.isFinite(source.limit)) entries = entries.slice(0, source.limit)

    let added = 0
    for (const host of entries) {
      if (merged.size >= GLOBAL_CAP) {
        capped = true
        break
      }
      if (merged.has(host)) continue
      merged.add(host)
      added += 1
    }

    sourcesMeta.push({
      id: source.id,
      name: source.name,
      url: source.url,
      license: source.license,
      entries: entries.length,
      added
    })
    console.log(`  ${source.id}: ${entries.length} ayrıştırıldı, ${added} yeni eklendi`)
    if (capped) {
      console.log('  ! 100.000 sınırına ulaşıldı; kalan kaynaklar atlandı')
      break
    }
  }

  const domains = [...merged]
  if (domains.length < 10000) {
    console.error('HATA: liste 10.000 alan adının altında; kaynakları kontrol edin.')
    process.exit(1)
  }

  const payload = {
    version: 2,
    updatedAt: new Date().toISOString(),
    source: 'Nexora yerleşik tehdit listesi (birleştirilmiş açık kaynak listeler)',
    sources: sourcesMeta,
    domains
  }

  const text = serialize(payload)
  const roundtrip = JSON.parse(text)
  if (!Array.isArray(roundtrip.domains) || roundtrip.domains.length !== domains.length) {
    console.error('HATA: yazılan dosya doğrulanamadı.')
    process.exit(1)
  }

  fs.writeFileSync(TARGET, text, 'utf8')
  const size = fs.statSync(TARGET).size
  console.log(`Yazıldı: ${path.relative(root, TARGET)} — ${domains.length} alan adı, ${(size / 1024 / 1024).toFixed(2)} MB`)
}

main().catch((err) => {
  console.error('HATA:', err && err.message ? err.message : err)
  process.exit(1)
})
