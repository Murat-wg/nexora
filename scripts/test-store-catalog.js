'use strict'

/* Yerleşik eklenti mağazası kataloğu sözleşmesi: en az 20 eklenti, klasör ve
 * manifest bütünlüğü, simgeler, ağsız içerik betikleri, söz dizimi ve mağaza
 * entegrasyonu. Electron gerekmez; düz Node ile çalışır.
 *      npm run test:store-catalog
 */

const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')
const exists = (...parts) => fs.existsSync(path.join(root, ...parts))

const catalog = JSON.parse(read('src', 'store', 'catalog.json'))
const extensionsSource = read('src', 'main', 'extensions.js')
const storePage = read('src', 'pages', 'store.js')
const indexSource = read('src', 'main', 'index.js')
const pkgText = read('package.json')
const pkg = JSON.parse(pkgText)
const ci = read('.github', 'workflows', 'ci.yml')
const readme = read('README.md')

const checks = []
function check(name, fn) {
  checks.push([name, fn])
}
function has(text, re, label) {
  assert.ok(re.test(text), `eşleşmedi: ${label || String(re)}`)
}

const items = Array.isArray(catalog.items) ? catalog.items : []
const NETWORK_OR_EVAL = /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|importScripts)\s*\(|\bsendBeacon\s*\(|\beval\s*\(|new\s+Function\b|Function\s*\(|createElement\s*\(\s*['"]script['"]/i

function manifestFor(item) {
  return JSON.parse(read('src', 'store', 'extensions', item.path, 'manifest.json'))
}

check('en az 20 yerleşik eklenti ve yeterli kategori çeşitliliği var', () => {
  assert.match(catalog.name, /Eklenti Mağazası/, 'katalog adı')
  assert.ok(items.length >= 20, `eklenti sayısı ${items.length}`)
  assert.equal(catalog.source, 'Nexora')
  assert.ok(catalog.version && catalog.updated, 'katalog sürüm/tarih alanları')
  const ids = new Set()
  const names = new Set()
  const paths = new Set()
  const categories = new Set()
  for (const item of items) {
    assert.ok(!ids.has(item.id), `yinelenen id: ${item.id}`)
    assert.ok(!names.has(item.name), `yinelenen ad: ${item.name}`)
    assert.ok(!paths.has(item.path), `yinelenen klasör: ${item.path}`)
    ids.add(item.id)
    names.add(item.name)
    paths.add(item.path)
    categories.add(item.category)
    assert.match(item.id, /^[a-z0-9-]+$/, `geçersiz id: ${item.id}`)
    assert.match(item.path, /^[a-z0-9-]+$/, `geçersiz path: ${item.path}`)
  }
  assert.ok(categories.size >= 4, `kategori sayısı ${categories.size}`)
  const featured = items.filter((item) => item.featured === true)
  assert.ok(featured.length >= 4, `öne çıkan sayısı ${featured.length}`)
  for (const required of ['gece-gozu', 'odak-modu', 'okuma-suresi', 'okuma-ilerlemesi']) {
    assert.ok(ids.has(required), `mevcut eklenti korunmalı: ${required}`)
  }
})

check('her katalog öğesi zorunlu alanları ve güvenli izinleri taşıyor', () => {
  for (const item of items) {
    for (const field of ['id', 'name', 'version', 'author', 'category', 'icon', 'description', 'longDescription', 'permissions', 'rating', 'installs', 'path']) {
      assert.ok(item[field] !== undefined && item[field] !== null && item[field] !== '', `${item.id}: eksik alan ${field}`)
    }
    assert.equal(typeof item.featured, 'boolean', `${item.id}: featured boolean olmalı`)
    assert.ok(Number(item.rating) >= 0 && Number(item.rating) <= 5, `${item.id}: puan aralığı`)
    assert.ok(String(item.version).match(/^\d+\.\d+\.\d+$/), `${item.id}: sürüm biçimi`)
    assert.ok(item.longDescription.length > item.description.length, `${item.id}: uzun açıklama kısa olmamalı`)
    assert.deepEqual(item.permissions, ['<all_urls>'], `${item.id}: yalnızca <all_urls> izni`)
    assert.match(item.icon, /^nexora:\/\/assets\/store-icons\/[a-z0-9-]+\.svg$/, `${item.id}: simge adresi`)
    assert.ok(exists('src', 'store', 'extensions', item.path), `${item.id}: klasör yok`)
  }
})

check('her eklenti manifesti katalogla tutarlı ve MV3 içerik betiği tanımlıyor', () => {
  for (const item of items) {
    const manifest = manifestFor(item)
    assert.equal(manifest.manifest_version, 3, `${item.id}: MV3`)
    assert.equal(manifest.name, item.name, `${item.id}: ad`)
    assert.equal(manifest.version, item.version, `${item.id}: sürüm`)
    assert.equal(typeof manifest.description, 'string', `${item.id}: manifest açıklaması`)
    assert.ok(manifest.description.trim().length >= 10, `${item.id}: manifest açıklaması çok kısa`)
    assert.deepEqual(manifest.host_permissions, item.permissions, `${item.id}: host_permissions`)
    assert.ok(!Array.isArray(manifest.permissions) || manifest.permissions.length === 0, `${item.id}: ek izin olmamalı`)
    assert.ok(Array.isArray(manifest.content_scripts) && manifest.content_scripts.length === 1, `${item.id}: tek content_scripts girdisi`)
    const entry = manifest.content_scripts[0]
    assert.deepEqual(entry.matches, ['<all_urls>'], `${item.id}: matches`)
    assert.equal(entry.all_frames, false, `${item.id}: all_frames false`)
    assert.equal(entry.run_at, 'document_idle', `${item.id}: run_at`)
    assert.ok(Array.isArray(entry.js) && entry.js.length === 1 && entry.js[0] === 'content.js', `${item.id}: content.js`)
    assert.ok(!manifest.background && !manifest.action, `${item.id}: ek arka plan/eylem yok`)
  }
})

check('içerik betikleri söz dizimsel olarak geçerli, boş değil ve ağ çağrısı yapmıyor', () => {
  for (const item of items) {
    const code = read('src', 'store', 'extensions', item.path, 'content.js')
    assert.ok(code.trim().length > 60, `${item.id}: content.js çok kısa`)
    assert.doesNotThrow(() => new vm.Script(code, { filename: `${item.id}/content.js` }), `${item.id}: söz dizimi hatası`)
    assert.ok(!NETWORK_OR_EVAL.test(code), `${item.id}: ağ/uzak kod çağrısı içermemeli`)
    assert.ok(!/https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(code.replace(/http:\/\/www\.w3\.org\/[^'"]+/g, '')), `${item.id}: gömülü uzak adres olmamalı`)
    /* Her betik kendini bir kez çalıştırmaya karşı korumalı ve DOM'a bağlı. */
    assert.ok(/document\./.test(code), `${item.id}: DOM kullanımı yok`)
  }
})

check('katalogdaki tüm simgeler assets/store-icons altında geçerli SVG olarak var', () => {
  const seen = new Set()
  for (const item of items) {
    const file = item.icon.split('/').pop()
    if (seen.has(file)) continue
    seen.add(file)
    assert.ok(exists('src', 'pages', 'shared', 'store-icons', file), `simge yok: ${file}`)
    const svg = read('src', 'pages', 'shared', 'store-icons', file)
    assert.match(svg, /^<svg\s+xmlns="http:\/\/www\.w3\.org\/2000\/svg"\s+viewBox="0 0 64 64">/, `${file}: svg kökü`)
    assert.match(svg, /<\/svg>\s*$/, `${file}: svg kapanışı`)
    assert.match(svg, /<rect width="64" height="64" rx="16"/, `${file}: arka plan`)
    assert.ok(svg.includes('stroke="#fff"') || svg.includes('fill="#fff"'), `${file}: simge çizimi`)
  }
  assert.ok(seen.size >= 16, `farklı simge sayısı ${seen.size}`)
  has(indexSource, /host === 'assets'[\s\S]{0,160}SHARED_DIR/, 'assets host shared dizini')
})

check('mağaza kodu yerel kataloğu ve klasör kurulumunu kullanıyor', () => {
  has(extensionsSource, /const CATALOG_FILE = path\.join\(STORE_ROOT, 'catalog\.json'\)/, 'CATALOG_FILE')
  has(extensionsSource, /fs\.readFileSync\(CATALOG_FILE, 'utf8'\)/, 'yerel katalog okuma')
  has(extensionsSource, /const dir = path\.join\(storeExtensionsRoot\(\), item\.path \|\| id\)/, 'klasör çözümü')
  has(extensionsSource, /async installStore\(id\)/, 'installStore')
  has(extensionsSource, /async removeStore\(id\)/, 'removeStore')
  has(storePage, /function catalogStats\(\)/, 'mağaza istatistikleri')
  has(storePage, /api\.extensions\.installStore\(id\)/, 'mağaza kurulum çağrısı')
  const unpack = pkg.build && pkg.build.asarUnpack
  assert.ok(Array.isArray(unpack) && unpack.includes('src/store/extensions/**/*'), 'asarUnpack eklenti klasörleri')
})

check('belgeler ve test hattı güncel', () => {
  has(readme, /Pakete dahil 20 eklenti/, 'README eklenti sayısı')
  has(readme, /test:store-catalog/, 'README test satırı')
  has(readme, /test-store-catalog\.js/, 'README dosya düzeni')
  has(pkgText, /"test:store-catalog":\s*"node scripts\/test-store-catalog\.js"/, 'package script')
  assert.ok(pkg.scripts && pkg.scripts['test:store-catalog'], 'package script kaydı')
  has(ci, /test-store-catalog\.js/, 'CI adımı')
})

;(async () => {
  console.log('Eklenti mağazası yerleşik katalog denetimi')
  for (const [name, fn] of checks) {
    await fn()
    console.log('  ok  ', name)
  }
  console.log('')
  console.log(`PASS — ${checks.length} katalog kontrolü geçti.`)
})().catch((err) => {
  console.error(err)
  process.exit(1)
})
